import crypto from 'node:crypto';
import express from 'express';
import { getDb, parseJsonSafe, toBool } from '../db/database.ts';
import { optionalAuth, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { AiConfigError, analyzeJobMatchWithAI, discoverJobsAcrossPortalsAI } from '../services/aiService.ts';
import {
  classifyJobMetadata,
  extractSkillsFromText,
  fetchDirectPortalJobsForResume,
  runAllEnabledJobCollectors,
  validateExternalUrlSafe,
} from '../services/jobCollectorService.ts';
import type {
  ApplicationStatus,
  CandidateProfile,
  JobMatchRecord,
  JobRecord,
  JobWithMatch,
  ParsedResumeData,
  ResumeAnalysisResult,
  ResumeRecord,
} from '../../shared/types.ts';

const router = express.Router();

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

router.get('/', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    const workMode = typeof req.query.workMode === 'string' ? req.query.workMode.trim() : '';
    const sector = typeof req.query.sector === 'string' ? req.query.sector.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const experienceLevel =
      typeof req.query.experienceLevel === 'string' ? req.query.experienceLevel.trim() : '';

    const conditions: string[] = ['is_active = $1'];
    const params: Array<string | number | boolean | null> = [true];
    let pIdx = 2;

    if (state && state !== 'ALL') {
      conditions.push(`LOWER(state) = $${pIdx++}`);
      params.push(state.toLowerCase());
    }
    if (workMode && workMode !== 'ALL') {
      conditions.push(`work_mode = $${pIdx++}`);
      params.push(workMode);
    }
    if (sector && sector !== 'ALL') {
      conditions.push(`sector = $${pIdx++}`);
      params.push(sector);
    }
    if (category && category !== 'ALL') {
      conditions.push(`category = $${pIdx++}`);
      params.push(category);
    }
    if (experienceLevel && experienceLevel !== 'ALL') {
      conditions.push(`experience_level = $${pIdx++}`);
      params.push(experienceLevel);
    }
    if (q) {
      conditions.push(
        `(LOWER(title) LIKE $${pIdx} OR LOWER(company) LIKE $${pIdx} OR LOWER(description) LIKE $${pIdx} OR LOWER(required_skills) LIKE $${pIdx})`,
      );
      params.push(`%${q}%`);
      pIdx++;
    }

    const sql = `SELECT * FROM jobs WHERE ${conditions.join(' AND ')} ORDER BY posted_at DESC LIMIT 80`;
    const jobRows = await db.queryAll<Record<string, unknown>>(sql, params);
    const jobs: JobWithMatch[] = jobRows.map(mapJobRow);

    if (req.authUser) {
      const userId = req.authUser.id;
      const matches = await db.queryAll<Record<string, unknown>>(
        'SELECT * FROM job_matches WHERE user_id = $1',
        [userId],
      );
      const apps = await db.queryAll<{ job_id: string; status: ApplicationStatus }>(
        'SELECT job_id, status FROM applications WHERE user_id = $1',
        [userId],
      );
      const matchMap = new Map<string, JobMatchRecord>();
      for (const m of matches) {
        matchMap.set(String(m.job_id), {
          id: String(m.id),
          userId: String(m.user_id),
          jobId: String(m.job_id),
          resumeId: String(m.resume_id),
          overallScore: Number(m.overall_score),
          skillsScore: Number(m.skills_score),
          experienceScore: Number(m.experience_score),
          roleScore: Number(m.role_score),
          educationScore: Number(m.education_score),
          locationScore: Number(m.location_score),
          salaryScore: Number(m.salary_score),
          matchingSkills: parseJsonSafe<string[]>(m.matching_skills, []),
          missingSkills: parseJsonSafe<string[]>(m.missing_skills, []),
          unverifiedSkills: parseJsonSafe<string[]>(m.unverified_skills, []),
          experienceCompatibility: String(m.experience_compatibility),
          educationCompatibility: String(m.education_compatibility),
          locationCompatibility: String(m.location_compatibility),
          aiRecommendation: String(m.ai_recommendation),
          calculatedAt: String(m.calculated_at),
        });
      }
      const appMap = new Map(apps.map((a) => [a.job_id, a.status]));
      for (const job of jobs) {
        job.match = matchMap.get(job.id) ?? null;
        const appStatus = appMap.get(job.id) ?? null;
        job.applicationStatus = appStatus;
        job.isSaved = Boolean(appStatus);
      }
    }

    res.json({ jobs });
  } catch (error) {
    console.error('[Jobs] search error:', error);
    res.status(500).json({ error: 'Failed to search jobs' });
  }
});

router.post('/collect', requireAuth, async (_req: AuthRequest, res) => {
  try {
    const results = await runAllEnabledJobCollectors();
    res.json({ results });
  } catch (error) {
    console.error('[Jobs] collect error:', error);
    res.status(500).json({ error: 'Job collection failed' });
  }
});

router.post('/discover-from-resume', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const db = getDb();

    const requestedResumeId = typeof req.body?.resumeId === 'string' ? req.body.resumeId.trim() : '';
    const portals = Array.isArray(req.body?.portals)
      ? req.body.portals.map((p: unknown) => String(p).trim()).filter(Boolean)
      : ['LinkedIn', 'Naukri.com', 'Indeed India', 'Internshala', 'Foundit', 'Wellfound', 'NCS'];
    const preferredRole =
      typeof req.body?.preferredRole === 'string' ? req.body.preferredRole.trim() : '';
    const preferredLocation =
      typeof req.body?.preferredLocation === 'string' ? req.body.preferredLocation.trim() : '';

    let resumeData: ResumeRecord;
    let profile: CandidateProfile | null;

    if (requestedResumeId) {
      const customRow = await db.queryOne<Record<string, unknown>>(
        'SELECT * FROM resumes WHERE id = $1 AND user_id = $2',
        [requestedResumeId, userId],
      );
      if (!customRow) {
        res.status(404).json({ error: 'Selected resume not found' });
        return;
      }
      const primaryLoaded = await getPrimaryResumeAndProfile(userId);
      profile = primaryLoaded.profile;
      resumeData = {
        id: String(customRow.id),
        userId: String(customRow.user_id),
        title: String(customRow.title),
        originalFileName: String(customRow.original_file_name),
        fileMimeType: String(customRow.file_mime_type),
        fileSizeBytes: Number(customRow.file_size_bytes),
        rawText: String(customRow.raw_text),
        parsedData: parseJsonSafe<ParsedResumeData>(customRow.parsed_data, primaryLoaded.resume.parsedData),
        aiAnalysis: customRow.ai_analysis
          ? parseJsonSafe<ResumeAnalysisResult | null>(customRow.ai_analysis, null)
          : null,
        isPrimary: toBool(customRow.is_primary),
        completionPercent: Number(customRow.completion_percent ?? 0),
        createdAt: String(customRow.created_at),
        updatedAt: String(customRow.updated_at),
      };
    } else {
      const loaded = await getPrimaryResumeAndProfile(userId);
      resumeData = loaded.resume;
      profile = loaded.profile;
    }

    const derivedRoles = preferredRole
      ? [preferredRole]
      : (
          profile?.preferredRoles?.length
            ? profile.preferredRoles
            : resumeData.aiAnalysis?.suggestedJobRoles ?? []
        ).slice(0, 3);
    const effectiveRoles = derivedRoles.length
      ? derivedRoles
      : [
          resumeData.parsedData.workExperience?.[0]?.title ||
            `${resumeData.parsedData.technicalSkills.slice(0, 2).join(' ')} Developer`.trim() ||
            'Software Engineer',
        ];
    const effectiveLocation =
      preferredLocation || profile?.city || resumeData.parsedData.location || 'India';
    const topSkills = Array.from(
      new Set([...resumeData.parsedData.technicalSkills, ...(profile?.skills ?? [])]),
    ).slice(0, 10);

    const [aiSettled, directSettled] = await Promise.allSettled([
      discoverJobsAcrossPortalsAI({
        resume: resumeData,
        profile,
        portals,
        preferredRole,
        preferredLocation,
        userId,
      }),
      fetchDirectPortalJobsForResume({
        roles: effectiveRoles,
        skills: topSkills,
        location: effectiveLocation,
        portals,
      }),
    ]);

    const aiDiscovery =
      aiSettled.status === 'fulfilled'
        ? aiSettled.value
        : {
            searchedRoles: effectiveRoles,
            searchedLocation: effectiveLocation,
            jobs: [],
            groundingSources: [],
            groundingNote: undefined,
          };
    const directJobs = directSettled.status === 'fulfilled' ? directSettled.value : [];

    const combinedItems = [...aiDiscovery.jobs, ...directJobs];
    const seenKeys = new Set<string>();

    // Ensure dedicated AI Multi-Portal Search job_sources record exists
    const now = new Date().toISOString();
    let portalSource = await db.queryOne<{ id: string }>(
      "SELECT id FROM job_sources WHERE connector_type = 'AI_PORTAL_SEARCH'",
    );
    if (!portalSource) {
      const sourceId = crypto.randomUUID();
      await db.execute(
        `INSERT INTO job_sources (id, name, connector_type, base_url, is_enabled, schedule_cron, requires_api_key, last_run_at, last_status, total_jobs_collected, created_at, updated_at)
         VALUES ($1, $2, 'AI_PORTAL_SEARCH', $3, $4, 'manual', $5, $6, 'SUCCESS', 0, $7, $8)`,
        [
          sourceId,
          'AI Multi-Portal Search (LinkedIn, Naukri & India Portals)',
          'https://www.google.com/search',
          true,
          false,
          now,
          now,
          now,
        ],
      );
      portalSource = { id: sourceId };
    }

    const savedJobs: JobWithMatch[] = [];
    for (const item of combinedItems) {
      try {
        validateExternalUrlSafe(item.applyUrl);
      } catch {
        continue;
      }

      const dedupKey = `${item.title.toLowerCase()}|${item.company.toLowerCase()}|${item.location.toLowerCase()}`;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      const dedupHash = crypto.createHash('sha256').update(dedupKey).digest('hex');
      const existingJob = await db.queryOne<Record<string, unknown>>(
        'SELECT * FROM jobs WHERE dedup_hash = $1',
        [dedupHash],
      );

      let jobRecord: JobRecord;
      if (existingJob) {
        await db.execute(
          'UPDATE jobs SET last_verified_at = $1, is_active = $2, updated_at = $3 WHERE id = $4',
          [now, true, now, String(existingJob.id)],
        );
        jobRecord = mapJobRow(existingJob);
      } else {
        const jobId = crypto.randomUUID();
        const meta = classifyJobMetadata(item.title, item.description, item.location);
        const skills = Array.from(
          new Set([...item.requiredSkills, ...extractSkillsFromText(`${item.title} ${item.description}`)]),
        );
        const sourceDisplay = `${item.portalName} (AI Search)`;

        await db.execute(
          `INSERT INTO jobs (
            id, source_id, source_name, external_job_id, dedup_hash, title, company, description,
            required_skills, preferred_skills, experience_min_years, experience_level, education_requirement,
            salary_min_inr, salary_max_inr, salary_display, city, state, country, location_display,
            employment_type, work_mode, sector, category, posted_at, original_url, is_active,
            last_verified_at, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8,
            $9, $10, $11, $12, $13,
            NULL, NULL, $14, $15, $16, 'India', $17,
            $18, $19, $20, $21, $22, $23, $24,
            $25, $26, $27
          )`,
          [
            jobId,
            portalSource.id,
            sourceDisplay,
            dedupHash.slice(0, 24),
            dedupHash,
            item.title,
            item.company,
            item.description,
            JSON.stringify(skills.slice(0, 8)),
            JSON.stringify(skills.slice(8, 14)),
            meta.experienceMinYears,
            item.experienceLevel || meta.experienceLevel,
            'Relevant Degree / Diploma or Equivalent Experience',
            item.salaryDisplay,
            meta.city,
            meta.state,
            item.location || meta.locationDisplay,
            item.experienceLevel === 'INTERNSHIP' ? 'INTERNSHIP' : 'FULL_TIME',
            item.workMode || meta.workMode,
            meta.sector,
            meta.category,
            now,
            item.applyUrl,
            true,
            now,
            now,
            now,
          ],
        );

        const insertedRow = await db.queryOne<Record<string, unknown>>('SELECT * FROM jobs WHERE id = $1', [jobId]);
        jobRecord = mapJobRow(insertedRow!);
      }

      savedJobs.push({ ...jobRecord, match: null, isSaved: false, applicationStatus: null });
    }

    // Update source metrics
    await db.execute(
      `UPDATE job_sources SET last_run_at = $1, last_status = 'SUCCESS', total_jobs_collected = total_jobs_collected + $2, updated_at = $3 WHERE id = $4`,
      [now, savedJobs.length, now, portalSource.id],
    );

    // Run compatibility scoring in parallel for up to top 5 discovered jobs so match % shows immediately
    const scoreResults = await Promise.allSettled(
      savedJobs.slice(0, 5).map(async (job) => {
        const scored = await analyzeJobMatchWithAI({ resume: resumeData, profile, job, userId });
        const matchId = crypto.randomUUID();
        await db.execute(
          'DELETE FROM job_matches WHERE user_id = $1 AND job_id = $2 AND resume_id = $3',
          [userId, job.id, resumeData.id],
        );
        await db.execute(
          `INSERT INTO job_matches (
            id, user_id, job_id, resume_id, overall_score, skills_score, experience_score,
            role_score, education_score, location_score, salary_score, matching_skills,
            missing_skills, unverified_skills, experience_compatibility, education_compatibility,
            location_compatibility, ai_recommendation, calculated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
          [
            matchId,
            userId,
            job.id,
            resumeData.id,
            scored.overallScore,
            scored.skillsScore,
            scored.experienceScore,
            scored.roleScore,
            scored.educationScore,
            scored.locationScore,
            scored.salaryScore,
            JSON.stringify(scored.matchingSkills),
            JSON.stringify(scored.missingSkills),
            JSON.stringify(scored.unverifiedSkills),
            scored.experienceCompatibility,
            scored.educationCompatibility,
            scored.locationCompatibility,
            scored.aiRecommendation,
            now,
          ],
        );
        job.match = {
          id: matchId,
          userId,
          jobId: job.id,
          resumeId: resumeData.id,
          ...scored,
          calculatedAt: now,
        };
      }),
    );
    void scoreResults;

    // Generate live portal search quick-links tailored to this resume
    const primaryRole = effectiveRoles[0] || 'Software Engineer';
    const topQuery = `${primaryRole} ${resumeData.parsedData.technicalSkills.slice(0, 2).join(' ')}`.trim();
    const loc = effectiveLocation || 'India';
    const roleSlug = primaryRole.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'software';
    const locSlug = loc.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'india';

    const portalQuickLinks = [
      {
        portal: 'LinkedIn',
        label: `Search "${primaryRole}" on LinkedIn`,
        url: `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(topQuery)}&location=${encodeURIComponent(loc === 'India' ? 'India' : `${loc}, India`)}`,
      },
      {
        portal: 'Naukri.com',
        label: `Search "${primaryRole}" on Naukri`,
        url: `https://www.naukri.com/${roleSlug}-jobs-in-${locSlug}`,
      },
      {
        portal: 'Indeed India',
        label: `Search "${primaryRole}" on Indeed India`,
        url: `https://in.indeed.com/jobs?q=${encodeURIComponent(topQuery)}&l=${encodeURIComponent(loc)}`,
      },
      {
        portal: 'Internshala',
        label: `Jobs & Internships on Internshala`,
        url: `https://internshala.com/jobs/keywords-${encodeURIComponent(roleSlug)}/`,
      },
      {
        portal: 'Foundit',
        label: `Search "${primaryRole}" on Foundit`,
        url: `https://www.foundit.in/srp/results?query=${encodeURIComponent(topQuery)}&locations=${encodeURIComponent(loc)}`,
      },
      {
        portal: 'Wellfound',
        label: `Startup Jobs on Wellfound`,
        url: `https://wellfound.com/jobs?query=${encodeURIComponent(primaryRole)}`,
      },
      {
        portal: 'National Career Service',
        label: `Govt & NCS Portal India`,
        url: `https://www.ncs.gov.in/`,
      },
    ];

    res.json({
      searchedRoles: effectiveRoles,
      searchedLocation: effectiveLocation,
      portalsQueried: portals,
      discoveredJobs: savedJobs,
      portalQuickLinks,
      groundingSources: aiDiscovery.groundingSources,
      note:
        aiDiscovery.jobs.length === 0 && aiDiscovery.groundingNote
          ? 'Live openings fetched directly from LinkedIn, Internshala & Remote portals; use the pre-filled links below to browse Naukri, Indeed India, Foundit & NCS directly.'
          : undefined,
    });
  } catch (error) {
    console.error('[Jobs] discover-from-resume error:', error);
    res.status(400).json({
      error: error instanceof Error ? error.message : 'AI portal job discovery failed',
    });
  }
});

router.get('/:id', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const row = await db.queryOne<Record<string, unknown>>('SELECT * FROM jobs WHERE id = $1', [
      req.params.id,
    ]);
    if (!row) {
      res.status(404).json({ error: 'Job listing not found' });
      return;
    }
    const job: JobWithMatch = mapJobRow(row);
    if (req.authUser) {
      const m = await db.queryOne<Record<string, unknown>>(
        'SELECT * FROM job_matches WHERE user_id = $1 AND job_id = $2 ORDER BY calculated_at DESC LIMIT 1',
        [req.authUser.id, job.id],
      );
      if (m) {
        job.match = {
          id: String(m.id),
          userId: String(m.user_id),
          jobId: String(m.job_id),
          resumeId: String(m.resume_id),
          overallScore: Number(m.overall_score),
          skillsScore: Number(m.skills_score),
          experienceScore: Number(m.experience_score),
          roleScore: Number(m.role_score),
          educationScore: Number(m.education_score),
          locationScore: Number(m.location_score),
          salaryScore: Number(m.salary_score),
          matchingSkills: parseJsonSafe<string[]>(m.matching_skills, []),
          missingSkills: parseJsonSafe<string[]>(m.missing_skills, []),
          unverifiedSkills: parseJsonSafe<string[]>(m.unverified_skills, []),
          experienceCompatibility: String(m.experience_compatibility),
          educationCompatibility: String(m.education_compatibility),
          locationCompatibility: String(m.location_compatibility),
          aiRecommendation: String(m.ai_recommendation),
          calculatedAt: String(m.calculated_at),
        };
      }
    }
    res.json({ job });
  } catch (error) {
    console.error('[Jobs] detail error:', error);
    res.status(500).json({ error: 'Failed to fetch job details' });
  }
});

router.post('/:id/save', requireAuth, async (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const userId = req.authUser!.id;
    const jobId = req.params.id;
    const existing = await db.queryOne<{ id: string }>(
      'SELECT id FROM applications WHERE user_id = $1 AND job_id = $2',
      [userId, jobId],
    );
    if (existing) {
      await db.execute('DELETE FROM applications WHERE id = $1', [existing.id]);
      res.json({ saved: false });
      return;
    }
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO applications (id, user_id, job_id, status, notes, created_at, updated_at)
       VALUES ($1, $2, $3, 'SAVED', '', $4, $5)`,
      [crypto.randomUUID(), userId, jobId, now, now],
    );
    res.json({ saved: true });
  } catch (error) {
    console.error('[Jobs] save toggle error:', error);
    res.status(500).json({ error: 'Failed to update saved job' });
  }
});

async function getPrimaryResumeAndProfile(userId: string): Promise<{
  resume: ResumeRecord;
  profile: CandidateProfile | null;
}> {
  const db = getDb();
  const resumeRow = await db.queryOne<Record<string, unknown>>(
    'SELECT * FROM resumes WHERE user_id = $1 ORDER BY is_primary DESC, created_at DESC LIMIT 1',
    [userId],
  );
  if (!resumeRow) {
    throw new Error('Please upload a resume first to run AI job compatibility scoring.');
  }

  const resume: ResumeRecord = {
    id: String(resumeRow.id),
    userId: String(resumeRow.user_id),
    title: String(resumeRow.title),
    originalFileName: String(resumeRow.original_file_name),
    fileMimeType: String(resumeRow.file_mime_type),
    fileSizeBytes: Number(resumeRow.file_size_bytes),
    rawText: String(resumeRow.raw_text),
    parsedData: parseJsonSafe<ParsedResumeData>(resumeRow.parsed_data, {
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
    aiAnalysis: resumeRow.ai_analysis
      ? parseJsonSafe<ResumeAnalysisResult | null>(resumeRow.ai_analysis, null)
      : null,
    isPrimary: toBool(resumeRow.is_primary),
    completionPercent: Number(resumeRow.completion_percent ?? 0),
    createdAt: String(resumeRow.created_at),
    updatedAt: String(resumeRow.updated_at),
  };

  const pRow = await db.queryOne<Record<string, unknown>>(
    'SELECT * FROM candidate_profiles WHERE user_id = $1',
    [userId],
  );
  const skillRows = await db.queryAll<{ name: string }>(
    'SELECT s.name FROM candidate_skills cs JOIN skills s ON s.id = cs.skill_id WHERE cs.user_id = $1',
    [userId],
  );

  const profile: CandidateProfile | null = pRow
    ? {
        id: String(pRow.id),
        userId: String(pRow.user_id),
        headline: String(pRow.headline ?? ''),
        phone: String(pRow.phone ?? ''),
        city: String(pRow.city ?? ''),
        state: String(pRow.state ?? ''),
        currentRole: String(pRow.current_role ?? ''),
        totalExperienceYears: Number(pRow.total_experience_years ?? 0),
        highestEducation: String(pRow.highest_education ?? ''),
        preferredRoles: parseJsonSafe<string[]>(pRow.preferred_roles, []),
        preferredLocations: parseJsonSafe<string[]>(pRow.preferred_locations, []),
        preferredWorkModes: parseJsonSafe<string[]>(pRow.preferred_work_modes, []),
        expectedSalaryInrMin: pRow.expected_salary_inr_min ? Number(pRow.expected_salary_inr_min) : null,
        expectedSalaryInrMax: pRow.expected_salary_inr_max ? Number(pRow.expected_salary_inr_max) : null,
        careerGoal: String(pRow.career_goal ?? 'FRESHER') as CandidateProfile['careerGoal'],
        linkedinUrl: String(pRow.linkedin_url ?? ''),
        githubUrl: String(pRow.github_url ?? ''),
        portfolioUrl: String(pRow.portfolio_url ?? ''),
        skills: skillRows.map((s) => s.name),
        completionPercent: Number(pRow.completion_percent ?? 0),
        updatedAt: String(pRow.updated_at),
      }
    : null;

  return { resume, profile };
}

router.post('/:id/match', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const db = getDb();
    const jobRow = await db.queryOne<Record<string, unknown>>('SELECT * FROM jobs WHERE id = $1', [
      req.params.id,
    ]);
    if (!jobRow) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }

    const job = mapJobRow(jobRow);
    const { resume, profile } = await getPrimaryResumeAndProfile(userId);
    const scored = await analyzeJobMatchWithAI({ resume, profile, job, userId });
    const now = new Date().toISOString();

    await db.execute(
      'DELETE FROM job_matches WHERE user_id = $1 AND job_id = $2 AND resume_id = $3',
      [userId, job.id, resume.id],
    );

    const matchId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO job_matches (
        id, user_id, job_id, resume_id, overall_score, skills_score, experience_score,
        role_score, education_score, location_score, salary_score, matching_skills,
        missing_skills, unverified_skills, experience_compatibility, education_compatibility,
        location_compatibility, ai_recommendation, calculated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
      [
        matchId,
        userId,
        job.id,
        resume.id,
        scored.overallScore,
        scored.skillsScore,
        scored.experienceScore,
        scored.roleScore,
        scored.educationScore,
        scored.locationScore,
        scored.salaryScore,
        JSON.stringify(scored.matchingSkills),
        JSON.stringify(scored.missingSkills),
        JSON.stringify(scored.unverifiedSkills),
        scored.experienceCompatibility,
        scored.educationCompatibility,
        scored.locationCompatibility,
        scored.aiRecommendation,
        now,
      ],
    );

    if (scored.overallScore >= 75) {
      await db.execute(
        `INSERT INTO notifications (id, user_id, type, title, message, link_view, is_read, created_at)
         VALUES ($1, $2, 'HIGH_MATCH', $3, $4, 'matches', $5, $6)`,
        [
          crypto.randomUUID(),
          userId,
          `High Match (${scored.overallScore}%): ${job.title}`,
          `${job.company} (${job.locationDisplay}) scored ${scored.overallScore}% compatibility with your resume.`,
          false,
          now,
        ],
      );
    }

    res.json({
      match: {
        id: matchId,
        userId,
        jobId: job.id,
        resumeId: resume.id,
        ...scored,
        calculatedAt: now,
      },
    });
  } catch (error) {
    if (error instanceof AiConfigError) {
      console.warn('[Jobs] match skipped:', error.message);
      res.status(503).json({ error: error.message });
      return;
    }
    console.error('[Jobs] match error:', error);
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to score job match' });
  }
});

router.post('/matches/refresh-batch', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const db = getDb();
    const { resume, profile } = await getPrimaryResumeAndProfile(userId);
    const activeJobs = await db.queryAll<Record<string, unknown>>(
      'SELECT * FROM jobs WHERE is_active = $1 ORDER BY posted_at DESC LIMIT 8',
      [true],
    );
    if (activeJobs.length === 0) {
      res.status(400).json({ error: 'No active jobs collected yet. Run job collection first.' });
      return;
    }

    const computed: JobMatchRecord[] = [];
    for (const jRow of activeJobs) {
      const job = mapJobRow(jRow);
      const scored = await analyzeJobMatchWithAI({ resume, profile, job, userId });
      const now = new Date().toISOString();
      await db.execute(
        'DELETE FROM job_matches WHERE user_id = $1 AND job_id = $2 AND resume_id = $3',
        [userId, job.id, resume.id],
      );
      const matchId = crypto.randomUUID();
      await db.execute(
        `INSERT INTO job_matches (
          id, user_id, job_id, resume_id, overall_score, skills_score, experience_score,
          role_score, education_score, location_score, salary_score, matching_skills,
          missing_skills, unverified_skills, experience_compatibility, education_compatibility,
          location_compatibility, ai_recommendation, calculated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
        [
          matchId,
          userId,
          job.id,
          resume.id,
          scored.overallScore,
          scored.skillsScore,
          scored.experienceScore,
          scored.roleScore,
          scored.educationScore,
          scored.locationScore,
          scored.salaryScore,
          JSON.stringify(scored.matchingSkills),
          JSON.stringify(scored.missingSkills),
          JSON.stringify(scored.unverifiedSkills),
          scored.experienceCompatibility,
          scored.educationCompatibility,
          scored.locationCompatibility,
          scored.aiRecommendation,
          now,
        ],
      );
      computed.push({ id: matchId, userId, jobId: job.id, resumeId: resume.id, ...scored, calculatedAt: now });
    }

    const best = computed.sort((a, b) => b.overallScore - a.overallScore)[0];
    if (best && best.overallScore >= 70) {
      await db.execute(
        `INSERT INTO notifications (id, user_id, type, title, message, link_view, is_read, created_at)
         VALUES ($1, $2, 'NEW_MATCH', $3, $4, 'matches', $5, $6)`,
        [
          crypto.randomUUID(),
          userId,
          `AI Match Refresh Complete`,
          `Scored ${computed.length} jobs against your primary resume. Top match reached ${best.overallScore}%.`,
          false,
          new Date().toISOString(),
        ],
      );
    }

    res.json({ count: computed.length, matches: computed });
  } catch (error) {
    if (error instanceof AiConfigError) {
      console.warn('[Jobs] batch match skipped:', error.message);
      res.status(503).json({ error: error.message });
      return;
    }
    console.error('[Jobs] batch match error:', error);
    res.status(400).json({ error: error instanceof Error ? error.message : 'Batch matching failed' });
  }
});

export default router;
