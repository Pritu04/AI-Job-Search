import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { getDb, parseJsonSafe, toBool } from '../db/database.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';
import type {
  CandidateProfile,
  DashboardSummary,
  JobWithMatch,
  NotificationRecord,
  SearchPreferences,
} from '../../shared/types.ts';

const router = express.Router();

function computeProfileCompletion(p: {
  headline: string;
  phone: string;
  city: string;
  state: string;
  currentRole: string;
  highestEducation: string;
  preferredRoles: string[];
  preferredLocations: string[];
  skills: string[];
}): number {
  let score = 0;
  if (p.headline.trim()) score += 10;
  if (p.phone.trim()) score += 10;
  if (p.city.trim() && p.state.trim()) score += 15;
  if (p.currentRole.trim()) score += 10;
  if (p.highestEducation.trim()) score += 15;
  if (p.preferredRoles.length > 0) score += 15;
  if (p.preferredLocations.length > 0) score += 10;
  if (p.skills.length >= 3) score += 15;
  return Math.min(100, score);
}

router.get('/dashboard', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const db = getDb();

    const profileRow = await db.queryOne<{ completion_percent: number }>(
      'SELECT completion_percent FROM candidate_profiles WHERE user_id = $1',
      [userId],
    );
    const primaryResume = await db.queryOne<{ id: string; completion_percent: number }>(
      'SELECT id, completion_percent FROM resumes WHERE user_id = $1 ORDER BY is_primary DESC, created_at DESC LIMIT 1',
      [userId],
    );

    const todayCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const newTodayRow = await db.queryOne<{ count: number | string }>(
      'SELECT COUNT(*) as count FROM jobs WHERE is_active = $1 AND posted_at >= $2',
      [true, todayCutoff],
    );

    const matchStats = primaryResume
      ? await db.queryAll<{ overall_score: number }>(
          'SELECT overall_score FROM job_matches WHERE user_id = $1 AND resume_id = $2',
          [userId, primaryResume.id],
        )
      : [];
    const highMatchCount = matchStats.filter((m) => m.overall_score >= 70).length;

    const appRows = await db.queryAll<{ status: string }>(
      'SELECT status FROM applications WHERE user_id = $1',
      [userId],
    );
    const savedJobsCount = appRows.filter((a) => a.status === 'SAVED' || a.status === 'INTERESTED').length;
    const appliedJobsCount = appRows.filter((a) =>
      ['APPLIED', 'SHORTLISTED', 'INTERVIEW_SCHEDULED', 'SELECTED'].includes(a.status),
    ).length;
    const interviewCount = appRows.filter((a) => a.status === 'INTERVIEW_SCHEDULED').length;

    const recRows = primaryResume
      ? await db.queryAll<Record<string, unknown>>(
          `SELECT j.*, m.overall_score, m.skills_score, m.experience_score, m.role_score, m.education_score,
                  m.location_score, m.salary_score, m.matching_skills, m.missing_skills, m.unverified_skills,
                  m.experience_compatibility, m.education_compatibility, m.location_compatibility, m.ai_recommendation,
                  m.calculated_at, m.resume_id
           FROM job_matches m
           JOIN jobs j ON j.id = m.job_id
           WHERE m.user_id = $1 AND m.resume_id = $2 AND j.is_active = $3
           ORDER BY m.overall_score DESC, j.posted_at DESC
           LIMIT 6`,
          [userId, primaryResume.id, true],
        )
      : [];

    const recentRecommendations: JobWithMatch[] = recRows.map((r) => ({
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
      experienceLevel: String(r.experience_level) as JobWithMatch['experienceLevel'],
      educationRequirement: String(r.education_requirement ?? ''),
      salaryMinInr: r.salary_min_inr ? Number(r.salary_min_inr) : null,
      salaryMaxInr: r.salary_max_inr ? Number(r.salary_max_inr) : null,
      salaryDisplay: String(r.salary_display ?? 'Not disclosed'),
      city: String(r.city),
      state: String(r.state),
      country: String(r.country),
      locationDisplay: String(r.location_display),
      employmentType: String(r.employment_type) as JobWithMatch['employmentType'],
      workMode: String(r.work_mode) as JobWithMatch['workMode'],
      sector: String(r.sector) as JobWithMatch['sector'],
      category: String(r.category) as JobWithMatch['category'],
      postedAt: String(r.posted_at),
      applicationDeadline: r.application_deadline ? String(r.application_deadline) : null,
      originalUrl: String(r.original_url),
      isActive: toBool(r.is_active),
      lastVerifiedAt: String(r.last_verified_at),
      createdAt: String(r.created_at),
      match: {
        id: `${userId}-${String(r.id)}`,
        userId,
        jobId: String(r.id),
        resumeId: String(r.resume_id),
        overallScore: Number(r.overall_score),
        skillsScore: Number(r.skills_score),
        experienceScore: Number(r.experience_score),
        roleScore: Number(r.role_score),
        educationScore: Number(r.education_score),
        locationScore: Number(r.location_score),
        salaryScore: Number(r.salary_score),
        matchingSkills: parseJsonSafe<string[]>(r.matching_skills, []),
        missingSkills: parseJsonSafe<string[]>(r.missing_skills, []),
        unverifiedSkills: parseJsonSafe<string[]>(r.unverified_skills, []),
        experienceCompatibility: String(r.experience_compatibility),
        educationCompatibility: String(r.education_compatibility),
        locationCompatibility: String(r.location_compatibility),
        aiRecommendation: String(r.ai_recommendation),
        calculatedAt: String(r.calculated_at),
      },
    }));

    const notifRows = await db.queryAll<Record<string, unknown>>(
      'SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 5',
      [userId],
    );

    const recentNotifications: NotificationRecord[] = notifRows.map((n) => ({
      id: String(n.id),
      userId: String(n.user_id),
      type: String(n.type) as NotificationRecord['type'],
      title: String(n.title),
      message: String(n.message),
      linkView: n.link_view ? String(n.link_view) : undefined,
      isRead: toBool(n.is_read),
      createdAt: String(n.created_at),
    }));

    const buckets = [
      { bucket: '80–100%', count: matchStats.filter((m) => m.overall_score >= 80).length },
      { bucket: '65–79%', count: matchStats.filter((m) => m.overall_score >= 65 && m.overall_score < 80).length },
      { bucket: '50–64%', count: matchStats.filter((m) => m.overall_score >= 50 && m.overall_score < 65).length },
      { bucket: '<50%', count: matchStats.filter((m) => m.overall_score < 50).length },
    ];

    const totalJobsRow = await db.queryOne<{ count: number | string }>(
      'SELECT COUNT(*) as count FROM jobs WHERE is_active = $1',
      [true],
    );

    const summary: DashboardSummary = {
      totalMatchingJobs: matchStats.length > 0 ? matchStats.length : Number(totalJobsRow?.count ?? 0),
      newJobsToday: Number(newTodayRow?.count ?? 0),
      highMatchJobs: highMatchCount,
      savedJobsCount,
      appliedJobsCount,
      interviewCount,
      resumeCompletionPercent: Number(primaryResume?.completion_percent ?? 0),
      profileCompletionPercent: Number(profileRow?.completion_percent ?? 0),
      recentRecommendations,
      recentNotifications,
      matchDistribution: buckets,
    };

    res.json(summary);
  } catch (error) {
    console.error('[Candidate] dashboard error:', error);
    res.status(500).json({ error: 'Failed to load dashboard metrics' });
  }
});

router.get('/profile', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const db = getDb();
    let row = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM candidate_profiles WHERE user_id = $1',
      [userId],
    );
    if (!row) {
      const now = new Date().toISOString();
      await db.execute(
        'INSERT INTO candidate_profiles (id, user_id, created_at, updated_at) VALUES ($1, $2, $3, $4)',
        [crypto.randomUUID(), userId, now, now],
      );
      row = await db.queryOne<Record<string, unknown>>(
        'SELECT * FROM candidate_profiles WHERE user_id = $1',
        [userId],
      );
    }

    const skillRows = await db.queryAll<{ name: string }>(
      `SELECT s.name FROM candidate_skills cs JOIN skills s ON s.id = cs.skill_id WHERE cs.user_id = $1 ORDER BY s.name ASC`,
      [userId],
    );

    const profile: CandidateProfile = {
      id: String(row!.id),
      userId: String(row!.user_id),
      headline: String(row!.headline ?? ''),
      phone: String(row!.phone ?? ''),
      city: String(row!.city ?? ''),
      state: String(row!.state ?? ''),
      currentRole: String(row!.current_role ?? ''),
      totalExperienceYears: Number(row!.total_experience_years ?? 0),
      highestEducation: String(row!.highest_education ?? ''),
      preferredRoles: parseJsonSafe<string[]>(row!.preferred_roles, []),
      preferredLocations: parseJsonSafe<string[]>(row!.preferred_locations, []),
      preferredWorkModes: parseJsonSafe<string[]>(row!.preferred_work_modes, []),
      expectedSalaryInrMin: row!.expected_salary_inr_min ? Number(row!.expected_salary_inr_min) : null,
      expectedSalaryInrMax: row!.expected_salary_inr_max ? Number(row!.expected_salary_inr_max) : null,
      careerGoal: String(row!.career_goal ?? 'FRESHER') as CandidateProfile['careerGoal'],
      linkedinUrl: String(row!.linkedin_url ?? ''),
      githubUrl: String(row!.github_url ?? ''),
      portfolioUrl: String(row!.portfolio_url ?? ''),
      skills: skillRows.map((s) => s.name),
      completionPercent: Number(row!.completion_percent ?? 0),
      updatedAt: String(row!.updated_at),
    };

    res.json({ profile });
  } catch (error) {
    console.error('[Candidate] get profile error:', error);
    res.status(500).json({ error: 'Failed to load profile' });
  }
});

const profileUpdateSchema = z.object({
  fullName: z.string().trim().min(2).max(100).optional(),
  headline: z.string().max(160).default(''),
  phone: z.string().max(30).default(''),
  city: z.string().max(80).default(''),
  state: z.string().max(80).default(''),
  currentRole: z.string().max(120).default(''),
  totalExperienceYears: z.number().min(0).max(50).default(0),
  highestEducation: z.string().max(160).default(''),
  preferredRoles: z.array(z.string()).default([]),
  preferredLocations: z.array(z.string()).default([]),
  preferredWorkModes: z.array(z.string()).default([]),
  expectedSalaryInrMin: z.number().int().nonnegative().nullable().optional(),
  expectedSalaryInrMax: z.number().int().nonnegative().nullable().optional(),
  careerGoal: z.enum(['FRESHER', 'STUDENT', 'EXPERIENCED', 'GOVERNMENT_ASPIRANT']).default('FRESHER'),
  linkedinUrl: z.string().max(250).default(''),
  githubUrl: z.string().max(250).default(''),
  portfolioUrl: z.string().max(250).default(''),
  skills: z.array(z.string()).default([]),
});

router.put('/profile', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = profileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid profile payload' });
      return;
    }
    const userId = req.authUser!.id;
    const db = getDb();
    const now = new Date().toISOString();
    const d = parsed.data;

    if (d.fullName) {
      await db.execute('UPDATE users SET full_name = $1, updated_at = $2 WHERE id = $3', [
        d.fullName,
        now,
        userId,
      ]);
    }

    const completion = computeProfileCompletion(d);

    await db.execute(
      `UPDATE candidate_profiles
       SET headline = $1, phone = $2, city = $3, state = $4, current_role = $5,
           total_experience_years = $6, highest_education = $7, preferred_roles = $8,
           preferred_locations = $9, preferred_work_modes = $10, expected_salary_inr_min = $11,
           expected_salary_inr_max = $12, career_goal = $13, linkedin_url = $14,
           github_url = $15, portfolio_url = $16, completion_percent = $17, updated_at = $18
       WHERE user_id = $19`,
      [
        d.headline,
        d.phone,
        d.city,
        d.state,
        d.currentRole,
        d.totalExperienceYears,
        d.highestEducation,
        JSON.stringify(d.preferredRoles),
        JSON.stringify(d.preferredLocations),
        JSON.stringify(d.preferredWorkModes),
        d.expectedSalaryInrMin ?? null,
        d.expectedSalaryInrMax ?? null,
        d.careerGoal,
        d.linkedinUrl,
        d.githubUrl,
        d.portfolioUrl,
        completion,
        now,
        userId,
      ],
    );

    // Sync normalized skills
    await db.execute('DELETE FROM candidate_skills WHERE user_id = $1', [userId]);
    for (const rawSkill of Array.from(new Set(d.skills.map((s) => s.trim()).filter(Boolean)))) {
      const norm = rawSkill.toLowerCase();
      let skillRow = await db.queryOne<{ id: string }>(
        'SELECT id FROM skills WHERE normalized_name = $1',
        [norm],
      );
      if (!skillRow) {
        const skillId = crypto.randomUUID();
        await db.execute(
          'INSERT INTO skills (id, name, normalized_name, category, created_at) VALUES ($1, $2, $3, $4, $5)',
          [skillId, rawSkill, norm, 'TECHNICAL', now],
        );
        skillRow = { id: skillId };
      }
      await db.execute(
        'INSERT INTO candidate_skills (id, user_id, skill_id, proficiency_level, verified_from, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [crypto.randomUUID(), userId, skillRow.id, 'INTERMEDIATE', 'PROFILE', now],
      );
    }

    res.json({ ok: true, completionPercent: completion });
  } catch (error) {
    console.error('[Candidate] update profile error:', error);
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

router.get('/preferences', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const db = getDb();
    let row = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM search_preferences WHERE user_id = $1',
      [userId],
    );
    if (!row) {
      await db.execute('INSERT INTO search_preferences (id, user_id, updated_at) VALUES ($1, $2, $3)', [
        crypto.randomUUID(),
        userId,
        new Date().toISOString(),
      ]);
      row = await db.queryOne<Record<string, unknown>>(
        'SELECT * FROM search_preferences WHERE user_id = $1',
        [userId],
      );
    }
    const preferences: SearchPreferences = {
      id: String(row!.id),
      userId: String(row!.user_id),
      targetRoles: parseJsonSafe<string[]>(row!.target_roles, []),
      preferredStates: parseJsonSafe<string[]>(row!.preferred_states, []),
      preferredCities: parseJsonSafe<string[]>(row!.preferred_cities, []),
      workModes: parseJsonSafe<string[]>(row!.work_modes, []),
      sectors: parseJsonSafe<string[]>(row!.sectors, []),
      categories: parseJsonSafe<string[]>(row!.categories, []),
      experienceLevels: parseJsonSafe<string[]>(row!.experience_levels, []),
      notifyFrequency: String(row!.notify_frequency) as SearchPreferences['notifyFrequency'],
      emailNotifications: toBool(row!.email_notifications),
      minMatchAlertScore: Number(row!.min_match_alert_score ?? 70),
    };
    res.json({ preferences });
  } catch (error) {
    console.error('[Candidate] get preferences error:', error);
    res.status(500).json({ error: 'Failed to fetch preferences' });
  }
});

const prefSchema = z.object({
  targetRoles: z.array(z.string()).default([]),
  preferredStates: z.array(z.string()).default([]),
  preferredCities: z.array(z.string()).default([]),
  workModes: z.array(z.string()).default([]),
  sectors: z.array(z.string()).default([]),
  categories: z.array(z.string()).default([]),
  experienceLevels: z.array(z.string()).default([]),
  notifyFrequency: z.enum(['INSTANT', 'DAILY', 'WEEKLY', 'OFF']).default('DAILY'),
  emailNotifications: z.boolean().default(true),
  minMatchAlertScore: z.number().int().min(30).max(95).default(70),
});

router.put('/preferences', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = prefSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid preferences data' });
      return;
    }
    const db = getDb();
    const d = parsed.data;
    await db.execute(
      `UPDATE search_preferences
       SET target_roles = $1, preferred_states = $2, preferred_cities = $3, work_modes = $4,
           sectors = $5, categories = $6, experience_levels = $7, notify_frequency = $8,
           email_notifications = $9, min_match_alert_score = $10, updated_at = $11
       WHERE user_id = $12`,
      [
        JSON.stringify(d.targetRoles),
        JSON.stringify(d.preferredStates),
        JSON.stringify(d.preferredCities),
        JSON.stringify(d.workModes),
        JSON.stringify(d.sectors),
        JSON.stringify(d.categories),
        JSON.stringify(d.experienceLevels),
        d.notifyFrequency,
        d.emailNotifications,
        d.minMatchAlertScore,
        new Date().toISOString(),
        req.authUser!.id,
      ],
    );
    res.json({ ok: true });
  } catch (error) {
    console.error('[Candidate] update preferences error:', error);
    res.status(500).json({ error: 'Failed to save preferences' });
  }
});

router.get('/notifications', requireAuth, async (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const rows = await db.queryAll<Record<string, unknown>>(
      'SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50',
      [req.authUser!.id],
    );
    const notifications: NotificationRecord[] = rows.map((n) => ({
      id: String(n.id),
      userId: String(n.user_id),
      type: String(n.type) as NotificationRecord['type'],
      title: String(n.title),
      message: String(n.message),
      linkView: n.link_view ? String(n.link_view) : undefined,
      isRead: toBool(n.is_read),
      createdAt: String(n.created_at),
    }));
    res.json({ notifications });
  } catch (error) {
    console.error('[Candidate] notifications error:', error);
    res.status(500).json({ error: 'Failed to load notifications' });
  }
});

router.post('/notifications/:id/read', requireAuth, async (req: AuthRequest, res) => {
  const db = getDb();
  await db.execute('UPDATE notifications SET is_read = $1 WHERE id = $2 AND user_id = $3', [
    true,
    req.params.id,
    req.authUser!.id,
  ]);
  res.json({ ok: true });
});

router.post('/notifications/read-all', requireAuth, async (req: AuthRequest, res) => {
  const db = getDb();
  await db.execute('UPDATE notifications SET is_read = $1 WHERE user_id = $2', [
    true,
    req.authUser!.id,
  ]);
  res.json({ ok: true });
});

export default router;
