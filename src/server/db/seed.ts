import crypto from 'node:crypto';
import { getDb } from './database.ts';

const DEFAULT_JOB_SOURCES = [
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
}
