import { signRequest, buildCanonicalQueryString } from './signer.js';
import { updateJobStatus, updateJobError, appendLog, setNextPollAt } from './jobs.js';

const VOLC_ACCESS_KEY = process.env.VOLC_ACCESS_KEY!;
const VOLC_SECRET_KEY = process.env.VOLC_SECRET_KEY!;
const VOLC_REGION = process.env.VOLC_REGION || 'cn-beijing';
const VOLC_SERVICE = process.env.VOLC_SERVICE || 'cv';
const VOLC_HOST = process.env.VOLC_HOST || 'visual.volcengineapi.com';
const VOLC_VERSION = process.env.VOLC_VERSION || '2024-06-06';

// Action ↔ req_key whitelist mapping
const ACTION_REQ_KEY_MAP: Record<string, string> = {
  'JimengI2VFirstTailV301080SubmitTask': 'jimeng_i2v_first_tail_v30_1080',
  'JimengI2VFirstV301080SubmitTask': 'jimeng_i2v_first_v30_1080',
};

const REQ_KEY_ACTION_MAP: Record<string, string> = {
  'jimeng_i2v_first_tail_v30_1080': 'JimengI2VFirstTailV301080SubmitTask',
  'jimeng_i2v_first_v30_1080': 'JimengI2VFirstV301080SubmitTask',
};

const REQ_KEY_GET_RESULT_ACTION_MAP: Record<string, string> = {
  'jimeng_i2v_first_tail_v30_1080': 'JimengI2VFirstTailV301080GetResult',
  'jimeng_i2v_first_v30_1080': 'JimengI2VFirstV301080GetResult',
};

export function validateActionReqKey(action: string, reqKey: string): void {
  const expectedReqKey = ACTION_REQ_KEY_MAP[action];
  const expectedAction = REQ_KEY_ACTION_MAP[reqKey];
  
  if (expectedReqKey && expectedReqKey !== reqKey) {
    throw new Error(`Action "${action}" requires req_key "${expectedReqKey}", but got "${reqKey}"`);
  }
  
  if (expectedAction && expectedAction !== action) {
    throw new Error(`req_key "${reqKey}" requires action "${expectedAction}", but got "${action}"`);
  }
  
  if (!expectedReqKey && !expectedAction) {
    throw new Error(`Unknown action/req_key combination: "${action}" / "${reqKey}"`);
  }
}

export interface SubmitTaskParams {
  reqKey: string;
  frames: number;
  seed: number;
  prompt: string;
  imageUrls: string[];
}

export interface SubmitTaskResponse {
  task_id: string;
  [key: string]: any;
}

export async function submitTask(params: SubmitTaskParams): Promise<SubmitTaskResponse> {
  const action = REQ_KEY_ACTION_MAP[params.reqKey];
  if (!action) {
    throw new Error(`Unknown req_key: ${params.reqKey}`);
  }
  
  const body = {
    req_key: params.reqKey,
    frames: params.frames,
    seed: params.seed,
    prompt: params.prompt,
    image_urls: params.imageUrls,
  };
  
  const bodyStr = JSON.stringify(body);
  const bodyBuffer = Buffer.from(bodyStr, 'utf8');
  
  const query: Record<string, string> = {
    Action: action,
    Version: VOLC_VERSION,
  };

  // Use signer's canonical query so URL and signature match exactly
  const canonicalQueryString = buildCanonicalQueryString(query);
  const url = `https://${VOLC_HOST}/?${canonicalQueryString}`;

  const signedHeaders = signRequest(
    {
      method: 'POST',
      path: '/',
      query: query as Record<string, string>,
      headers: {
        host: VOLC_HOST,
        'content-type': 'application/json',
      },
      body: bodyBuffer,
    },
    VOLC_ACCESS_KEY,
    VOLC_SECRET_KEY,
    VOLC_REGION,
    VOLC_SERVICE
  );
  
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Host': VOLC_HOST,
      ...signedHeaders,
    },
    body: bodyBuffer,
  });
  
  const responseText = await response.text();

  if (!response.ok) {
    let errorCode = String(response.status);
    let errorMessage = responseText;
    try {
      const err = JSON.parse(responseText);
      errorCode = err?.Result?.code ?? err?.code ?? errorCode;
      errorMessage = err?.Result?.message ?? err?.message ?? errorMessage;
    } catch {
      // use raw
    }
    throw new Error(`Submit failed: ${errorCode} - ${errorMessage}`);
  }

  const resp = JSON.parse(responseText);
  // API shape: { ResponseMetadata, Result: { code, data: { task_id }, message, ... } }
  // Support both Result and result (casing)
  const resultBlock = resp?.Result ?? resp?.result;
  const code = resultBlock?.code ?? resultBlock?.status;
  if (code !== 10000) {
    throw new Error(
      `SUBMIT_ERROR - code=${code} body=${JSON.stringify(resp)}`
    );
  }
  const data = resultBlock?.data ?? {};
  let taskId = data?.task_id;
  if (taskId == null || taskId === '') {
    // Try to extract from raw (e.g. if task_id was number and we need exact string)
    const match = responseText.match(/"task_id"\s*:\s*"(\d+)"/) ?? responseText.match(/"task_id"\s*:\s*(\d+)/);
    if (match) {
      taskId = match[1];
    }
  }
  if (taskId == null || taskId === '') {
    throw new Error(
      `SUBMIT_ERROR - missing task_id body=${JSON.stringify(resp)}`
    );
  }
  // Preserve exact string; for numbers above 2^53 JSON.parse loses precision, so prefer raw extraction
  const taskIdStr = typeof taskId === 'string' ? taskId : String(taskId);

  return { task_id: taskIdStr };
}

export interface GetResultResponse {
  task_id: string;
  status: string;
  video_url?: string;
  error?: { code: string; message: string };
}

/**
 * GetResult: Action per req_key, body { req_key, task_id }.
 * Response shape: Result.data has task status / video_url.
 */
export async function getResult(
  taskId: string,
  reqKey: string = 'jimeng_i2v_first_tail_v30_1080'
): Promise<GetResultResponse> {
  const action = REQ_KEY_GET_RESULT_ACTION_MAP[reqKey] ?? 'JimengI2VFirstTailV301080GetResult';
  const query: Record<string, string> = {
    Action: action,
    Version: VOLC_VERSION,
  };

  const body = { req_key: reqKey, task_id: taskId };
  const bodyStr = JSON.stringify(body);
  const bodyBuffer = Buffer.from(bodyStr, 'utf8');

  const canonicalQueryString = buildCanonicalQueryString(query);
  const url = `https://${VOLC_HOST}/?${canonicalQueryString}`;

  const signedHeaders = signRequest(
    {
      method: 'POST',
      path: '/',
      query,
      headers: {
        host: VOLC_HOST,
        'content-type': 'application/json',
      },
      body: bodyBuffer,
    },
    VOLC_ACCESS_KEY,
    VOLC_SECRET_KEY,
    VOLC_REGION,
    VOLC_SERVICE
  );

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Host': VOLC_HOST,
      ...signedHeaders,
    },
    body: bodyBuffer,
  });

  const responseText = await response.text();

  if (!response.ok) {
    let msg = responseText;
    try {
      const err = JSON.parse(responseText);
      msg = err?.Result?.message ?? err?.message ?? msg;
    } catch {
      // use raw
    }
    throw new Error(`GetResult failed: ${response.status} - ${msg}`);
  }

  const resp = JSON.parse(responseText);
  const result = resp?.Result ?? resp;
  const data = result?.data ?? {};
  const status = data?.status ?? result?.status ?? 'unknown';
  // Support multiple response shapes: data.video_url, data.videos[0].url, data.output_url, result.video_url
  const videoUrl =
    data?.video_url ??
    (Array.isArray(data?.videos) && data.videos[0]?.url ? data.videos[0].url : null) ??
    data?.output_url ??
    result?.video_url;
  const err = data?.error ?? result?.error;

  return {
    task_id: taskId,
    status: String(status),
    video_url: videoUrl ?? undefined,
    error: err,
  };
}
