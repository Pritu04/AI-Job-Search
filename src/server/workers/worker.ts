import 'dotenv/config';
import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { getDb } from '../db/database.ts';
import { ensureSeedData } from '../db/seed.ts';
import {
  runAllEnabledJobCollectors,
  runJobCollectionForSource,
} from '../services/jobCollectorService.ts';

async function startWorker() {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) {
    console.error('[Worker] REDIS_URL is required to run the BullMQ background worker.');
    process.exit(1);
  }

  const db = getDb();
  await db.initSchema();
  await ensureSeedData();

  const connection = new IORedis(redisUrl, {
    maxRetriesPerRequest: null,
  });

  const worker = new Worker(
    'career-match-jobs',
    async (job) => {
      console.log(`[Worker] Processing job ${job.name} (${job.id})`);
      const data = job.data as { sourceId?: string | null };
      if (data?.sourceId) {
        return runJobCollectionForSource(data.sourceId);
      }
      return runAllEnabledJobCollectors();
    },
    { connection },
  );

  worker.on('completed', (job) => {
    console.log(`[Worker] Completed job ${job.id}`);
  });
  worker.on('failed', (job, err) => {
    console.error(`[Worker] Failed job ${job?.id}:`, err.message);
  });

  // Periodic India job collection every 6 hours inside worker
  const intervalMs = Number(process.env.COLLECTION_INTERVAL_MS || 6 * 60 * 60 * 1000);
  setInterval(() => {
    runAllEnabledJobCollectors().catch((err) =>
      console.error('[Worker] Scheduled collection error:', err),
    );
  }, intervalMs);

  console.log('[Worker] CareerMatch AI BullMQ worker listening on Redis queue...');
}

startWorker().catch((err) => {
  console.error('[Worker] Fatal startup error:', err);
  process.exit(1);
});
