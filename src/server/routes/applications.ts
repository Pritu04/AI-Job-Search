import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { getDb, parseJsonSafe, toBool } from '../db/database.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { AiConfigError, generateInterviewPrepAI } from '../services/aiService.ts';
import type {
  ApplicationRecord,
  ApplicationStatus,
  InterviewPrepPack,
  InterviewQuestionItem,
  JobRecord,
  ParsedResumeData,
  ResumeAnalysisResult,
  ResumeRecord,
} from '../../shared/types.ts';

const router = express.Router();

const APPLICATION_STATUSES: [ApplicationStatus, ...ApplicationStatus[]] = [
  'SAVED',
  'INTERESTED',
  'READY_TO_APPLY',
  'APPLIED',
  'SHORTLISTED',
  'INTERVIEW_SCHEDULED',
  'SELECTED',
  'REJECTED',
  'WITHDRAWN',
];

router.get('/', requireAuth, async (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const rows = await db.queryAll<Record<string, unknown>>(
      `SELECT a.*, j.title as job_title, j.company, j.location_display, j.original_url,
              rv.version_name as resume_version_name
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN resume_versions rv ON rv.id = a.resume_version_id
       WHERE a.user_id = $1
       ORDER BY a.updated_at DESC`,
      [req.authUser!.id],
    );
    const applications: ApplicationRecord[] = rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      jobId: String(r.job_id),
      jobTitle: String(r.job_title),
      company: String(r.company),
      locationDisplay: String(r.location_display),
      originalUrl: String(r.original_url),
      status: String(r.status) as ApplicationStatus,
      notes: String(r.notes ?? ''),
      appliedAt: r.applied_at ? String(r.applied_at) : null,
      interviewAt: r.interview_at ? String(r.interview_at) : null,
      resumeVersionId: r.resume_version_id ? String(r.resume_version_id) : null,
      resumeVersionName: r.resume_version_name ? String(r.resume_version_name) : null,
      coverLetterId: r.cover_letter_id ? String(r.cover_letter_id) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
    res.json({ applications });
  } catch (error) {
    console.error('[Applications] list error:', error);
    res.status(500).json({ error: 'Failed to load application tracker' });
  }
});

const upsertSchema = z.object({
  jobId: z.string().min(1),
  status: z.enum(APPLICATION_STATUSES).default('SAVED'),
  notes: z.string().max(4000).default(''),
  appliedAt: z.string().nullable().optional(),
  interviewAt: z.string().nullable().optional(),
  resumeVersionId: z.string().nullable().optional(),
  coverLetterId: z.string().nullable().optional(),
});

router.post('/', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = upsertSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid application payload' });
      return;
    }
    const userId = req.authUser!.id;
    const db = getDb();
    const d = parsed.data;
    const now = new Date().toISOString();

    const existing = await db.queryOne<{ id: string }>(
      'SELECT id FROM applications WHERE user_id = $1 AND job_id = $2',
      [userId, d.jobId],
    );

    if (existing) {
      await db.execute(
        `UPDATE applications
         SET status = $1, notes = $2, applied_at = $3, interview_at = $4,
             resume_version_id = $5, cover_letter_id = $6, updated_at = $7
         WHERE id = $8 AND user_id = $9`,
        [
          d.status,
          d.notes,
          d.appliedAt ?? null,
          d.interviewAt ?? null,
          d.resumeVersionId ?? null,
          d.coverLetterId ?? null,
          now,
          existing.id,
          userId,
        ],
      );
      res.json({ id: existing.id, ok: true });
      return;
    }

    const id = crypto.randomUUID();
    await db.execute(
      `INSERT INTO applications (
        id, user_id, job_id, status, notes, applied_at, interview_at,
        resume_version_id, cover_letter_id, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        id,
        userId,
        d.jobId,
        d.status,
        d.notes,
        d.appliedAt ?? null,
        d.interviewAt ?? null,
        d.resumeVersionId ?? null,
        d.coverLetterId ?? null,
        now,
        now,
      ],
    );

    if (d.status === 'INTERVIEW_SCHEDULED' && d.interviewAt) {
      await db.execute(
        `INSERT INTO notifications (id, user_id, type, title, message, link_view, is_read, created_at)
         VALUES ($1, $2, 'INTERVIEW_REMINDER', $3, $4, 'interviews', $5, $6)`,
        [
          crypto.randomUUID(),
          userId,
          'Interview Scheduled — Prep Ready',
          'Prepare tailored Technical, HR, and Scenario questions in Interview Preparation.',
          false,
          now,
        ],
      );
    }

    res.status(201).json({ id, ok: true });
  } catch (error) {
    console.error('[Applications] upsert error:', error);
    res.status(500).json({ error: 'Failed to save application record' });
  }
});

router.patch('/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      status: z.enum(APPLICATION_STATUSES).optional(),
      notes: z.string().max(4000).optional(),
      appliedAt: z.string().nullable().optional(),
      interviewAt: z.string().nullable().optional(),
      resumeVersionId: z.string().nullable().optional(),
      coverLetterId: z.string().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid update fields' });
      return;
    }
    const db = getDb();
    const existing = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM applications WHERE id = $1 AND user_id = $2',
      [req.params.id, req.authUser!.id],
    );
    if (!existing) {
      res.status(404).json({ error: 'Application not found' });
      return;
    }
    const d = parsed.data;
    const now = new Date().toISOString();
    await db.execute(
      `UPDATE applications
       SET status = $1, notes = $2, applied_at = $3, interview_at = $4,
           resume_version_id = $5, cover_letter_id = $6, updated_at = $7
       WHERE id = $8 AND user_id = $9`,
      [
        d.status ?? String(existing.status),
        d.notes ?? String(existing.notes ?? ''),
        d.appliedAt !== undefined ? d.appliedAt : (existing.applied_at ? String(existing.applied_at) : null),
        d.interviewAt !== undefined ? d.interviewAt : (existing.interview_at ? String(existing.interview_at) : null),
        d.resumeVersionId !== undefined
          ? d.resumeVersionId
          : (existing.resume_version_id ? String(existing.resume_version_id) : null),
        d.coverLetterId !== undefined
          ? d.coverLetterId
          : (existing.cover_letter_id ? String(existing.cover_letter_id) : null),
        now,
        req.params.id,
        req.authUser!.id,
      ],
    );
    res.json({ ok: true });
  } catch (error) {
    console.error('[Applications] patch error:', error);
    res.status(500).json({ error: 'Failed to update application status' });
  }
});

router.delete('/:id', requireAuth, async (req: AuthRequest, res) => {
  const db = getDb();
  await db.execute('DELETE FROM applications WHERE id = $1 AND user_id = $2', [
    req.params.id,
    req.authUser!.id,
  ]);
  res.json({ ok: true });
});

router.get('/interviews', requireAuth, async (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const rows = await db.queryAll<Record<string, unknown>>(
      `SELECT ip.*, j.title as job_title, j.company
       FROM interview_preps ip
       JOIN jobs j ON j.id = ip.job_id
       WHERE ip.user_id = $1
       ORDER BY ip.created_at DESC`,
      [req.authUser!.id],
    );
    const packs: InterviewPrepPack[] = rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      jobId: String(r.job_id),
      jobTitle: String(r.job_title),
      company: String(r.company),
      questions: parseJsonSafe<InterviewQuestionItem[]>(r.questions, []),
      createdAt: String(r.created_at),
    }));
    res.json({ packs });
  } catch (error) {
    console.error('[Interviews] list error:', error);
    res.status(500).json({ error: 'Failed to load interview prep packs' });
  }
});

router.post('/interviews/generate', requireAuth, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      jobId: z.string().min(1),
      resumeId: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'jobId is required' });
      return;
    }
    const userId = req.authUser!.id;
    const db = getDb();
    const jRow = await db.queryOne<Record<string, unknown>>('SELECT * FROM jobs WHERE id = $1', [
      parsed.data.jobId,
    ]);
    if (!jRow) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }

    const rRow = parsed.data.resumeId
      ? await db.queryOne<Record<string, unknown>>(
          'SELECT * FROM resumes WHERE id = $1 AND user_id = $2',
          [parsed.data.resumeId, userId],
        )
      : await db.queryOne<Record<string, unknown>>(
          'SELECT * FROM resumes WHERE user_id = $1 ORDER BY is_primary DESC, created_at DESC LIMIT 1',
          [userId],
        );

    if (!rRow) {
      res.status(400).json({ error: 'Please upload a resume first to generate tailored interview questions.' });
      return;
    }

    const resume: ResumeRecord = {
      id: String(rRow.id),
      userId: String(rRow.user_id),
      title: String(rRow.title),
      originalFileName: String(rRow.original_file_name),
      fileMimeType: String(rRow.file_mime_type),
      fileSizeBytes: Number(rRow.file_size_bytes),
      rawText: String(rRow.raw_text),
      parsedData: parseJsonSafe<ParsedResumeData>(rRow.parsed_data, {} as ParsedResumeData),
      aiAnalysis: rRow.ai_analysis
        ? parseJsonSafe<ResumeAnalysisResult | null>(rRow.ai_analysis, null)
        : null,
      isPrimary: toBool(rRow.is_primary),
      completionPercent: Number(rRow.completion_percent ?? 0),
      createdAt: String(rRow.created_at),
      updatedAt: String(rRow.updated_at),
    };

    const job: JobRecord = {
      id: String(jRow.id),
      sourceId: String(jRow.source_id),
      sourceName: String(jRow.source_name),
      externalJobId: String(jRow.external_job_id),
      title: String(jRow.title),
      company: String(jRow.company),
      description: String(jRow.description),
      requiredSkills: parseJsonSafe<string[]>(jRow.required_skills, []),
      preferredSkills: parseJsonSafe<string[]>(jRow.preferred_skills, []),
      experienceMinYears: Number(jRow.experience_min_years ?? 0),
      experienceMaxYears: jRow.experience_max_years ? Number(jRow.experience_max_years) : null,
      experienceLevel: String(jRow.experience_level) as JobRecord['experienceLevel'],
      educationRequirement: String(jRow.education_requirement ?? ''),
      salaryMinInr: jRow.salary_min_inr ? Number(jRow.salary_min_inr) : null,
      salaryMaxInr: jRow.salary_max_inr ? Number(jRow.salary_max_inr) : null,
      salaryDisplay: String(jRow.salary_display ?? ''),
      city: String(jRow.city),
      state: String(jRow.state),
      country: String(jRow.country),
      locationDisplay: String(jRow.location_display),
      employmentType: String(jRow.employment_type) as JobRecord['employmentType'],
      workMode: String(jRow.work_mode) as JobRecord['workMode'],
      sector: String(jRow.sector) as JobRecord['sector'],
      category: String(jRow.category) as JobRecord['category'],
      postedAt: String(jRow.posted_at),
      applicationDeadline: jRow.application_deadline ? String(jRow.application_deadline) : null,
      originalUrl: String(jRow.original_url),
      isActive: toBool(jRow.is_active),
      lastVerifiedAt: String(jRow.last_verified_at),
      createdAt: String(jRow.created_at),
    };

    const { questions } = await generateInterviewPrepAI({ resume, job, userId });
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    await db.execute(
      'INSERT INTO interview_preps (id, user_id, job_id, questions, created_at) VALUES ($1, $2, $3, $4, $5)',
      [id, userId, job.id, JSON.stringify(questions), now],
    );

    res.status(201).json({
      pack: {
        id,
        userId,
        jobId: job.id,
        jobTitle: job.title,
        company: job.company,
        questions,
        createdAt: now,
      },
    });
  } catch (error) {
    if (error instanceof AiConfigError) {
      console.warn('[Interviews] generate skipped:', error.message);
      res.status(503).json({ error: error.message });
      return;
    }
    console.error('[Interviews] generate error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to generate interview prep' });
  }
});

export default router;
