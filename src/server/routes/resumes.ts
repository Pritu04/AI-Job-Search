import crypto from 'node:crypto';
import fs from 'node:fs';
import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import { getDb, parseJsonSafe, toBool } from '../db/database.ts';
import { recordAuditLog, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { extractAndAnalyzeResume, makeResumeAtsFriendlyAI } from '../services/aiService.ts';
import {
  makeResumeAtsFriendlyDeterministic,
  normalizeDiffSummary,
  normalizeParsedResumeData,
  parseAndAuditResumeDeterministic,
  repairParsedResumeWithRawText,
} from '../services/resumeOptimizerService.ts';
import {
  extractTextFromResumeBuffer,
  getCanonicalResumeMimeType,
  resolveSafeStoragePath,
  ResumeValidationError,
  saveOriginalResumeFile,
  validateResumeFileSignature,
} from '../services/documentService.ts';
import type { ParsedResumeData, ResumeAnalysisResult, ResumeRecord } from '../../shared/types.ts';

async function replaceResumeDerivedSkills(
  db: ReturnType<typeof getDb>,
  userId: string,
  rawSkills: string[],
  now: string,
): Promise<void> {
  // Always clear previously resume-derived skills so switching or replacing resumes never leaks stale skills
  await db.execute("DELETE FROM candidate_skills WHERE user_id = $1 AND verified_from = 'RESUME'", [
    userId,
  ]);

  const uniqueSkills = new Map<string, string>();
  for (const rawSkill of rawSkills) {
    const clean = rawSkill.trim();
    if (!clean) continue;
    const norm = clean.toLowerCase();
    if (!uniqueSkills.has(norm)) uniqueSkills.set(norm, clean);
  }
  if (uniqueSkills.size === 0) return;

  const existingSkills = await db.queryAll<{ id: string; normalized_name: string }>(
    'SELECT id, normalized_name FROM skills',
  );
  const skillIdByNorm = new Map(existingSkills.map((r) => [r.normalized_name.toLowerCase(), r.id]));

  const existingCandSkills = await db.queryAll<{ skill_id: string }>(
    'SELECT skill_id FROM candidate_skills WHERE user_id = $1',
    [userId],
  );
  const candSkillIds = new Set(existingCandSkills.map((r) => r.skill_id));

  for (const [norm, clean] of uniqueSkills.entries()) {
    let skillId = skillIdByNorm.get(norm);
    if (!skillId) {
      skillId = crypto.randomUUID();
      await db.execute(
        'INSERT INTO skills (id, name, normalized_name, category, created_at) VALUES ($1, $2, $3, $4, $5)',
        [skillId, clean, norm, 'TECHNICAL', now],
      );
      skillIdByNorm.set(norm, skillId);
    }
    if (!candSkillIds.has(skillId)) {
      await db.execute(
        'INSERT INTO candidate_skills (id, user_id, skill_id, proficiency_level, verified_from, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [crypto.randomUUID(), userId, skillId, 'INTERMEDIATE', 'RESUME', now],
      );
      candSkillIds.add(skillId);
    }
  }
}

function collectTechnicalSkillsFromParsed(parsed: ParsedResumeData, ai?: ResumeAnalysisResult | null): string[] {
  const projectTechs = (parsed.projects ?? []).flatMap((p) => p.technologies ?? []);
  return [
    ...(parsed.technicalSkills ?? []),
    ...projectTechs,
    ...(ai?.technicalSkills ?? []),
  ];
}

async function syncSkillsFromCurrentPrimaryResume(
  db: ReturnType<typeof getDb>,
  userId: string,
  now: string,
): Promise<void> {
  const primaryRow = await db.queryOne<Record<string, unknown>>(
    'SELECT id, is_primary, parsed_data, ai_analysis FROM resumes WHERE user_id = $1 ORDER BY is_primary DESC, created_at DESC LIMIT 1',
    [userId],
  );
  if (!primaryRow) {
    await replaceResumeDerivedSkills(db, userId, [], now);
    return;
  }
  if (!toBool(primaryRow.is_primary)) {
    await db.execute('UPDATE resumes SET is_primary = $1 WHERE id = $2', [true, String(primaryRow.id)]);
  }
  const parsedData = parseJsonSafe<ParsedResumeData>(primaryRow.parsed_data, {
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
  });
  const aiAnalysis = primaryRow.ai_analysis
    ? parseJsonSafe<ResumeAnalysisResult | null>(primaryRow.ai_analysis, null)
    : null;
  await replaceResumeDerivedSkills(
    db,
    userId,
    collectTechnicalSkillsFromParsed(parsedData, aiAnalysis),
    now,
  );
}

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

function handleResumeMultipart(req: express.Request, res: express.Response, next: express.NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ error: 'Resume file exceeds the 5MB size limit.' });
        return;
      }
      res.status(400).json({ error: err.message });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid file upload request.' });
  });
}

function computeResumeCompletion(data: ParsedResumeData): number {
  let score = 0;
  if (data.fullName) score += 10;
  if (data.email) score += 10;
  if (data.phone) score += 10;
  if (data.careerSummary) score += 15;
  if (data.education.length > 0) score += 15;
  if (data.workExperience.length > 0 || data.projects.length > 0) score += 20;
  if (data.technicalSkills.length > 0) score += 15;
  if (data.certifications.length > 0 || data.achievements.length > 0) score += 5;
  return Math.min(100, score);
}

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
    aiAnalysis: row.ai_analysis ? parseJsonSafe<ResumeAnalysisResult | null>(row.ai_analysis, null) : null,
    isPrimary: toBool(row.is_primary),
    completionPercent: Number(row.completion_percent ?? 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

router.get('/', requireAuth, async (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const rows = await db.queryAll<Record<string, unknown>>(
      'SELECT * FROM resumes WHERE user_id = $1 ORDER BY is_primary DESC, created_at DESC',
      [req.authUser!.id],
    );
    res.json({ resumes: rows.map(mapResumeRow) });
  } catch (error) {
    console.error('[Resumes] list error:', error);
    res.status(500).json({ error: 'Failed to load resumes' });
  }
});

router.post('/upload', requireAuth, handleResumeMultipart, async (req: AuthRequest, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please select a PDF or DOCX resume file (max 5MB).' });
      return;
    }

    const fileType = validateResumeFileSignature(
      req.file.buffer,
      req.file.mimetype,
      req.file.originalname,
    );

    const userId = req.authUser!.id;
    const rawText = await extractTextFromResumeBuffer(req.file.buffer, fileType, userId);

    let extracted: { parsedData: ParsedResumeData; aiAnalysis: ResumeAnalysisResult };
    try {
      extracted = await extractAndAnalyzeResume(rawText, userId);
    } catch (aiErr) {
      console.warn(
        '[Resumes] AI upload audit fallback activated:',
        aiErr instanceof Error ? aiErr.message : aiErr,
      );
      extracted = parseAndAuditResumeDeterministic(rawText);
    }

    const parsedData = normalizeParsedResumeData(extracted.parsedData);
    const aiAnalysis = extracted.aiAnalysis;
    const storedFileName = await saveOriginalResumeFile(req.file.buffer, fileType);
    const canonicalMimeType = getCanonicalResumeMimeType(fileType);

    const db = getDb();
    const now = new Date().toISOString();
    // Newly uploaded resumes immediately become the active primary resume for job matching
    await db.execute('UPDATE resumes SET is_primary = $1 WHERE user_id = $2', [false, userId]);
    const isPrimary = true;
    const resumeId = crypto.randomUUID();
    const title =
      (typeof req.body?.title === 'string' && req.body.title.trim()) ||
      req.file.originalname.replace(/\.(pdf|docx?|html?|png|jpe?g|webp|txt)$/i, '');
    const completion = computeResumeCompletion(parsedData);

    await db.execute(
      `INSERT INTO resumes (
        id, user_id, title, original_file_name, stored_file_path, file_mime_type,
        file_size_bytes, raw_text, parsed_data, ai_analysis, is_primary, completion_percent,
        created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        resumeId,
        userId,
        title,
        req.file.originalname,
        storedFileName,
        canonicalMimeType,
        req.file.size,
        rawText,
        JSON.stringify(parsedData),
        JSON.stringify(aiAnalysis),
        isPrimary,
        completion,
        now,
        now,
      ],
    );

    await replaceResumeDerivedSkills(
      db,
      userId,
      collectTechnicalSkillsFromParsed(parsedData, aiAnalysis),
      now,
    );
    await db.execute('DELETE FROM job_matches WHERE user_id = $1 AND resume_id = $2', [userId, resumeId]);
    await recordAuditLog(userId, 'RESUME_UPLOADED', 'resume', resumeId, { fileName: req.file.originalname }, req.ip);

    const saved = await db.queryOne<Record<string, unknown>>('SELECT * FROM resumes WHERE id = $1', [resumeId]);
    res.status(201).json({ resume: mapResumeRow(saved!) });
  } catch (error) {
    if (error instanceof ResumeValidationError) {
      res.status(400).json({ error: error.message });
      return;
    }
    console.error('[Resumes] upload error:', error);
    const msg = error instanceof Error ? error.message : 'Failed to process resume upload';
    res.status(500).json({ error: msg });
  }
});

const pasteResumeSchema = z.object({
  title: z.string().trim().min(1).max(150).optional(),
  rawText: z.string().trim().min(60, 'Please paste at least 60 characters of resume text').max(40000),
});

router.post('/from-text', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = pasteResumeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid resume text' });
      return;
    }

    const userId = req.authUser!.id;
    const rawText = parsed.data.rawText;
    const buf = Buffer.from(rawText, 'utf8');

    let extracted: { parsedData: ParsedResumeData; aiAnalysis: ResumeAnalysisResult };
    try {
      extracted = await extractAndAnalyzeResume(rawText, userId);
    } catch (aiErr) {
      console.warn(
        '[Resumes] AI from-text audit fallback activated:',
        aiErr instanceof Error ? aiErr.message : aiErr,
      );
      extracted = parseAndAuditResumeDeterministic(rawText);
    }

    const parsedData = normalizeParsedResumeData(extracted.parsedData);
    const aiAnalysis = extracted.aiAnalysis;
    const storedFileName = await saveOriginalResumeFile(buf, 'txt');

    const db = getDb();
    const now = new Date().toISOString();
    await db.execute('UPDATE resumes SET is_primary = $1 WHERE user_id = $2', [false, userId]);
    const isPrimary = true;
    const resumeId = crypto.randomUUID();
    const title =
      parsed.data.title || (parsedData.fullName ? `${parsedData.fullName} Resume` : 'Pasted Resume');
    const completion = computeResumeCompletion(parsedData);

    await db.execute(
      `INSERT INTO resumes (
        id, user_id, title, original_file_name, stored_file_path, file_mime_type,
        file_size_bytes, raw_text, parsed_data, ai_analysis, is_primary, completion_percent,
        created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        resumeId,
        userId,
        title,
        'pasted-resume.txt',
        storedFileName,
        'text/plain; charset=utf-8',
        buf.length,
        rawText,
        JSON.stringify(parsedData),
        JSON.stringify(aiAnalysis),
        isPrimary,
        completion,
        now,
        now,
      ],
    );

    await replaceResumeDerivedSkills(
      db,
      userId,
      collectTechnicalSkillsFromParsed(parsedData, aiAnalysis),
      now,
    );
    await db.execute('DELETE FROM job_matches WHERE user_id = $1 AND resume_id = $2', [userId, resumeId]);
    await recordAuditLog(userId, 'RESUME_TEXT_IMPORTED', 'resume', resumeId, { length: rawText.length }, req.ip);

    const saved = await db.queryOne<Record<string, unknown>>('SELECT * FROM resumes WHERE id = $1', [resumeId]);
    res.status(201).json({ resume: mapResumeRow(saved!) });
  } catch (error) {
    console.error('[Resumes] from-text error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to analyze pasted resume' });
  }
});

const parsedResumeSchema = z.object({
  title: z.string().trim().min(1).max(150).optional(),
  parsedData: z.object({
    fullName: z.string().default(''),
    email: z.string().default(''),
    phone: z.string().default(''),
    location: z.string().default(''),
    careerSummary: z.string().default(''),
    education: z.array(z.any()).default([]),
    workExperience: z.array(z.any()).default([]),
    technicalSkills: z.array(z.string()).default([]),
    softSkills: z.array(z.string()).default([]),
    projects: z.array(z.any()).default([]),
    certifications: z.array(z.string()).default([]),
    achievements: z.array(z.string()).default([]),
  }),
});

router.put('/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = parsedResumeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid resume data' });
      return;
    }
    const db = getDb();
    const existing = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM resumes WHERE id = $1 AND user_id = $2',
      [req.params.id, req.authUser!.id],
    );
    if (!existing) {
      res.status(404).json({ error: 'Resume not found' });
      return;
    }

    const updatedData = parsed.data.parsedData as ParsedResumeData;
    const completion = computeResumeCompletion(updatedData);
    const now = new Date().toISOString();

    await db.execute(
      `UPDATE resumes SET title = $1, parsed_data = $2, completion_percent = $3, updated_at = $4 WHERE id = $5 AND user_id = $6`,
      [
        parsed.data.title ?? String(existing.title),
        JSON.stringify(updatedData),
        completion,
        now,
        req.params.id,
        req.authUser!.id,
      ],
    );

    const userId = req.authUser!.id;
    if (toBool(existing.is_primary)) {
      await replaceResumeDerivedSkills(
        db,
        userId,
        collectTechnicalSkillsFromParsed(updatedData),
        now,
      );
      await db.execute('DELETE FROM job_matches WHERE user_id = $1 AND resume_id = $2', [
        userId,
        req.params.id,
      ]);
    }

    const updated = await db.queryOne<Record<string, unknown>>('SELECT * FROM resumes WHERE id = $1', [req.params.id]);
    res.json({ resume: mapResumeRow(updated!) });
  } catch (error) {
    console.error('[Resumes] update error:', error);
    res.status(500).json({ error: 'Failed to update resume' });
  }
});

router.post('/:id/analyze', requireAuth, async (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const userId = req.authUser!.id;
    const existing = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM resumes WHERE id = $1 AND user_id = $2',
      [req.params.id, userId],
    );
    if (!existing) {
      res.status(404).json({ error: 'Resume not found' });
      return;
    }
    const rawText = String(existing.raw_text);
    const currentParsed = parseJsonSafe<ParsedResumeData>(existing.parsed_data, {} as ParsedResumeData);
    let aiAnalysis: ResumeAnalysisResult;
    let repairedParsed = repairParsedResumeWithRawText(currentParsed, rawText);
    try {
      const aiRes = await extractAndAnalyzeResume(rawText, userId);
      aiAnalysis = aiRes.aiAnalysis;
      repairedParsed = repairParsedResumeWithRawText(aiRes.parsedData, rawText);
    } catch (aiErr) {
      console.warn(
        '[Resumes] AI re-analyze fallback activated:',
        aiErr instanceof Error ? aiErr.message : aiErr,
      );
      const det = parseAndAuditResumeDeterministic(rawText);
      aiAnalysis = det.aiAnalysis;
      repairedParsed = det.parsedData;
    }
    const now = new Date().toISOString();
    const completion = computeResumeCompletion(repairedParsed);
    await db.execute(
      'UPDATE resumes SET parsed_data = $1, ai_analysis = $2, completion_percent = $3, updated_at = $4 WHERE id = $5',
      [JSON.stringify(repairedParsed), JSON.stringify(aiAnalysis), completion, now, req.params.id],
    );
    if (toBool(existing.is_primary)) {
      await replaceResumeDerivedSkills(
        db,
        userId,
        collectTechnicalSkillsFromParsed(repairedParsed, aiAnalysis),
        now,
      );
      await db.execute('DELETE FROM job_matches WHERE user_id = $1 AND resume_id = $2', [
        userId,
        req.params.id,
      ]);
    }
    res.json({ aiAnalysis, parsedData: repairedParsed });
  } catch (error) {
    console.error('[Resumes] analyze error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'AI analysis failed' });
  }
});

router.post('/:id/make-ats-friendly', requireAuth, async (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const userId = req.authUser!.id;
    const existing = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM resumes WHERE id = $1 AND user_id = $2',
      [req.params.id, userId],
    );
    if (!existing) {
      res.status(404).json({ error: 'Resume not found' });
      return;
    }

    const resume = mapResumeRow(existing);
    const targetRole =
      typeof req.body?.targetRole === 'string' ? req.body.targetRole.trim() : undefined;

    let upgraded: Awaited<ReturnType<typeof makeResumeAtsFriendlyAI>>;
    try {
      upgraded = await makeResumeAtsFriendlyAI({ resume, targetRole, userId });
    } catch (aiErr) {
      console.warn(
        '[Resumes] AI make-ats-friendly fallback activated:',
        aiErr instanceof Error ? aiErr.message : aiErr,
      );
      upgraded = makeResumeAtsFriendlyDeterministic({ resume, targetRole });
    }

    const atsFriendlyData = normalizeParsedResumeData(upgraded.atsFriendlyData, resume.parsedData);
    const diffSummary = normalizeDiffSummary(upgraded.diffSummary);
    const appliedImprovements = Array.isArray(upgraded.appliedImprovements)
      ? upgraded.appliedImprovements.filter(Boolean)
      : [];

    const versionId = crypto.randomUUID();
    const now = new Date().toISOString();
    const roleLabel = targetRole || resume.aiAnalysis?.suggestedJobRoles?.[0] || 'ATS Standard';
    const versionName = `${resume.title} — ATS-Friendly (${upgraded.afterAtsScore}%)`;

    await db.execute(
      `INSERT INTO resume_versions (
        id, user_id, resume_id, job_id, job_title, company_name, version_name,
        customized_data, diff_summary, created_at, updated_at
      ) VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, $8, $9, $10)`,
      [
        versionId,
        userId,
        resume.id,
        roleLabel,
        'ATS-Friendly Format',
        versionName,
        JSON.stringify(atsFriendlyData),
        JSON.stringify(diffSummary),
        now,
        now,
      ],
    );

    res.status(201).json({
      versionId,
      versionName,
      beforeAtsScore: upgraded.beforeAtsScore,
      afterAtsScore: upgraded.afterAtsScore,
      appliedImprovements,
      atsFriendlyData,
      diffSummary,
    });
  } catch (error) {
    console.error('[Resumes] make-ats-friendly error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to optimize resume for ATS' });
  }
});

router.post('/:id/primary', requireAuth, async (req: AuthRequest, res) => {
  const db = getDb();
  const userId = req.authUser!.id;
  const existing = await db.queryOne<{ id: string }>(
    'SELECT id FROM resumes WHERE id = $1 AND user_id = $2',
    [req.params.id, userId],
  );
  if (!existing) {
    res.status(404).json({ error: 'Resume not found' });
    return;
  }
  const now = new Date().toISOString();
  await db.execute('UPDATE resumes SET is_primary = $1 WHERE user_id = $2', [false, userId]);
  await db.execute('UPDATE resumes SET is_primary = $1, updated_at = $2 WHERE id = $3', [
    true,
    now,
    req.params.id,
  ]);
  await syncSkillsFromCurrentPrimaryResume(db, userId, now);
  res.json({ ok: true });
});

router.get('/:id/original', requireAuth, async (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const row = await db.queryOne<{
      stored_file_path: string;
      original_file_name: string;
      file_mime_type: string;
    }>('SELECT stored_file_path, original_file_name, file_mime_type FROM resumes WHERE id = $1 AND user_id = $2', [
      req.params.id,
      req.authUser!.id,
    ]);
    if (!row) {
      res.status(404).json({ error: 'Resume file not found' });
      return;
    }
    const safePath = resolveSafeStoragePath(row.stored_file_path);
    if (!fs.existsSync(safePath)) {
      res.status(404).json({ error: 'Original file is not available on disk' });
      return;
    }
    res.setHeader('Content-Type', row.file_mime_type);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(row.original_file_name)}"`);
    fs.createReadStream(safePath).pipe(res);
  } catch (error) {
    console.error('[Resumes] download original error:', error);
    res.status(500).json({ error: 'Failed to download original resume' });
  }
});

router.delete('/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const userId = req.authUser!.id;
    const row = await db.queryOne<{ stored_file_path: string }>(
      'SELECT stored_file_path FROM resumes WHERE id = $1 AND user_id = $2',
      [req.params.id, userId],
    );
    if (!row) {
      res.status(404).json({ error: 'Resume not found' });
      return;
    }
    await db.execute('DELETE FROM job_matches WHERE user_id = $1 AND resume_id = $2', [
      userId,
      req.params.id,
    ]);
    await db.execute('DELETE FROM resumes WHERE id = $1 AND user_id = $2', [
      req.params.id,
      userId,
    ]);
    await syncSkillsFromCurrentPrimaryResume(db, userId, new Date().toISOString());
    try {
      const safePath = resolveSafeStoragePath(row.stored_file_path);
      if (fs.existsSync(safePath)) await fs.promises.unlink(safePath);
    } catch {
      // ignore missing file cleanup
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('[Resumes] delete error:', error);
    res.status(500).json({ error: 'Failed to delete resume' });
  }
});

export default router;
