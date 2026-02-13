/**
 * One-off: Force job_A_6Xiz1bF0gEn8QgXc3QC to done with task_id 4224631831638207845.
 * Run from project root: node scripts/fix-job-done.mjs
 */
import 'dotenv/config';
import { initDb, getJob, forceJobToDone } from '../dist/lib/jobs.js';
import { getResult } from '../dist/lib/jimeng.js';
import { downloadVideoToLocal } from '../dist/lib/download.js';

const JOB_ID = 'job_A_6Xiz1bF0gEn8QgXc3QC';
const TASK_ID = '4224631831638207845';

async function main() {
  await initDb();
  const job = getJob(JOB_ID);
  if (!job) {
    console.error('Job not found:', JOB_ID);
    process.exit(1);
  }
  console.log('Current job status:', job.status, 'provider_task_id:', job.provider_task_id);
  const r = await getResult(TASK_ID);
  if (r.status !== 'done' || !r.video_url) {
    console.error('Task not done or no video_url:', r);
    process.exit(1);
  }
  console.log('GetResult OK, video_url length:', r.video_url.length);
  const localPath = await downloadVideoToLocal(JOB_ID, r.video_url);
  if (localPath) console.log('Downloaded to:', localPath);
  forceJobToDone(JOB_ID, TASK_ID, r.video_url, localPath ?? undefined);
  console.log('Job', JOB_ID, 'forced to done. Refresh GUI to see it.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
