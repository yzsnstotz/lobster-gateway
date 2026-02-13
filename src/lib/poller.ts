import {
  countRunningJobs,
  getJobsDueForPoll,
  getNextQueuedJob,
  claimForSubmit,
  setProviderTaskId,
  requeueJob,
  updateJobResult,
  updateJobError,
  appendLog,
  setNextPollAt,
} from './jobs.js';
import { submitTask, getResult } from './jimeng.js';
import { downloadVideoToLocal } from './download.js';

const MAX_RUNNING_JOBS = 2;
const POLL_INTERVAL_MS = 10000; // 10s
const SUBMIT_FAIL_BACKOFF_MS = 10000; // 10s before retry after submit failure
const BASE_BACKOFF_MS = 10000; // 10s base for 50430

/**
 * Process queued jobs: atomically claim one, then submit once. Same job is never submitted twice.
 */
export async function processJobQueue(): Promise<void> {
  if (countRunningJobs() >= MAX_RUNNING_JOBS) {
    return;
  }

  const queuedJob = getNextQueuedJob();
  if (!queuedJob) {
    return;
  }

  const claimed = claimForSubmit(queuedJob.job_id);
  if (!claimed) {
    return; // Another worker or race; job stays queued or already running
  }

  try {
    const imageUrls = JSON.parse(queuedJob.image_urls_json || '[]');
    appendLog(queuedJob.job_id, 'Submitting task to Jimeng...');

    const result = await submitTask({
      reqKey: queuedJob.req_key,
      frames: queuedJob.frames,
      seed: queuedJob.seed,
      prompt: queuedJob.prompt,
      imageUrls,
    });

    const taskId = result.task_id;
    if (!taskId) {
      requeueJob(queuedJob.job_id, Date.now() + SUBMIT_FAIL_BACKOFF_MS);
      appendLog(queuedJob.job_id, 'Submit response missing task_id');
      return;
    }

    setProviderTaskId(queuedJob.job_id, taskId);
    setNextPollAt(queuedJob.job_id, Date.now() + POLL_INTERVAL_MS, 0);
    appendLog(queuedJob.job_id, `Task submitted: ${taskId}`);
  } catch (error: any) {
    const errorMessage = error.message || 'Unknown error';
    requeueJob(queuedJob.job_id, Date.now() + SUBMIT_FAIL_BACKOFF_MS);
    appendLog(queuedJob.job_id, `Submit failed (will retry): ${errorMessage}`);
  }
}

/**
 * Poll running jobs for results
 */
export async function pollRunningJobs(): Promise<void> {
  const jobsToPoll = getJobsDueForPoll(MAX_RUNNING_JOBS);
  
  for (const job of jobsToPoll) {
    if (!job.provider_task_id) {
      continue;
    }
    
    try {
      appendLog(job.job_id, `Polling result for task: ${job.provider_task_id}`);
      
      const result = await getResult(job.provider_task_id, job.req_key);
      
      if (result.status === 'done' && result.video_url) {
        const localPath = await downloadVideoToLocal(job.job_id, result.video_url);
        updateJobResult(job.job_id, result.video_url, localPath ?? undefined);
        appendLog(job.job_id, localPath ? `Task completed, video saved locally` : `Task completed: ${result.video_url}`);
      } else if (result.status === 'failed' || result.error) {
        const errorCode = result.error?.code || 'TASK_FAILED';
        const errorMessage = result.error?.message || 'Task failed';
        
        updateJobError(job.job_id, errorCode, errorMessage);
        appendLog(job.job_id, `Task failed: ${errorCode} - ${errorMessage}`);
      } else {
        // Still running, schedule next poll
        const nextPollAt = Date.now() + POLL_INTERVAL_MS;
        setNextPollAt(job.job_id, nextPollAt, job.poll_attempts + 1);
      }
    } catch (error: any) {
      const errorMessage = error.message || 'Unknown error';
      
      // Handle 50430 (concurrency limit) with exponential backoff
      if (errorMessage.includes('50430')) {
        const attempts = job.poll_attempts + 1;
        const backoffMs = BASE_BACKOFF_MS * Math.pow(2, attempts - 1); // 10s, 20s, 40s...
        const nextPollAt = Date.now() + backoffMs;
        
        setNextPollAt(job.job_id, nextPollAt, attempts);
        appendLog(job.job_id, `50430 backoff: retry in ${backoffMs}ms (attempt ${attempts})`);
      } else {
        // Other errors: log and continue polling
        appendLog(job.job_id, `Poll error: ${errorMessage}`);
        const nextPollAt = Date.now() + POLL_INTERVAL_MS;
        setNextPollAt(job.job_id, nextPollAt, job.poll_attempts + 1);
      }
    }
  }
}

/**
 * Start polling loop
 */
export function startPollingLoop(): void {
  setInterval(() => {
    void (async () => {
      try {
        await processJobQueue();
        await pollRunningJobs();
      } catch (error) {
        console.error('Polling loop error:', error);
      }
    })();
  }, POLL_INTERVAL_MS);

  console.log('Polling loop started (interval: 10s)');
}
