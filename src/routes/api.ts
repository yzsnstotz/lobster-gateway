import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { createJob, getJob } from '../lib/jobs.js';
import { validateActionReqKey, submitTask } from '../lib/jimeng.js';
import { uploadBuffer } from '../lib/github.js';
import { lintVideoConfig } from '../lib/lint.js';
import { processJobQueue } from '../lib/poller.js';

const API_KEYS = (process.env.API_KEYS || '').split(',').map((k) => k.trim()).filter(Boolean);

function validateApiKey(request: FastifyRequest, reply: FastifyReply): boolean {
  const apiKey = request.headers['x-api-key'] as string | undefined;
  
  if (!apiKey || !API_KEYS.includes(apiKey)) {
    reply.code(401).send({
      error: 'Unauthorized',
      message: 'Invalid or missing X-API-Key header',
    });
    return false;
  }
  
  return true;
}

interface SubmitRequestBody {
  provider: string;
  action: string;
  req_key: string;
  frames: number;
  seed: number;
  prompt: string;
  image_urls?: string[];
  binary_data_base64?: string[];
  files?: any; // multipart
}

export async function registerApiRoutes(fastify: FastifyInstance) {
  // X-API-Key middleware for all API routes
  fastify.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/v1/')) {
      if (!validateApiKey(request, reply)) {
        return;
      }
    }
  });
  
  // POST /v1/video/submit
  fastify.post<{ Body: SubmitRequestBody }>('/v1/video/submit', async (request, reply) => {
    const body = request.body;
    
    // Validate required fields
    if (!body.provider || !body.action || !body.req_key || !body.prompt) {
      return reply.code(400).send({
        error: 'Bad Request',
        message: 'Missing required fields: provider, action, req_key, prompt',
      });
    }
    
    // Validate action ↔ req_key mapping
    try {
      validateActionReqKey(body.action, body.req_key);
    } catch (error: any) {
      return reply.code(400).send({
        error: 'Bad Request',
        message: error.message,
      });
    }
    
    // Handle image input: image_urls, binary_data_base64, or files (multipart)
    let imageUrls: string[] = [];
    
    if (body.image_urls && Array.isArray(body.image_urls) && body.image_urls.length > 0) {
      imageUrls = body.image_urls;
    } else if (body.binary_data_base64 && Array.isArray(body.binary_data_base64)) {
      // Upload base64 images to GitHub
      for (const base64Data of body.binary_data_base64) {
        const buffer = Buffer.from(base64Data.replace(/^data:image\/\w+;base64,/, ''), 'base64');
        const result = await uploadBuffer(`image_${Date.now()}.png`, buffer);
        imageUrls.push(result.rawUrl);
      }
      // If only one image, reuse it
      if (imageUrls.length === 1) {
        imageUrls.push(imageUrls[0]);
      }
    } else {
      // Check multipart files
      const parts = request.parts();
      for await (const part of parts) {
        if (part.type === 'file') {
          const buffer = await part.toBuffer();
          const result = await uploadBuffer(part.filename || 'image.png', buffer);
          imageUrls.push(result.rawUrl);
        }
      }
      
      // If only one image, reuse it
      if (imageUrls.length === 1) {
        imageUrls.push(imageUrls[0]);
      }
    }
    
    if (imageUrls.length === 0) {
      return reply.code(400).send({
        error: 'Bad Request',
        message: 'No image input provided. Use image_urls, binary_data_base64, or files',
      });
    }
    
    // Lint config
    const lintResult = lintVideoConfig({
      prompt: body.prompt,
      frames: body.frames || 121,
      seed: body.seed ?? -1,
      imageUrls,
    });
    
    if (!lintResult.valid) {
      return reply.code(400).send({
        error: 'Bad Request',
        message: 'Validation failed',
        errors: lintResult.errors,
      });
    }
    
    // Create job
    const jobId = createJob({
      provider: body.provider,
      action: body.action,
      req_key: body.req_key,
      prompt: body.prompt,
      frames: body.frames || 121,
      seed: body.seed ?? -1,
      image_urls: imageUrls,
    });
    
    // Try to process immediately if slot available
    processJobQueue().catch((err) => {
      console.error('Error processing job queue:', err);
    });
    
    return { job_id: jobId };
  });
  
  // GET /v1/video/jobs/:job_id
  fastify.get<{ Params: { job_id: string } }>('/v1/video/jobs/:job_id', async (request, reply) => {
    const jobId = request.params.job_id;
    const job = getJob(jobId);
    
    if (!job) {
      return reply.code(404).send({
        error: 'Not Found',
        message: `Job ${jobId} not found`,
      });
    }
    
    const imageUrls = JSON.parse(job.image_urls_json || '[]');
    
    return {
      job_id: job.job_id,
      status: job.status,
      provider_task_id: job.provider_task_id,
      video_url: job.video_url,
      error: job.last_error_code ? {
        code: job.last_error_code,
        message: job.last_error_message || '',
      } : undefined,
      created_at: job.created_at,
      prompt: job.prompt,
      frames: job.frames,
      seed: job.seed,
      image_urls: imageUrls,
    };
  });
}
