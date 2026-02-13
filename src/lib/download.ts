import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';

const VIDEOS_DIR = join(process.cwd(), 'data', 'videos');

/**
 * Ensure data/videos directory exists.
 */
export function ensureVideosDir(): string {
  if (!existsSync(VIDEOS_DIR)) {
    mkdirSync(VIDEOS_DIR, { recursive: true });
  }
  return VIDEOS_DIR;
}

/**
 * Download video from URL to data/videos/{jobId}.mp4 (or extension from URL).
 * Returns local file path on success, null on failure.
 */
export async function downloadVideoToLocal(jobId: string, videoUrl: string): Promise<string | null> {
  const dir = ensureVideosDir();
  const ext = getExtensionFromUrl(videoUrl) || 'mp4';
  const filename = `${jobId}.${ext}`;
  const localPath = join(dir, filename);

  try {
    const response = await fetch(videoUrl);
    if (!response.ok) {
      return null;
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    writeFileSync(localPath, buffer);
    return localPath;
  } catch {
    return null;
  }
}

function getExtensionFromUrl(url: string): string | null {
  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\.([a-zA-Z0-9]+)(?:\?|$)/);
    return match ? match[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Get relative path for serving (e.g. job_id.mp4) from full path.
 */
export function getVideoFilenameFromPath(fullPath: string): string {
  const base = join(process.cwd(), 'data', 'videos');
  if (fullPath.startsWith(base + '/') || fullPath === base) {
    return fullPath.slice(base.length + 1);
  }
  return fullPath;
}
