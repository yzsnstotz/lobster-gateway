import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { readFileSync, createReadStream, existsSync, unlinkSync } from 'fs';
import { join } from 'path';
import {
  createJob,
  getJob,
  listJobs,
  listCompletedJobs,
  listArchivedJobs,
  deleteJob,
  updateJobNotes,
  archiveJob,
  unarchiveJob,
  hideFromRecent,
  getJobsToRefreshStatus,
  updateJobResult,
  updateJobError,
  updateJobVideoLocalPath,
  setNextPollAt,
  appendLog,
  type Job,
} from '../lib/jobs.js';
import { uploadBuffer } from '../lib/github.js';
import { processJobQueue } from '../lib/poller.js';
import { getResult } from '../lib/jimeng.js';
import { downloadVideoToLocal } from '../lib/download.js';

const PUBLIC_DIR = join(process.cwd(), 'public');

function isLocalhost(request: FastifyRequest): boolean {
  const remoteAddress = request.socket.remoteAddress;
  return remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1';
}

function checkLocalhost(request: FastifyRequest, reply: FastifyReply): boolean {
  if (!isLocalhost(request)) {
    reply.code(403).send({
      error: 'Forbidden',
      message: 'GUI is only accessible from localhost',
    });
    return false;
  }
  return true;
}

export async function registerGuiRoutes(fastify: FastifyInstance) {
  // Localhost check middleware for GUI routes (exact / or with query, and /api/gui/*)
  // Skip check for /health so we can verify server is reachable
  fastify.addHook('onRequest', async (request, reply) => {
    const path = request.url.split('?')[0];
    if (path === '/health') return;
    if (request.url.startsWith('/api/gui/') || path === '/' || path === '') {
      if (!checkLocalhost(request, reply)) {
        return;
      }
    }
  });

  // Health check (no localhost required) - verify server is listening
  fastify.get('/health', async (_request, reply) => {
    return reply.send({ ok: true, port: parseInt(process.env.PORT || '8787', 10) });
  });

  // GET / - serve index.html directly (no dependency on @fastify/static sendFile)
  fastify.get('/', async (request, reply) => {
    const html = readFileSync(join(PUBLIC_DIR, 'index.html'), 'utf8');
    return reply.type('text/html').send(html);
  });
  
  // POST /api/gui/submit
  fastify.post('/api/gui/submit', async (request, reply) => {
    let prompt = '';
    let frames = 121;
    let seed = -1;
    const files: { filename: string; buffer: Buffer }[] = [];
    
    const parts = request.parts();
    
    for await (const part of parts) {
      if (part.type === 'field') {
        if (part.fieldname === 'prompt') {
          prompt = part.value as string;
        } else if (part.fieldname === 'frames') {
          frames = parseInt(part.value as string, 10);
        } else if (part.fieldname === 'seed') {
          seed = parseInt(part.value as string, 10);
        }
      } else if (part.type === 'file') {
        if (part.fieldname === 'firstFrame' || part.fieldname === 'lastFrame') {
          const buffer = await part.toBuffer();
          files.push({
            filename: part.filename || 'image.png',
            buffer,
          });
        }
      }
    }
    
    if (!prompt || files.length === 0) {
      return reply.code(400).send({
        error: 'Bad Request',
        message: 'Missing prompt or image files',
      });
    }
    
    // Upload images to GitHub
    const imageUrls: string[] = [];
    for (const file of files) {
      const result = await uploadBuffer(file.filename, file.buffer);
      imageUrls.push(result.rawUrl);
    }
    
    // If only one image, reuse it
    if (imageUrls.length === 1) {
      imageUrls.push(imageUrls[0]);
    }
    
    // Create job
    const jobId = createJob({
      provider: 'jimeng',
      action: 'JimengI2VFirstTailV301080SubmitTask',
      req_key: 'jimeng_i2v_first_tail_v30_1080',
      prompt,
      frames,
      seed,
      image_urls: imageUrls,
    });
    
    // Try to process immediately if slot available
    processJobQueue().catch((err) => {
      console.error('Error processing job queue:', err);
    });
    
    return { job_id: jobId };
  });
  
  // GET /api/gui/jobs (recent, all statuses)
  fastify.get<{ Querystring: { limit?: string } }>('/api/gui/jobs', async (request, reply) => {
    const limit = parseInt(request.query.limit || '20', 10);
    const jobs = listJobs(limit);
    return serializeJobs(jobs);
  });

  // GET /api/gui/jobs/completed (done only, not archived)
  fastify.get<{ Querystring: { limit?: string } }>('/api/gui/jobs/completed', async (request, reply) => {
    const limit = parseInt(request.query.limit || '50', 10);
    const jobs = listCompletedJobs(limit);
    return serializeJobs(jobs);
  });

  // GET /api/gui/jobs/archived (archived done jobs)
  fastify.get<{ Querystring: { limit?: string } }>('/api/gui/jobs/archived', async (request, reply) => {
    const limit = parseInt(request.query.limit || '100', 10);
    const jobs = listArchivedJobs(limit);
    return serializeJobs(jobs);
  });

  // POST /api/gui/jobs/:job_id/archive
  fastify.post<{ Params: { job_id: string } }>('/api/gui/jobs/:job_id/archive', async (request, reply) => {
    const jobId = request.params.job_id;
    const ok = archiveJob(jobId);
    if (!ok) {
      return reply.code(400).send({ error: 'Bad Request', message: 'Job not found or not done' });
    }
    return reply.send({ job_id: jobId, archived: true });
  });

  // POST /api/gui/jobs/:job_id/unarchive
  fastify.post<{ Params: { job_id: string } }>('/api/gui/jobs/:job_id/unarchive', async (request, reply) => {
    const jobId = request.params.job_id;
    const ok = unarchiveJob(jobId);
    if (!ok) {
      return reply.code(404).send({ error: 'Not Found', message: `Job ${jobId} not found` });
    }
    return reply.send({ job_id: jobId, unarchived: true });
  });

  // POST /api/gui/jobs/:job_id/hide-from-recent — remove from Recent list only; stays in Completed Jobs
  fastify.post<{ Params: { job_id: string } }>('/api/gui/jobs/:job_id/hide-from-recent', async (request, reply) => {
    const jobId = request.params.job_id;
    const ok = hideFromRecent(jobId);
    if (!ok) {
      return reply.code(404).send({ error: 'Not Found', message: `Job ${jobId} not found` });
    }
    return reply.send({ job_id: jobId, hidden_from_recent: true });
  });

  // POST /api/gui/jobs/refresh-status — re-query provider for all running/failed jobs with provider_task_id
  fastify.post('/api/gui/jobs/refresh-status', async (_request, reply) => {
    const jobs = getJobsToRefreshStatus();
    const results: { job_id: string; status: string; updated?: boolean; error?: string }[] = [];
    for (const job of jobs) {
      try {
        const r = await getResult(job.provider_task_id!, job.req_key);
        if (r.status === 'done' && r.video_url) {
          const localPath = await downloadVideoToLocal(job.job_id, r.video_url);
          updateJobResult(job.job_id, r.video_url, localPath ?? undefined);
          appendLog(job.job_id, localPath ? 'Status refreshed: done, video saved locally' : 'Status refreshed: done');
          results.push({ job_id: job.job_id, status: 'done', updated: true });
        } else if (r.status === 'failed' || r.error) {
          const code = r.error?.code || 'TASK_FAILED';
          const msg = r.error?.message || 'Task failed';
          updateJobError(job.job_id, code, msg);
          appendLog(job.job_id, `Status refreshed: failed - ${code}`);
          results.push({ job_id: job.job_id, status: 'failed', updated: true });
        } else {
          setNextPollAt(job.job_id, Date.now() + 10000, job.poll_attempts + 1);
          results.push({ job_id: job.job_id, status: String(r.status), updated: false });
        }
      } catch (e: unknown) {
        const errMsg = e instanceof Error ? e.message : String(e);
        results.push({ job_id: job.job_id, status: job.status, error: errMsg });
      }
    }
    return { refreshed: results.length, results };
  });

  // POST /api/gui/jobs/:job_id/download-video — download video to local if not already
  fastify.post<{ Params: { job_id: string } }>('/api/gui/jobs/:job_id/download-video', async (request, reply) => {
    const jobId = request.params.job_id;
    const job = getJob(jobId);
    if (!job) {
      return reply.code(404).send({ error: 'Not Found', message: `Job ${jobId} not found` });
    }
    if (job.status !== 'done' || !job.video_url) {
      return reply.code(400).send({ error: 'Bad Request', message: 'Job is not done or has no video URL' });
    }
    if (job.video_local_path && existsSync(job.video_local_path)) {
      return reply.send({ already_downloaded: true, video_local_url: `/api/gui/jobs/${jobId}/video` });
    }
    const localPath = await downloadVideoToLocal(jobId, job.video_url);
    if (!localPath) {
      return reply.code(502).send({ error: 'Download failed', message: 'Could not download video' });
    }
    updateJobVideoLocalPath(jobId, localPath);
    return reply.send({ downloaded: true, video_local_url: `/api/gui/jobs/${jobId}/video` });
  });

  // GET /api/gui/jobs/:job_id
  fastify.get<{ Params: { job_id: string } }>('/api/gui/jobs/:job_id', async (request, reply) => {
    const jobId = request.params.job_id;
    const job = getJob(jobId);

    if (!job) {
      return reply.code(404).send({
        error: 'Not Found',
        message: `Job ${jobId} not found`,
      });
    }

    const list = serializeJobs([job]);
    return list[0];
  });

  // GET /api/gui/jobs/:job_id/video — stream local video file
  fastify.get<{ Params: { job_id: string } }>('/api/gui/jobs/:job_id/video', async (request, reply) => {
    const jobId = request.params.job_id;
    const job = getJob(jobId);
    if (!job || !job.video_local_path || !existsSync(job.video_local_path)) {
      return reply.code(404).send({ error: 'Not Found', message: 'Video file not found' });
    }
    const ext = job.video_local_path.split('.').pop() || 'mp4';
    const contentType = ext === 'webm' ? 'video/webm' : 'video/mp4';
    return reply
      .header('Content-Type', contentType)
      .send(createReadStream(job.video_local_path));
  });

  // PATCH /api/gui/jobs/:job_id/notes
  fastify.patch<{ Params: { job_id: string }; Body: { notes?: string } }>('/api/gui/jobs/:job_id/notes', async (request, reply) => {
    const jobId = request.params.job_id;
    const job = getJob(jobId);
    if (!job) {
      return reply.code(404).send({ error: 'Not Found', message: `Job ${jobId} not found` });
    }
    const notes = request.body?.notes ?? '';
    updateJobNotes(jobId, notes);
    return { job_id: jobId, notes };
  });

  // DELETE /api/gui/jobs/:job_id
  fastify.delete<{ Params: { job_id: string } }>('/api/gui/jobs/:job_id', async (request, reply) => {
    const jobId = request.params.job_id;
    const job = getJob(jobId);
    if (!job) {
      return reply.code(404).send({ error: 'Not Found', message: `Job ${jobId} not found` });
    }
    if (job.video_local_path && existsSync(job.video_local_path)) {
      try {
        unlinkSync(job.video_local_path);
      } catch (_) {
        // ignore
      }
    }
    const deleted = deleteJob(jobId);
    if (!deleted) {
      return reply.code(404).send({ error: 'Not Found', message: `Job ${jobId} not found` });
    }
    return { job_id: jobId, deleted: true };
  });
}

function serializeJobs(jobs: Job[]): Record<string, unknown>[] {
  return jobs.map((j) => {
    const imageUrls = JSON.parse(j.image_urls_json || '[]');
    const logs = JSON.parse(j.logs_json || '[]');
    const hasLocal = !!j.video_local_path;
    return {
      job_id: j.job_id,
      created_at: j.created_at,
      submitted_at: j.submitted_at,
      completed_at: j.completed_at,
      status: j.status,
      provider_task_id: j.provider_task_id,
      video_url: j.video_url,
      video_local_path: hasLocal,
      video_local_url: hasLocal ? `/api/gui/jobs/${j.job_id}/video` : null,
      last_error_code: j.last_error_code,
      last_error_message: j.last_error_message,
      job_notes: j.job_notes,
      prompt: j.prompt,
      frames: j.frames,
      seed: j.seed,
      image_urls: imageUrls,
      logs,
      next_poll_at: j.next_poll_at,
      poll_attempts: j.poll_attempts,
      archived: j.archived,
      archived_at: j.archived_at,
      hidden_from_recent: j.hidden_from_recent,
    };
  });
}
