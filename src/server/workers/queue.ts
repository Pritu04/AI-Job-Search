import {
  runAllEnabledJobCollectors,
  runJobCollectionForSource,
} from '../services/jobCollectorService.ts';

export function getJobCollectionQueue(): null {
  return null;
}

export async function enqueueJobCollection(sourceId?: string): Promise<boolean> {
  if (sourceId) {
    await runJobCollectionForSource(sourceId);
  } else {
    await runAllEnabledJobCollectors();
  }
  return true;
}
