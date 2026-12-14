import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Pool } from 'pg';

const require = createRequire(import.meta.url);

type SqlParam = string | number | boolean | null;

export interface DatabaseAdapter {
  dialect: 'postgresql' | 'sqlite';
  queryAll<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T | null>;
  execute(sql: string, params?: SqlParam[]): Promise<void>;
  initSchema(): Promise<void>;
  healthCheck(): Promise<boolean>;
}

const PG_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'CANDIDATE',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  ai_consent_given BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);

CREATE TABLE IF NOT EXISTS candidate_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  headline TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',
  current_role TEXT NOT NULL DEFAULT '',
  total_experience_years DOUBLE PRECISION NOT NULL DEFAULT 0,
  highest_education TEXT NOT NULL DEFAULT '',
  preferred_roles TEXT NOT NULL DEFAULT '[]',
  preferred_locations TEXT NOT NULL DEFAULT '[]',
  preferred_work_modes TEXT NOT NULL DEFAULT '[]',
  expected_salary_inr_min INTEGER,
  expected_salary_inr_max INTEGER,
  career_goal TEXT NOT NULL DEFAULT 'FRESHER',
  linkedin_url TEXT NOT NULL DEFAULT '',
  github_url TEXT NOT NULL DEFAULT '',
  portfolio_url TEXT NOT NULL DEFAULT '',
  completion_percent INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS resumes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  original_file_name TEXT NOT NULL,
  stored_file_path TEXT NOT NULL,
  file_mime_type TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL,
  raw_text TEXT NOT NULL,
  parsed_data TEXT NOT NULL,
  ai_analysis TEXT,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  completion_percent INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_resumes_user ON resumes(user_id);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  normalized_name TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL DEFAULT 'TECHNICAL',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS candidate_skills (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  proficiency_level TEXT NOT NULL DEFAULT 'INTERMEDIATE',
  verified_from TEXT NOT NULL DEFAULT 'RESUME',
  created_at TEXT NOT NULL,
  UNIQUE(user_id, skill_id)
);

CREATE TABLE IF NOT EXISTS job_sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  connector_type TEXT NOT NULL,
  base_url TEXT NOT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  schedule_cron TEXT NOT NULL DEFAULT '0 */6 * * *',
  requires_api_key BOOLEAN NOT NULL DEFAULT FALSE,
  last_run_at TEXT,
  last_status TEXT,
  total_jobs_collected INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES job_sources(id) ON DELETE CASCADE,
  source_name TEXT NOT NULL,
  external_job_id TEXT NOT NULL,
  dedup_hash TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  description TEXT NOT NULL,
  required_skills TEXT NOT NULL DEFAULT '[]',
  preferred_skills TEXT NOT NULL DEFAULT '[]',
  experience_min_years DOUBLE PRECISION NOT NULL DEFAULT 0,
  experience_max_years DOUBLE PRECISION,
  experience_level TEXT NOT NULL DEFAULT 'EXPERIENCED',
  education_requirement TEXT NOT NULL DEFAULT '',
  salary_min_inr INTEGER,
  salary_max_inr INTEGER,
  salary_display TEXT NOT NULL DEFAULT 'Not disclosed',
  city TEXT NOT NULL DEFAULT 'Remote',
  state TEXT NOT NULL DEFAULT 'India',
  country TEXT NOT NULL DEFAULT 'India',
  location_display TEXT NOT NULL,
  employment_type TEXT NOT NULL DEFAULT 'FULL_TIME',
  work_mode TEXT NOT NULL DEFAULT 'ONSITE',
  sector TEXT NOT NULL DEFAULT 'PRIVATE',
  category TEXT NOT NULL DEFAULT 'IT',
  posted_at TEXT NOT NULL,
  application_deadline TEXT,
  original_url TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_verified_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(source_id, external_job_id)
);
CREATE INDEX IF NOT EXISTS idx_jobs_active_posted ON jobs(is_active, posted_at);

CREATE TABLE IF NOT EXISTS job_skills (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  is_required BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE(job_id, skill_id)
);

CREATE TABLE IF NOT EXISTS resume_versions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resume_id TEXT NOT NULL REFERENCES resumes(id) ON DELETE CASCADE,
  job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  job_title TEXT NOT NULL,
  company_name TEXT NOT NULL,
  version_name TEXT NOT NULL,
  customized_data TEXT NOT NULL,
  diff_summary TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_matches (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  resume_id TEXT NOT NULL REFERENCES resumes(id) ON DELETE CASCADE,
  overall_score INTEGER NOT NULL,
  skills_score INTEGER NOT NULL,
  experience_score INTEGER NOT NULL,
  role_score INTEGER NOT NULL,
  education_score INTEGER NOT NULL,
  location_score INTEGER NOT NULL,
  salary_score INTEGER NOT NULL,
  matching_skills TEXT NOT NULL DEFAULT '[]',
  missing_skills TEXT NOT NULL DEFAULT '[]',
  unverified_skills TEXT NOT NULL DEFAULT '[]',
  experience_compatibility TEXT NOT NULL,
  education_compatibility TEXT NOT NULL,
  location_compatibility TEXT NOT NULL,
  ai_recommendation TEXT NOT NULL,
  calculated_at TEXT NOT NULL,
  UNIQUE(user_id, job_id, resume_id)
);
CREATE INDEX IF NOT EXISTS idx_job_matches_user ON job_matches(user_id, overall_score);

CREATE TABLE IF NOT EXISTS cover_letters (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  resume_id TEXT NOT NULL REFERENCES resumes(id) ON DELETE CASCADE,
  resume_version_id TEXT REFERENCES resume_versions(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  job_title TEXT NOT NULL,
  tone TEXT NOT NULL DEFAULT 'PROFESSIONAL',
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'SAVED',
  notes TEXT NOT NULL DEFAULT '',
  applied_at TEXT,
  interview_at TEXT,
  resume_version_id TEXT REFERENCES resume_versions(id) ON DELETE SET NULL,
  cover_letter_id TEXT REFERENCES cover_letters(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, job_id)
);

CREATE TABLE IF NOT EXISTS search_preferences (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  target_roles TEXT NOT NULL DEFAULT '[]',
  preferred_states TEXT NOT NULL DEFAULT '[]',
  preferred_cities TEXT NOT NULL DEFAULT '[]',
  work_modes TEXT NOT NULL DEFAULT '[]',
  sectors TEXT NOT NULL DEFAULT '[]',
  categories TEXT NOT NULL DEFAULT '[]',
  experience_levels TEXT NOT NULL DEFAULT '[]',
  notify_frequency TEXT NOT NULL DEFAULT 'DAILY',
  email_notifications BOOLEAN NOT NULL DEFAULT TRUE,
  min_match_alert_score INTEGER NOT NULL DEFAULT 70,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_search_runs (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES job_sources(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  jobs_fetched INTEGER NOT NULL DEFAULT 0,
  jobs_inserted INTEGER NOT NULL DEFAULT 0,
  jobs_duplicates INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  link_view TEXT,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details TEXT NOT NULL DEFAULT '{}',
  ip_address TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS interview_preps (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  questions TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_usage_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  operation TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

function translateSqlForSqlite(sql: string, params: SqlParam[]): { sql: string; params: SqlParam[] } {
  const orderedParams: SqlParam[] = [];
  const translated = sql.replace(/\$(\d+)/g, (_, idxStr) => {
    const idx = Number(idxStr) - 1;
    const val = params[idx];
    if (typeof val === 'boolean') {
      orderedParams.push(val ? 1 : 0);
    } else {
      orderedParams.push(val ?? null);
    }
    return '?';
  });
  return { sql: translated, params: orderedParams };
}

class PostgresAdapter implements DatabaseAdapter {
  dialect = 'postgresql' as const;
  private pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({
      connectionString: databaseUrl,
      max: 15,
      connectionTimeoutMillis: 15000,
    });
    this.pool.on('error', (err) => {
      console.error('[PostgreSQL Pool Error]', err.message);
    });
  }

  async queryAll<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    const res = await this.pool.query(sql, params);
    return res.rows as T[];
  }

  async queryOne<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T | null> {
    const res = await this.pool.query(sql, params);
    return (res.rows[0] as T | undefined) ?? null;
  }

  async execute(sql: string, params: SqlParam[] = []): Promise<void> {
    await this.pool.query(sql, params);
  }

  async initSchema(): Promise<void> {
    const statements = PG_SCHEMA_SQL.split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const stmt of statements) {
      await this.pool.query(stmt);
    }
  }

  async healthCheck(): Promise<boolean> {
    await this.pool.query('SELECT 1');
    return true;
  }
}

class SqliteAdapter implements DatabaseAdapter {
  dialect = 'sqlite' as const;
  private db: {
    exec: (sql: string) => void;
    prepare: (sql: string) => {
      all: (...args: SqlParam[]) => unknown[];
      get: (...args: SqlParam[]) => unknown;
      run: (...args: SqlParam[]) => void;
    };
  };

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const sqlite = require('node:sqlite');
    this.db = new sqlite.DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  }

  async queryAll<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    const { sql: q, params: p } = translateSqlForSqlite(sql, params);
    return this.db.prepare(q).all(...p) as T[];
  }

  async queryOne<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T | null> {
    const { sql: q, params: p } = translateSqlForSqlite(sql, params);
    const row = this.db.prepare(q).get(...p) as T | undefined;
    return row ?? null;
  }

  async execute(sql: string, params: SqlParam[] = []): Promise<void> {
    const { sql: q, params: p } = translateSqlForSqlite(sql, params);
    this.db.prepare(q).run(...p);
  }

  async initSchema(): Promise<void> {
    const sqliteSql = PG_SCHEMA_SQL.replace(/BOOLEAN/g, 'INTEGER')
      .replace(/DEFAULT TRUE/g, 'DEFAULT 1')
      .replace(/DEFAULT FALSE/g, 'DEFAULT 0')
      .replace(/DOUBLE PRECISION/g, 'REAL');
    this.db.exec(sqliteSql);
  }

  async healthCheck(): Promise<boolean> {
    this.db.prepare('SELECT 1').get();
    return true;
  }
}

let dbInstance: DatabaseAdapter | null = null;

export function getDb(): DatabaseAdapter {
  if (dbInstance) return dbInstance;
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (dbUrl && (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://')) && !dbUrl.includes('CHANGE_ME_STRONG_PASSWORD')) {
    dbInstance = new PostgresAdapter(dbUrl);
    console.log('[DB] Connected using PostgreSQL adapter');
  } else {
    const sqlitePath = path.resolve(process.cwd(), 'storage', 'career_match.sqlite');
    dbInstance = new SqliteAdapter(sqlitePath);
    console.log(`[DB] Connected using embedded SQLite adapter at ${sqlitePath}`);
  }
  return dbInstance;
}

export function toBool(val: unknown): boolean {
  return val === true || val === 1 || val === '1' || val === 'true';
}

export function parseJsonSafe<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val !== 'string') return val as T;
  try {
    return JSON.parse(val) as T;
  } catch {
    return fallback;
  }
}
