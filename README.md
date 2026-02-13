# Lobster Gateway

Gateway service for Jimeng video generation with GUI and OpenClaw API support.

## Features

- **GUI**: Web interface for submitting video generation tasks (localhost only)
- **OpenClaw API**: Versioned REST API with X-API-Key authentication
- **GitHub Integration**: Automatic image upload to GitHub and raw URL generation
- **Job Management**: SQLite-based job tracking with status polling
- **Concurrency Control**: Maximum 2 running jobs simultaneously
- **Exponential Backoff**: Automatic retry with backoff for 50430 errors

## Tech Stack

- Node.js 20+
- TypeScript
- Fastify
- SQLite (sql.js, pure JS/WASM, no native compilation)
- GitHub REST API

## Setup

### 1. Install Dependencies

```bash
pnpm install
```

### 2. Configure Environment Variables

Copy `.env.example` to `.env` and fill in the required values:

```bash
cp .env.example .env
```

Required environment variables:

- `PORT`: Server port (default: 8787)
- `LISTEN_HOST`: Bind address (default: `127.0.0.1`). Use `0.0.0.0` for LAN access.
- `BASE_URL`: Base URL for the service
- `API_KEYS`: Comma-separated list of API keys for OpenClaw (e.g., `devkey_1,devkey_2`)
- `GITHUB_OWNER`: GitHub username/organization
- `GITHUB_REPO`: Repository name
- `GITHUB_BRANCH`: Branch name (default: `main`)
- `GITHUB_UPLOAD_DIR`: Directory path for uploads (e.g., `upload/jimeng`)
- `GITHUB_TOKEN`: GitHub Personal Access Token (see below)
- `VOLC_ACCESS_KEY`: Volcengine access key
- `VOLC_SECRET_KEY`: Volcengine secret key
- `VOLC_REGION`: Region (default: `cn-beijing`)
- `VOLC_SERVICE`: Service name (default: `cv`)
- `VOLC_HOST`: API host (default: `visual.volcengineapi.com`)
- `VOLC_VERSION`: API version (default: `2024-06-06`)

### 3. GitHub Token Setup

**Recommended: Fine-grained Personal Access Token (PAT)**

1. Go to GitHub Settings → Developer settings → Personal access tokens → Fine-grained tokens
2. Create a new token with:
   - **Permissions**: Contents: Read and write
   - **Repository access**: Only select the `threelobster` repository
3. Copy the token to `GITHUB_TOKEN` in `.env`

**Note**: Classic PATs also work, but fine-grained tokens provide better security.

### 4. Volcengine Credentials

Get your access key and secret key from Volcengine console and add them to `.env`.

## Running

### Development Mode

```bash
pnpm dev
```

This runs the server with hot reload using `tsx watch`.

### Production Mode

```bash
# Build
pnpm build

# Run
pnpm start:prod
```

Or use `pnpm start` for development (runs `tsx` directly).

The server listens on `http://127.0.0.1:8787` by default. **Open this exact URL in your browser** (using `127.0.0.1` instead of `localhost` can avoid reachability issues). You should see:

- **GUI**: http://127.0.0.1:8787/
- **Health check**: http://127.0.0.1:8787/health → `{"ok":true,"port":8787}`

## Usage

### GUI (Localhost Only)

1. Open `http://127.0.0.1:8787/` in your browser
2. Fill in:
   - **Prompt**: Text description for video generation
   - **Frames**: 121 or 241
   - **Seed**: Random seed (-1 for random)
   - **First Frame**: Upload image (required)
   - **Last Frame**: Upload image (optional, will reuse first frame if empty)
3. Click **Submit**
4. View job status in the **Recent Jobs** section

The GUI automatically refreshes to show job status changes (queued → running → done/failed).

### OpenClaw API

#### Submit Task

```bash
curl -X POST http://127.0.0.1:8787/v1/video/submit \
  -H "X-API-Key: devkey_1" \
  -H "Content-Type: application/json" \
  -d '{
    "provider": "jimeng",
    "action": "JimengI2VFirstTailV301080SubmitTask",
    "req_key": "jimeng_i2v_first_tail_v30_1080",
    "frames": 121,
    "seed": 12345,
    "prompt": "A beautiful sunset over the ocean",
    "image_urls": [
      "https://raw.githubusercontent.com/yzsnstotz/threelobster/main/upload/jimeng/image1.png",
      "https://raw.githubusercontent.com/yzsnstotz/threelobster/main/upload/jimeng/image2.png"
    ]
  }'
```

Response:
```json
{
  "job_id": "job_..."
}
```

#### Query Job Status

```bash
curl http://127.0.0.1:8787/v1/video/jobs/job_... \
  -H "X-API-Key: devkey_1"
```

Response:
```json
{
  "job_id": "job_...",
  "status": "done",
  "provider_task_id": "...",
  "video_url": "https://...",
  "error": null,
  ...
}
```

#### Image Input Methods

The API supports three ways to provide images:

1. **image_urls**: Array of public URLs (recommended)
2. **binary_data_base64**: Array of base64-encoded images (will be uploaded to GitHub)
3. **files**: Multipart form data (will be uploaded to GitHub)

**Note**: For base64 and files, images are uploaded to GitHub and converted to raw URLs. This makes them publicly accessible in your repository.

## Architecture

```
GUI (localhost) → POST /api/gui/submit
                    ↓
              GitHub Upload → raw URL
                    ↓
              Create Job (queued)
                    ↓
              Poller → Submit to Jimeng
                    ↓
              Poll GetResult → Update Status
                    ↓
              Done/Failed → video_url or error

OpenClaw API → POST /v1/video/submit (X-API-Key)
                    ↓
              (same flow as above)
```

## Job state machine and why Submit is never duplicated

### State machine

| Status   | Meaning |
|----------|--------|
| **queued**  | Job created; waiting for a worker to claim and call Submit. |
| **running** | Claimed and Submit succeeded; `provider_task_id` set; worker polls GetResult until done/failed. |
| **done**    | GetResult returned `status=done` and `video_url`; job finished successfully. |
| **failed**  | GetResult returned failure or provider error; `last_error_code` / `last_error_message` set. |

Transitions: `queued → running` (only via successful claim + Submit), `running → done` (GetResult done), `running → failed` (GetResult failed). On Submit **network** failure the job is **requeued** (back to `queued`) with `next_poll_at = now + 10s` so it can be claimed and submitted again; the job is never marked `failed` for transient submit errors.

### Why the same job is only submitted once

- **Atomic claim**: Before calling the Jimeng Submit API, the worker calls `claimForSubmit(job_id)`. This runs a single SQL update:

  `UPDATE jobs SET status='running', submitted_at=?, next_poll_at=?, poll_attempts=0 WHERE job_id=? AND status='queued' AND (provider_task_id IS NULL OR provider_task_id='')`

  Only one process can get `changes() === 1` for a given job. If the claim fails, the worker does nothing (no Submit). So only one worker ever proceeds to Submit for that job.

- **No second Submit**: After a successful Submit we set `provider_task_id` via `setProviderTaskId(job_id, task_id)`. The queue only selects jobs with `status='queued'` for claiming; running jobs are only used for GetResult polling. So the same job is never submitted twice.

## Local verification steps

1. **Start the server**: `pnpm dev` (or `npm run dev`).
2. **Open the GUI**: In the browser go to `http://127.0.0.1:8787/`.
3. **Submit several jobs**: Click **Submit** 3 times in a row (same or different prompts). In the logs you should see each job created and each job **submitted once** (one “Submitting task to Jimeng…” and one “Task submitted: &lt;task_id&gt;” per job). You must **not** see the same job_id with multiple Submit logs.
4. **Check status**: In **Recent Jobs**, each job should move from `queued` to `running` (with a task ID), then to `done` or `failed`. Use the **Check** button on a job to refresh that job’s state from the server.
5. **Get the video URL**: When a job reaches `done`, the card shows **Result (success)** with “Open video in new tab” and an inline video player. Click to open or copy the link.

If any of these fail (e.g. same job submitted more than once, or task_id present but job shown as failed), see Troubleshooting and the code: `claimForSubmit` in `src/lib/jobs.ts` and `processJobQueue` in `src/lib/poller.ts`.

## Error Handling

- **50400**: Authentication/permission error (logged to database)
- **50430**: Concurrency limit exceeded (automatic exponential backoff: 10s, 20s, 40s...)
- **Action/req_key mismatch**: 400 Bad Request with clear error message

## Logging & Privacy

- Logs are stored in SQLite (`logs_json` field)
- **Never log**: API keys, tokens, secrets
- **Sanitized**: Large base64 data and prompts are truncated (>1000 chars)
- Prompts can be stored but should be sanitized (e.g., replace sensitive parts with `***`)

## Database

SQLite database is stored in `data/jobs.sqlite`. The schema includes:

- Job metadata (job_id, status, provider, action, req_key, prompt, frames, seed)
- Image URLs (JSON array)
- Provider task ID and video URL
- Error information (code, message)
- Logs (JSON array)
- Polling fields (next_poll_at, poll_attempts)

## Security Notes

- GUI routes are restricted to localhost (checked via `request.socket.remoteAddress`)
- API routes require `X-API-Key` header
- All sensitive credentials are stored in `.env` (never commit to git)
- GitHub token should use minimal permissions (Contents: Read and write, single repo)

## Troubleshooting

### "The site can't be reached"

1. **Confirm the server is listening**: After `pnpm dev`, you should see `Server listening at http://127.0.0.1:8787` and `Open GUI: http://127.0.0.1:8787/`. If not, check for startup errors.
2. **Use 127.0.0.1**: Open **http://127.0.0.1:8787/** in the browser (not `localhost` if you have DNS or IPv6 issues).
3. **Check port**: Run `curl http://127.0.0.1:8787/health`. If you get `{"ok":true,"port":8787}`, the server is up; try the same URL in the browser.
4. **LAN access**: To use from another machine, set `LISTEN_HOST=0.0.0.0` in `.env` and open `http://<this-machine-ip>:8787/` (GUI is still restricted to localhost by default; API works with X-API-Key).

### 50400 Error (Authentication)

- Check `VOLC_ACCESS_KEY` and `VOLC_SECRET_KEY` are correct
- Verify signature implementation matches Volcengine requirements
- Ensure query string is sorted and RFC3986 encoded

### 50430 Error (Concurrency)

- Normal behavior: automatic backoff will retry
- Check if too many jobs are running (max 2)

### GitHub Upload Fails

- Verify `GITHUB_TOKEN` has Contents: Read and write permission
- Check repository name and branch are correct
- Ensure token is not expired

## License

ISC
