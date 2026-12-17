import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { getDb, parseJsonSafe, toBool } from '../db/database.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { customizeResumeForJob, generateCoverLetterAI } from '../services/aiService.ts';
import {
  auditResumeAtsBreakdown,
  customizeResumeDeterministic,
  generateCoverLetterDeterministic,
  normalizeDiffSummary,
  normalizeParsedResumeData,
  renderParsedResumePlainText,
  repairParsedResumeWithRawText,
} from '../services/resumeOptimizerService.ts';
import {
  generateCoverLetterDocxBuffer,
  generateCoverLetterPdfBuffer,
  generateResumeDocxBuffer,
  generateResumePdfBuffer,
} from '../services/documentService.ts';
import type {
  CoverLetterRecord,
  CustomizedResumeVersion,
  JobRecord,
  ParsedResumeData,
  ResumeAnalysisResult,
  ResumeRecord,
} from '../../shared/types.ts';

const router = express.Router();

function mapResumeRow(row: Record<string, unknown>): ResumeRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    title: String(row.title),
    originalFileName: String(row.original_file_name),
    fileMimeType: String(row.file_mime_type),
    fileSizeBytes: Number(row.file_size_bytes),
    rawText: String(row.raw_text),
    parsedData: parseJsonSafe<ParsedResumeData>(row.parsed_data, {
      fullName: '',
      email: '',
      phone: '',
      location: '',
      careerSummary: '',
      education: [],
      workExperience: [],
      technicalSkills: [],
      softSkills: [],
      projects: [],
      certifications: [],
      achievements: [],
    }),
    aiAnalysis: row.ai_analysis
      ? parseJsonSafe<ResumeAnalysisResult | null>(row.ai_analysis, null)
      : null,
    isPrimary: toBool(row.is_primary),
    completionPercent: Number(row.completion_percent ?? 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapJobRow(r: Record<string, unknown>): JobRecord {
  return {
    id: String(r.id),
    sourceId: String(r.source_id),
    sourceName: String(r.source_name),
    externalJobId: String(r.external_job_id),
    title: String(r.title),
    company: String(r.company),
    description: String(r.description),
    requiredSkills: parseJsonSafe<string[]>(r.required_skills, []),
    preferredSkills: parseJsonSafe<string[]>(r.preferred_skills, []),
    experienceMinYears: Number(r.experience_min_years ?? 0),
    experienceMaxYears: r.experience_max_years ? Number(r.experience_max_years) : null,
    experienceLevel: String(r.experience_level) as JobRecord['experienceLevel'],
    educationRequirement: String(r.education_requirement ?? ''),
    salaryMinInr: r.salary_min_inr ? Number(r.salary_min_inr) : null,
    salaryMaxInr: r.salary_max_inr ? Number(r.salary_max_inr) : null,
    salaryDisplay: String(r.salary_display ?? 'Not disclosed'),
    city: String(r.city),
    state: String(r.state),
    country: String(r.country),
    locationDisplay: String(r.location_display),
    employmentType: String(r.employment_type) as JobRecord['employmentType'],
    workMode: String(r.work_mode) as JobRecord['workMode'],
    sector: String(r.sector) as JobRecord['sector'],
    category: String(r.category) as JobRecord['category'],
    postedAt: String(r.posted_at),
    applicationDeadline: r.application_deadline ? String(r.application_deadline) : null,
    originalUrl: String(r.original_url),
    isActive: toBool(r.is_active),
    lastVerifiedAt: String(r.last_verified_at),
    createdAt: String(r.created_at),
  };
}

router.get('/versions', requireAuth, async (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const rows = await db.queryAll<Record<string, unknown>>(
      'SELECT * FROM resume_versions WHERE user_id = $1 ORDER BY updated_at DESC',
      [req.authUser!.id],
    );
    const versions: CustomizedResumeVersion[] = rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      resumeId: String(r.resume_id),
      jobId: r.job_id ? String(r.job_id) : null,
      jobTitle: String(r.job_title),
      companyName: String(r.company_name),
      versionName: String(r.version_name),
      customizedData: normalizeParsedResumeData(
        parseJsonSafe<ParsedResumeData>(r.customized_data, {} as ParsedResumeData),
      ),
      diffSummary: normalizeDiffSummary(
        parseJsonSafe<CustomizedResumeVersion['diffSummary']>(r.diff_summary, {
          reorderedProjects: [],
          optimizedBulletPoints: [],
          highlightedMatchedSkills: [],
          atsKeywordNotes: [],
        }),
      ),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
    res.json({ versions });
  } catch (error) {
    console.error('[Studio] list versions error:', error);
    res.status(500).json({ error: 'Failed to load customized resume versions' });
  }
});

router.post('/customize', requireAuth, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      resumeId: z.string().min(1),
      jobId: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'resumeId and jobId are required' });
      return;
    }

    const userId = req.authUser!.id;
    const db = getDb();
    const rRow = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM resumes WHERE id = $1 AND user_id = $2',
      [parsed.data.resumeId, userId],
    );
    if (!rRow) {
      res.status(404).json({ error: 'Resume not found' });
      return;
    }
    const jRow = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM jobs WHERE id = $1',
      [parsed.data.jobId],
    );
    if (!jRow) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }

    const resume = mapResumeRow(rRow);
    const repairedResume: ResumeRecord = {
      ...resume,
      parsedData: repairParsedResumeWithRawText(resume.parsedData, resume.rawText),
    };
    const job = mapJobRow(jRow);

    let optimized: {
      customizedData: ParsedResumeData;
      diffSummary: CustomizedResumeVersion['diffSummary'];
    };
    try {
      optimized = await customizeResumeForJob({ resume: repairedResume, job, userId });
    } catch (aiErr) {
      console.warn(
        '[Studio] AI customize fallback activated:',
        aiErr instanceof Error ? aiErr.message : aiErr,
      );
      optimized = customizeResumeDeterministic({ resume: repairedResume, job });
    }

    const customizedData = repairParsedResumeWithRawText(
      normalizeParsedResumeData(optimized.customizedData, repairedResume.parsedData),
      null,
    );
    const atsAudit = auditResumeAtsBreakdown(
      customizedData,
      renderParsedResumePlainText(customizedData),
    );
    const diffSummary = normalizeDiffSummary({
      ...optimized.diffSummary,
      atsKeywordNotes: [
        ...(optimized.diffSummary?.atsKeywordNotes ?? []),
        `Verified ATS Compatibility Score: ${atsAudit.overallAtsScore}%`,
      ],
    });
    const now = new Date().toISOString();
    const versionId = crypto.randomUUID();
    const versionName = `${job.title} — ${job.company}`;

    await db.execute(
      `INSERT INTO resume_versions (
        id, user_id, resume_id, job_id, job_title, company_name, version_name,
        customized_data, diff_summary, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        versionId,
        userId,
        resume.id,
        job.id,
        job.title,
        job.company,
        versionName,
        JSON.stringify(customizedData),
        JSON.stringify(diffSummary),
        now,
        now,
      ],
    );

    res.status(201).json({
      version: {
        id: versionId,
        userId,
        resumeId: resume.id,
        jobId: job.id,
        jobTitle: job.title,
        companyName: job.company,
        versionName,
        customizedData,
        diffSummary,
        createdAt: now,
        updatedAt: now,
      },
    });
  } catch (error) {
    console.error('[Studio] customize error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Resume optimization failed' });
  }
});

router.put('/versions/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      versionName: z.string().trim().min(1).max(160).optional(),
      customizedData: z.any(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid version update payload' });
      return;
    }
    const db = getDb();
    const existing = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM resume_versions WHERE id = $1 AND user_id = $2',
      [req.params.id, req.authUser!.id],
    );
    if (!existing) {
      res.status(404).json({ error: 'Resume version not found' });
      return;
    }
    const now = new Date().toISOString();
    await db.execute(
      'UPDATE resume_versions SET version_name = $1, customized_data = $2, updated_at = $3 WHERE id = $4',
      [
        parsed.data.versionName ?? String(existing.version_name),
        JSON.stringify(parsed.data.customizedData),
        now,
        req.params.id,
      ],
    );
    res.json({ ok: true });
  } catch (error) {
    console.error('[Studio] update version error:', error);
    res.status(500).json({ error: 'Failed to save customized resume' });
  }
});

router.get('/versions/:id/download', requireAuth, async (req: AuthRequest, res) => {
  try {
    const format = req.query.format === 'docx' ? 'docx' : 'pdf';
    const db = getDb();
    const row = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM resume_versions WHERE id = $1 AND user_id = $2',
      [req.params.id, req.authUser!.id],
    );
    if (!row) {
      res.status(404).json({ error: 'Resume version not found' });
      return;
    }
    const data = parseJsonSafe<ParsedResumeData>(row.customized_data, {} as ParsedResumeData);
    const safeFileName = String(row.version_name).replace(/[^a-zA-Z0-9_-]+/g, '_');

    if (format === 'docx') {
      const buf = await generateResumeDocxBuffer(data, String(row.version_name));
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}.docx"`);
      res.send(buf);
      return;
    }

    const buf = await generateResumePdfBuffer(data, String(row.version_name));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}.pdf"`);
    res.send(buf);
  } catch (error) {
    console.error('[Studio] download version error:', error);
    res.status(500).json({ error: 'Failed to generate resume file' });
  }
});

router.get('/cover-letters', requireAuth, async (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const rows = await db.queryAll<Record<string, unknown>>(
      'SELECT * FROM cover_letters WHERE user_id = $1 ORDER BY updated_at DESC',
      [req.authUser!.id],
    );
    const coverLetters: CoverLetterRecord[] = rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      jobId: r.job_id ? String(r.job_id) : null,
      resumeId: String(r.resume_id),
      resumeVersionId: r.resume_version_id ? String(r.resume_version_id) : null,
      companyName: String(r.company_name),
      jobTitle: String(r.job_title),
      tone: String(r.tone) as CoverLetterRecord['tone'],
      content: String(r.content),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
    res.json({ coverLetters });
  } catch (error) {
    console.error('[Studio] list cover letters error:', error);
    res.status(500).json({ error: 'Failed to fetch cover letters' });
  }
});

router.post('/cover-letters/generate', requireAuth, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      resumeId: z.string().min(1),
      resumeVersionId: z.string().nullable().optional(),
      jobId: z.string().nullable().optional(),
      companyName: z.string().trim().min(1).max(160),
      jobTitle: z.string().trim().min(1).max(160),
      jobDescription: z.string().trim().min(10),
      tone: z.enum(['PROFESSIONAL', 'ENTHUSIASTIC', 'FORMAL_GOVT']).default('PROFESSIONAL'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid cover letter request' });
      return;
    }

    const userId = req.authUser!.id;
    const db = getDb();
    const rRow = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM resumes WHERE id = $1 AND user_id = $2',
      [parsed.data.resumeId, userId],
    );
    if (!rRow) {
      res.status(404).json({ error: 'Resume not found' });
      return;
    }

    let customizedData: ParsedResumeData | null = null;
    if (parsed.data.resumeVersionId) {
      const vRow = await db.queryOne<{ customized_data: string }>(
        'SELECT customized_data FROM resume_versions WHERE id = $1 AND user_id = $2',
        [parsed.data.resumeVersionId, userId],
      );
      if (vRow) {
        customizedData = parseJsonSafe<ParsedResumeData | null>(vRow.customized_data, null);
      }
    }

    const resume = mapResumeRow(rRow);
    let content = '';
    try {
      const aiRes = await generateCoverLetterAI({
        resume,
        customizedData,
        jobDescription: parsed.data.jobDescription,
        companyName: parsed.data.companyName,
        jobTitle: parsed.data.jobTitle,
        tone: parsed.data.tone,
        userId,
      });
      content = aiRes.content;
    } catch (aiErr) {
      console.warn(
        '[Studio] cover letter AI fallback activated:',
        aiErr instanceof Error ? aiErr.message : aiErr,
      );
      content = generateCoverLetterDeterministic({
        resume,
        customizedData,
        jobDescription: parsed.data.jobDescription,
        companyName: parsed.data.companyName,
        jobTitle: parsed.data.jobTitle,
        tone: parsed.data.tone,
      });
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO cover_letters (id, user_id, job_id, resume_id, resume_version_id, company_name, job_title, tone, content, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        id,
        userId,
        parsed.data.jobId ?? null,
        resume.id,
        parsed.data.resumeVersionId ?? null,
        parsed.data.companyName,
        parsed.data.jobTitle,
        parsed.data.tone,
        content,
        now,
        now,
      ],
    );

    res.status(201).json({
      coverLetter: {
        id,
        userId,
        jobId: parsed.data.jobId ?? null,
        resumeId: resume.id,
        resumeVersionId: parsed.data.resumeVersionId ?? null,
        companyName: parsed.data.companyName,
        jobTitle: parsed.data.jobTitle,
        tone: parsed.data.tone,
        content,
        createdAt: now,
        updatedAt: now,
      },
    });
  } catch (error) {
    console.error('[Studio] cover letter generate error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to generate cover letter' });
  }
});

router.put('/cover-letters/:id', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({ content: z.string().min(10) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Cover letter content is required' });
    return;
  }
  const db = getDb();
  await db.execute(
    'UPDATE cover_letters SET content = $1, updated_at = $2 WHERE id = $3 AND user_id = $4',
    [parsed.data.content, new Date().toISOString(), req.params.id, req.authUser!.id],
  );
  res.json({ ok: true });
});

router.get('/cover-letters/:id/download', requireAuth, async (req: AuthRequest, res) => {
  try {
    const format = req.query.format === 'docx' ? 'docx' : 'pdf';
    const db = getDb();
    const row = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM cover_letters WHERE id = $1 AND user_id = $2',
      [req.params.id, req.authUser!.id],
    );
    if (!row) {
      res.status(404).json({ error: 'Cover letter not found' });
      return;
    }
    const title = `Cover Letter — ${String(row.job_title)} at ${String(row.company_name)}`;
    const safeName = `${String(row.job_title)}_${String(row.company_name)}_Cover_Letter`.replace(/[^a-zA-Z0-9_-]+/g, '_');

    if (format === 'docx') {
      const buf = await generateCoverLetterDocxBuffer(title, String(row.content));
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}.docx"`);
      res.send(buf);
      return;
    }
    const buf = await generateCoverLetterPdfBuffer(title, String(row.content));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.pdf"`);
    res.send(buf);
  } catch (error) {
    console.error('[Studio] download cover letter error:', error);
    res.status(500).json({ error: 'Failed to export cover letter' });
  }
});

export default router;
