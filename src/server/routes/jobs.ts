import crypto from 'node:crypto';
import express from 'express';
import { getDb, parseJsonSafe, toBool } from '../db/database.ts';
import { optionalAuth, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { AiConfigError, analyzeJobMatchWithAI } from '../services/aiService.ts';
import {
  classifyJobMetadata,
  extractSkillsFromText,
  fetchDirectPortalJobsForResume,
  runAllEnabledJobCollectors,
  validateExternalUrlSafe,
} from '../services/jobCollectorService.ts';
import {
  extractCandidateContext,
  scoreJobAgainstResumeDeterministic,
} from '../services/skillMatchService.ts';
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
      const normalizedQ = q.replace(/\bfull[-\s]?stack\b/gi, 'full stack').trim();
      const tokens = normalizedQ
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2)
        .slice(0, 6);
      for (const tok of tokens) {
        if (tok === 'full' || tok === 'stack') {
          conditions.push(
            `(LOWER(title) LIKE $${pIdx} OR LOWER(title) LIKE $${pIdx + 1} OR LOWER(description) LIKE $${pIdx} OR LOWER(description) LIKE $${pIdx + 1})`,
          );
          params.push(`%${tok}%`, '%fullstack%');
          pIdx += 2;
        } else {
          conditions.push(
            `(LOWER(title) LIKE $${pIdx} OR LOWER(company) LIKE $${pIdx} OR LOWER(description) LIKE $${pIdx} OR LOWER(required_skills) LIKE $${pIdx} OR LOWER(preferred_skills) LIKE $${pIdx} OR LOWER(location_display) LIKE $${pIdx})`,
          );
          params.push(`%${tok}%`);
          pIdx++;
        }
      }
    }

    const forResume =
      req.query.forResume === '1' || req.query.forResume === 'true';
    const sortBy = typeof req.query.sort === 'string' ? req.query.sort.trim() : '';

    const sql = `SELECT * FROM jobs WHERE ${conditions.join(' AND ')} ORDER BY posted_at DESC LIMIT 500`;
    const jobRows = await db.queryAll<Record<string, unknown>>(sql, params);
    let jobs: JobWithMatch[] = jobRows.map(mapJobRow).filter((job) => {
      const srcLower = job.sourceName.toLowerCase();
      // Hide Internshala unless user specifically filters for Internship or searches "internshala"
      if (
        srcLower.includes('internshala') &&
        experienceLevel !== 'INTERNSHIP' &&
        !q.includes('internshala')
      ) {
        return false;
      }
      return true;
    });

    let resumeSkillsSummary: {
      hasResume: boolean;
      technicalSkills: string[];
      suggestedRoles: string[];
    } = {
      hasResume: false,
      technicalSkills: [],
      suggestedRoles: [],
    };

    if (req.authUser) {
      const userId = req.authUser.id;
      const apps = await db.queryAll<{ job_id: string; status: ApplicationStatus }>(
        'SELECT job_id, status FROM applications WHERE user_id = $1',
        [userId],
      );
      const appMap = new Map(apps.map((a) => [a.job_id, a.status]));

      let primaryResume: ResumeRecord | null = null;
      let candidateProfile: CandidateProfile | null = null;
      try {
        const loaded = await getPrimaryResumeAndProfile(userId);
        primaryResume = loaded.resume;
        candidateProfile = loaded.profile;
        const ctx = extractCandidateContext(primaryResume, candidateProfile);
        resumeSkillsSummary = {
          hasResume: true,
          technicalSkills: ctx.technicalSkills,
          suggestedRoles: ctx.targetRoles,
        };
      } catch {
        // User has not uploaded a resume yet; still check profile skills if any
        try {
          const pRow = await db.queryOne<Record<string, unknown>>(
            'SELECT * FROM candidate_profiles WHERE user_id = $1',
            [userId],
          );
          const skillRows = await db.queryAll<{ name: string }>(
            'SELECT s.name FROM candidate_skills cs JOIN skills s ON s.id = cs.skill_id WHERE cs.user_id = $1',
            [userId],
          );
          if (skillRows.length > 0 || pRow) {
            candidateProfile = pRow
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
                  expectedSalaryInrMin: pRow.expected_salary_inr_min
                    ? Number(pRow.expected_salary_inr_min)
                    : null,
                  expectedSalaryInrMax: pRow.expected_salary_inr_max
                    ? Number(pRow.expected_salary_inr_max)
                    : null,
                  careerGoal: String(pRow.career_goal ?? 'FRESHER') as CandidateProfile['careerGoal'],
                  linkedinUrl: String(pRow.linkedin_url ?? ''),
                  githubUrl: String(pRow.github_url ?? ''),
                  portfolioUrl: String(pRow.portfolio_url ?? ''),
                  skills: skillRows.map((s) => s.name),
                  completionPercent: Number(pRow.completion_percent ?? 0),
                  updatedAt: String(pRow.updated_at),
                }
              : null;
            resumeSkillsSummary = {
              hasResume: false,
              technicalSkills: skillRows.map((s) => s.name),
              suggestedRoles: candidateProfile?.preferredRoles ?? [],
            };
          }
        } catch {
          // ignore
        }
      }

      // Strictly scope persisted job_matches to the active primary resume so switching/replacing resumes never leaks old scores
      const matchMap = new Map<string, JobMatchRecord>();
      if (primaryResume) {
        const matches = await db.queryAll<Record<string, unknown>>(
          'SELECT * FROM job_matches WHERE user_id = $1 AND resume_id = $2',
          [userId, primaryResume.id],
        );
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
      }

      const hasSkillsOrResume = Boolean(
        primaryResume || (candidateProfile && candidateProfile.skills.length > 0),
      );

      for (const job of jobs) {
        const persistedMatch = matchMap.get(job.id) ?? null;
        if (persistedMatch) {
          job.match = persistedMatch;
        } else if (hasSkillsOrResume) {
          const det = scoreJobAgainstResumeDeterministic({
            job,
            resume: primaryResume,
            profile: candidateProfile,
          });
          job.match = {
            id: `skill-${job.id}`,
            userId,
            jobId: job.id,
            resumeId: primaryResume?.id ?? 'profile',
            ...det,
            calculatedAt: job.postedAt,
          };
        } else {
          job.match = null;
        }
        const appStatus = appMap.get(job.id) ?? null;
        job.applicationStatus = appStatus;
        job.isSaved = Boolean(appStatus);
      }

      if (forResume && hasSkillsOrResume) {
        const GENERIC_FILTER_SKILLS = new Set([
          'communication',
          'teamwork',
          'leadership',
          'problem solving',
          'time management',
          'json',
          'oop',
        ]);
        jobs = jobs.filter((job) => {
          if (!job.match) return false;
          const hasSpecificSkill = job.match.matchingSkills.some(
            (s) => !GENERIC_FILTER_SKILLS.has(s.trim().toLowerCase()),
          );
          return (hasSpecificSkill && job.match.overallScore >= 52) || job.match.roleScore >= 60;
        });
      }

      const sourcePriority = (sourceName: string): number => {
        const low = sourceName.toLowerCase();
        if (low.includes('naukri')) return 3;
        if (low.includes('linkedin')) return 2;
        if (low.includes('adzuna') || low.includes('jooble') || low.includes('foundit')) return 1;
        return 0;
      };

      if (forResume || sortBy === 'match') {
        jobs.sort((a, b) => {
          const aScore = (a.match?.overallScore ?? -1) + sourcePriority(a.sourceName) * 3;
          const bScore = (b.match?.overallScore ?? -1) + sourcePriority(b.sourceName) * 3;
          if (bScore !== aScore) return bScore - aScore;
          return b.postedAt.localeCompare(a.postedAt);
        });
      } else {
        jobs.sort((a, b) => {
          const prioDiff = sourcePriority(b.sourceName) - sourcePriority(a.sourceName);
          if (prioDiff !== 0) return prioDiff;
          return b.postedAt.localeCompare(a.postedAt);
        });
      }
    }

    res.json({ jobs: jobs.slice(0, 80), resumeSkillsSummary });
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
      : ['Naukri.com', 'LinkedIn'];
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

    const candidateCtx = extractCandidateContext(resumeData, profile);
    const derivedRoles = preferredRole
      ? [preferredRole]
      : candidateCtx.targetRoles.slice(0, 3);
    const effectiveRoles = derivedRoles.length
      ? derivedRoles
      : [
          resumeData.parsedData.workExperience?.[0]?.title ||
            `${resumeData.parsedData.technicalSkills.slice(0, 2).join(' ')} Developer`.trim() ||
            'Software Engineer',
        ];
    const effectiveLocation =
      preferredLocation || profile?.city || resumeData.parsedData.location || 'India';
    const topSkills = candidateCtx.technicalSkills.slice(0, 12);

    const combinedItems = await fetchDirectPortalJobsForResume({
      roles: effectiveRoles,
      skills: topSkills,
      location: effectiveLocation,
      portals,
    });
    const seenKeys = new Set<string>();

    // Ensure dedicated Live Portal Search job_sources record exists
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
          'Naukri.com & LinkedIn Live Job Portals',
          'https://www.naukri.com',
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
        'SELECT * FROM jobs WHERE dedup_hash = $1 OR original_url = $2',
        [dedupHash, item.applyUrl],
      );

      let jobRecord: JobRecord;
      if (existingJob) {
        await db.execute(
          'UPDATE jobs SET source_name = $1, last_verified_at = $2, is_active = $3, updated_at = $4 WHERE id = $5',
          [item.portalName, now, true, now, String(existingJob.id)],
        );
        existingJob.source_name = item.portalName;
        jobRecord = mapJobRow(existingJob);
      } else {
        const jobId = crypto.randomUUID();
        const meta = classifyJobMetadata(item.title, item.description, item.location);
        const skills = Array.from(
          new Set([...item.requiredSkills, ...extractSkillsFromText(`${item.title} ${item.description}`)]),
        );
        const sourceDisplay = item.portalName;
        const postedIso = item.postedAt || now;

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
            postedIso,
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

    // Score discovered jobs accurately against resume skills & role
    const scoreResults = await Promise.allSettled(
      savedJobs.slice(0, 30).map(async (job) => {
        const scored = scoreJobAgainstResumeDeterministic({ job, resume: resumeData, profile });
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

    savedJobs.sort((a, b) => {
      const aPrio = a.sourceName.toLowerCase().includes('naukri') ? 3 : a.sourceName.toLowerCase().includes('linkedin') ? 2 : 0;
      const bPrio = b.sourceName.toLowerCase().includes('naukri') ? 3 : b.sourceName.toLowerCase().includes('linkedin') ? 2 : 0;
      return ((b.match?.overallScore ?? 0) + bPrio * 3) - ((a.match?.overallScore ?? 0) + aPrio * 3);
    });

    // Generate live portal search quick-links tailored to this resume (Naukri.com & LinkedIn first)
    const primaryRole = effectiveRoles[0] || 'Software Engineer';
    const topQuery = `${primaryRole} ${resumeData.parsedData.technicalSkills.slice(0, 2).join(' ')}`.trim();
    const loc = effectiveLocation || 'India';
    const roleSlug = primaryRole.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'software';
    const locSlug = loc.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'india';

    const portalQuickLinks = [
      {
        portal: 'Naukri.com',
        label: `Search "${primaryRole}" on Naukri.com`,
        url: `https://www.naukri.com/${roleSlug}-jobs-in-${locSlug}`,
      },
      {
        portal: 'LinkedIn',
        label: `Search "${primaryRole}" on LinkedIn`,
        url: `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(topQuery)}&location=${encodeURIComponent(loc === 'India' ? 'India' : `${loc}, India`)}`,
      },
      {
        portal: 'Indeed India',
        label: `Search "${primaryRole}" on Indeed India`,
        url: `https://in.indeed.com/jobs?q=${encodeURIComponent(topQuery)}&l=${encodeURIComponent(loc)}`,
      },
      {
        portal: 'Foundit',
        label: `Search "${primaryRole}" on Foundit`,
        url: `https://www.foundit.in/srp/results?query=${encodeURIComponent(topQuery)}&locations=${encodeURIComponent(loc)}`,
      },
    ];

    res.json({
      searchedRoles: effectiveRoles,
      searchedLocation: effectiveLocation,
      portalsQueried: portals,
      discoveredJobs: savedJobs,
      portalQuickLinks,
      groundingSources: [],
      note:
        savedJobs.length > 0
          ? `Fetched ${savedJobs.filter((j) => j.sourceName === 'Naukri.com').length} real Naukri.com and ${savedJobs.filter((j) => j.sourceName === 'LinkedIn').length} real LinkedIn openings matching your resume.`
          : 'Use the live Naukri.com and LinkedIn search links below to view matching openings.',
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
      const primaryRow = await db.queryOne<{ id: string }>(
        'SELECT id FROM resumes WHERE user_id = $1 ORDER BY is_primary DESC, created_at DESC LIMIT 1',
        [req.authUser.id],
      );
      if (primaryRow) {
        const m = await db.queryOne<Record<string, unknown>>(
          'SELECT * FROM job_matches WHERE user_id = $1 AND job_id = $2 AND resume_id = $3 LIMIT 1',
          [req.authUser.id, job.id, primaryRow.id],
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
    let scored;
    try {
      scored = await analyzeJobMatchWithAI({ resume, profile, job, userId });
    } catch {
      scored = scoreJobAgainstResumeDeterministic({ job, resume, profile });
    }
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
      'SELECT * FROM jobs WHERE is_active = $1 ORDER BY posted_at DESC LIMIT 120',
      [true],
    );
    if (activeJobs.length === 0) {
      res.status(400).json({ error: 'No active jobs collected yet. Run job collection first.' });
      return;
    }

    // Prioritize jobs that align with the candidate's technical skills & target roles
    const mappedJobs = activeJobs.map(mapJobRow);
    const preRanked = mappedJobs
      .map((job) => ({
        job,
        det: scoreJobAgainstResumeDeterministic({ job, resume, profile }),
      }))
      .sort((a, b) => b.det.overallScore - a.det.overallScore)
      .slice(0, 15);

    const computed: JobMatchRecord[] = [];
    for (let idx = 0; idx < preRanked.length; idx++) {
      const { job, det } = preRanked[idx];
      let scored = det;
      if (idx < 8) {
        try {
          scored = await analyzeJobMatchWithAI({ resume, profile, job, userId });
        } catch {
          scored = det;
        }
      }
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
          `Scored ${computed.length} skill-matched jobs against your primary resume. Top match reached ${best.overallScore}%.`,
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
