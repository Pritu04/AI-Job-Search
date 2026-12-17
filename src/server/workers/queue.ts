import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import {
  runAllEnabledJobCollectors,
  runJobCollectionForSource,
} from '../services/jobCollectorService.ts';

let jobQueue: Queue | null = null;

export function getJobCollectionQueue(): Queue | null {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) return null;
  if (jobQueue) return jobQueue;

  const connection = new IORedis(redisUrl, {
    maxRetriesPerRequest: null,
  });
  jobQueue = new Queue('career-match-jobs', { connection });
  return jobQueue;
}

export async function enqueueJobCollection(sourceId?: string): Promise<boolean> {
  const q = getJobCollectionQueue();
  if (!q) {
    if (sourceId) {
      await runJobCollectionForSource(sourceId);
    } else {
      await runAllEnabledJobCollectors();
    }
    return true;
  }
  await q.add(
    'collect-india-jobs',
    { sourceId: sourceId ?? null, triggeredAt: new Date().toISOString() },
    { removeOnComplete: 50, removeOnFail: 50 },
  );
  return true;
}
