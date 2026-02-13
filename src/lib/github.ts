const GITHUB_OWNER = process.env.GITHUB_OWNER!;
const GITHUB_REPO = process.env.GITHUB_REPO!;
const GITHUB_BRANCH = process.env.GITHUB_BRANCH || 'main';
const GITHUB_UPLOAD_DIR = process.env.GITHUB_UPLOAD_DIR || 'upload/jimeng';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN!;

export interface UploadResult {
  rawUrl: string;
}

/**
 * Upload buffer to GitHub and get raw URL
 * Prefer commit.sha, fallback to GITHUB_BRANCH
 */
export async function uploadBuffer(
  filename: string,
  buffer: Buffer,
  mimeType: string = 'image/png'
): Promise<UploadResult> {
  const timestamp = Date.now();
  const hash8 = buffer.toString('hex').substring(0, 8);
  const safeFilename = `${timestamp}_${hash8}_${filename}`;
  
  // Path: upload/jimeng/timestamp_hash8_filename (no need to create directory)
  const path = `${GITHUB_UPLOAD_DIR}/${safeFilename}`;
  
  const content = buffer.toString('base64');
  
  const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${path}`;
  
  const response = await fetch(url, {
    method: 'PUT',
    headers: {
      'Authorization': `token ${GITHUB_TOKEN}`,
      'Accept': 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: `Upload ${safeFilename}`,
      content: content,
      branch: GITHUB_BRANCH,
    }),
  });
  
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`GitHub upload failed: ${response.status} - ${errorText}`);
  }
  
  const result = await response.json() as {
    content?: { sha?: string };
    commit?: { sha?: string };
  };
  
  // Prefer commit.sha, fallback to GITHUB_BRANCH
  // GitHub API returns: { content: {...}, commit: { sha: "..." } }
  const shaOrBranch = result.commit?.sha || result.content?.sha || GITHUB_BRANCH;
  
  const rawUrl = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/${shaOrBranch}/${path}`;
  
  return { rawUrl };
}
