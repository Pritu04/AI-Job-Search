import crypto from 'node:crypto';
import { getDb, parseJsonSafe, toBool } from './database.ts';
import type { ParsedResumeData, ResumeAnalysisResult } from '../../shared/types.ts';

const DEFAULT_JOB_SOURCES = [
  {
    name: 'Naukri.com',
    connectorType: 'NAUKRI_IN',
    baseUrl: 'https://www.naukri.com/sitemap.xml',
    isEnabled: true,
    scheduleCron: '0 */4 * * *',
    requiresApiKey: false,
  },
  {
    name: 'LinkedIn',
    connectorType: 'LINKEDIN_IN',
    baseUrl: 'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search',
    isEnabled: true,
    scheduleCron: '0 */4 * * *',
    requiresApiKey: false,
  },
  {
    name: 'Jobicy India Remote Feed',
    connectorType: 'JOBICY_INDIA',
    baseUrl: 'https://jobicy.com/api/v2/remote-jobs?count=25&geo=india',
    isEnabled: true,
    scheduleCron: '0 */4 * * *',
    requiresApiKey: false,
  },
  {
    name: 'Remotive Remote Tech Feed',
    connectorType: 'REMOTIVE',
    baseUrl: 'https://remotive.com/api/remote-jobs?limit=35',
    isEnabled: true,
    scheduleCron: '0 */6 * * *',
    requiresApiKey: false,
  },
  {
    name: 'Himalayas Global & India Remote API',
    connectorType: 'HIMALAYAS',
    baseUrl: 'https://himalayas.app/jobs/api?limit=30',
    isEnabled: true,
    scheduleCron: '0 */6 * * *',
    requiresApiKey: false,
  },
  {
    name: 'Adzuna India Jobs API',
    connectorType: 'ADZUNA_IN',
    baseUrl: 'https://api.adzuna.com/v1/api/jobs/in/search/1',
    isEnabled: true,
    scheduleCron: '0 */4 * * *',
    requiresApiKey: true,
  },
  {
    name: 'Jooble India Jobs API',
    connectorType: 'JOOBLE_IN',
    baseUrl: 'https://jooble.org/api/',
    isEnabled: true,
    scheduleCron: '0 */6 * * *',
    requiresApiKey: true,
  },
];

export async function ensureSeedData(): Promise<void> {
  const db = getDb();
  const now = new Date().toISOString();

  for (const src of DEFAULT_JOB_SOURCES) {
    const existing = await db.queryOne<{ id: string }>(
      'SELECT id FROM job_sources WHERE connector_type = $1',
      [src.connectorType],
    );
    if (!existing) {
      await db.execute(
        `INSERT INTO job_sources (id, name, connector_type, base_url, is_enabled, schedule_cron, requires_api_key, total_jobs_collected, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9)`,
        [
          crypto.randomUUID(),
          src.name,
          src.connectorType,
          src.baseUrl,
          src.isEnabled,
          src.scheduleCron,
          src.requiresApiKey,
          now,
          now,
        ],
      );
    }
  }

  // Normalize any legacy "(AI Search)" source labels to their real portal names
  await db.execute(
    `UPDATE jobs SET source_name = REPLACE(source_name, ' (AI Search)', '') WHERE source_name LIKE '% (AI Search)'`,
  );
  // Deactivate legacy Internshala listings unless explicitly kept
  await db.execute(
    `UPDATE jobs SET is_active = $1 WHERE LOWER(source_name) LIKE '%internshala%'`,
    [false],
  );
  // Disable legacy AI_PORTAL_SEARCH source connector in favor of direct NAUKRI_IN and LINKEDIN_IN
  await db.execute(
    `UPDATE job_sources SET is_enabled = $1 WHERE connector_type = 'AI_PORTAL_SEARCH'`,
    [false],
  );

  const defaultSettings: Array<[string, string]> = [
    ['collection_interval_minutes', '360'],
    ['match_weight_skills', '40'],
    ['match_weight_experience', '20'],
    ['match_weight_role', '15'],
    ['match_weight_education', '10'],
    ['match_weight_location', '10'],
    ['match_weight_salary', '5'],
    ['data_retention_days', '365'],
  ];

  for (const [key, value] of defaultSettings) {
    const existing = await db.queryOne<{ key: string }>(
      'SELECT key FROM system_settings WHERE key = $1',
      [key],
    );
    if (!existing) {
      await db.execute(
        'INSERT INTO system_settings (key, value, updated_at) VALUES ($1, $2, $3)',
        [key, value, now],
      );
    }
  }

  // Reconcile stale RESUME-derived candidate_skills and polluted/orphaned job_matches
  await db.execute('DELETE FROM job_matches WHERE resume_id NOT IN (SELECT id FROM resumes)');
  const usersWithSkillsOrResumes = await db.queryAll<{ user_id: string }>(
    "SELECT DISTINCT user_id FROM resumes UNION SELECT DISTINCT user_id FROM candidate_skills WHERE verified_from = 'RESUME'",
  );
  for (const { user_id: uid } of usersWithSkillsOrResumes) {
    const primary = await db.queryOne<Record<string, unknown>>(
      'SELECT id, is_primary, parsed_data, ai_analysis FROM resumes WHERE user_id = $1 ORDER BY is_primary DESC, created_at DESC LIMIT 1',
      [uid],
    );
    if (!primary) {
      await db.execute("DELETE FROM candidate_skills WHERE user_id = $1 AND verified_from = 'RESUME'", [
        uid,
      ]);
      continue;
    }
    if (!toBool(primary.is_primary)) {
      await db.execute('UPDATE resumes SET is_primary = $1 WHERE id = $2', [true, String(primary.id)]);
    }
    const parsed = parseJsonSafe<ParsedResumeData>(primary.parsed_data, {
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
    const ai = primary.ai_analysis
      ? parseJsonSafe<ResumeAnalysisResult | null>(primary.ai_analysis, null)
      : null;
    const projectTechs = (parsed.projects ?? []).flatMap((p) => p.technologies ?? []);
    const primaryTechSet = new Set(
      [...(parsed.technicalSkills ?? []), ...projectTechs, ...(ai?.technicalSkills ?? [])]
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );

    const existingResumeSkills = await db.queryAll<{ cs_id: string; norm: string }>(
      `SELECT cs.id as cs_id, s.normalized_name as norm
       FROM candidate_skills cs
       JOIN skills s ON s.id = cs.skill_id
       WHERE cs.user_id = $1 AND cs.verified_from = 'RESUME'`,
      [uid],
    );
    let removedStale = false;
    for (const row of existingResumeSkills) {
      if (!primaryTechSet.has(row.norm.toLowerCase())) {
        await db.execute('DELETE FROM candidate_skills WHERE id = $1', [row.cs_id]);
        removedStale = true;
      }
    }
    // If stale skills from an earlier resume were removed, also invalidate cached job_matches for this resume so they re-score cleanly
    if (removedStale) {
      await db.execute('DELETE FROM job_matches WHERE user_id = $1 AND resume_id = $2', [
        uid,
        String(primary.id),
      ]);
    }
  }
}
