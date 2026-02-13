const API_BASE = '';

let currentTab = 'recent';
const POLL_INTERVAL_MS = 10000; // 10s, only when there is at least one running job

// Submit form handler
document.getElementById('submitForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const submitBtn = document.getElementById('submitBtn');
  const resultDiv = document.getElementById('submitResult');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Submitting...';
  resultDiv.textContent = '';
  resultDiv.className = 'result-message';
  try {
    const formData = new FormData();
    formData.append('prompt', document.getElementById('prompt').value);
    formData.append('frames', document.getElementById('frames').value);
    formData.append('seed', document.getElementById('seed').value);
    const firstFrame = document.getElementById('firstFrame').files[0];
    const lastFrame = document.getElementById('lastFrame').files[0];
    if (!firstFrame) throw new Error('First frame is required');
    formData.append('firstFrame', firstFrame);
    if (lastFrame) formData.append('lastFrame', lastFrame);
    const response = await fetch(`${API_BASE}/api/gui/submit`, { method: 'POST', body: formData });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || 'Submit failed');
    resultDiv.textContent = `Job created: ${result.job_id}`;
    resultDiv.className = 'result-message success';
    document.getElementById('submitForm').reset();
    document.getElementById('seed').value = '-1';
    loadJobs();
    setTimeout(loadJobs, 2000);
  } catch (error) {
    resultDiv.textContent = `Error: ${error.message}`;
    resultDiv.className = 'result-message error';
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Submit';
  }
});

function getJobsApiUrl() {
  if (currentTab === 'completed') return `${API_BASE}/api/gui/jobs/completed?limit=50`;
  if (currentTab === 'archived') return `${API_BASE}/api/gui/jobs/archived?limit=100`;
  return `${API_BASE}/api/gui/jobs?limit=20`;
}

async function loadJobs() {
  const jobsList = document.getElementById('jobsList');
  const scrollY = window.scrollY;
  const scrollTop = jobsList.scrollTop;

  jobsList.innerHTML = '<div class="loading">Loading...</div>';
  try {
    const response = await fetch(getJobsApiUrl());
    const jobs = await response.json();

    if (jobs.length === 0) {
      const msg = currentTab === 'completed' ? 'No completed jobs yet' : currentTab === 'archived' ? 'No archived jobs' : 'No jobs yet';
      jobsList.innerHTML = '<div class="no-jobs">' + msg + '</div>';
      schedulePollIfRunning([]);
      return;
    }

    const videoSrc = (job) => job.video_local_url || job.video_url || '';

    const showArchive = currentTab === 'completed';
    const showUnarchive = currentTab === 'archived';
    const showRemoveFromRecent = (job) => currentTab === 'recent' && job.status === 'done';
    const showDeleteInRecent = (job) => currentTab === 'recent' && job.status !== 'done';
    const showDeleteInArchive = currentTab === 'archived';

    jobsList.innerHTML = jobs.map((job) => {
      const videoUrl = videoSrc(job);
      return `
      <div class="job-card ${job.status}" data-job-id="${escapeAttr(job.job_id)}">
        <div class="job-header">
          <span class="job-id">${escapeHtml(job.job_id)}</span>
          <span class="job-status status-${job.status}">${job.status}</span>
          <span class="job-time">${new Date(job.created_at).toLocaleString()}</span>
          <button type="button" class="btn-check" data-job-id="${escapeAttr(job.job_id)}">Check</button>
          ${showArchive && job.status === 'done' ? `<button type="button" class="btn-archive" data-job-id="${escapeAttr(job.job_id)}">Archive</button>` : ''}
          ${showUnarchive ? `<button type="button" class="btn-unarchive" data-job-id="${escapeAttr(job.job_id)}">Unarchive</button>` : ''}
          ${showRemoveFromRecent(job) ? `<button type="button" class="btn-remove-from-recent" data-job-id="${escapeAttr(job.job_id)}">Remove from list</button>` : ''}
          ${showDeleteInRecent(job) ? `<button type="button" class="btn-delete" data-job-id="${escapeAttr(job.job_id)}">Delete</button>` : ''}
          ${showDeleteInArchive ? `<button type="button" class="btn-delete" data-job-id="${escapeAttr(job.job_id)}">Delete</button>` : ''}
        </div>
        <div class="job-meta">
          ${job.provider_task_id ? `<span class="job-task-id"><strong>Task ID:</strong> ${escapeHtml(job.provider_task_id)}</span>` : ''}
          ${job.submitted_at ? `<span class="job-submitted">Submitted: ${new Date(job.submitted_at).toLocaleString()}</span>` : ''}
          ${job.completed_at ? `<span class="job-completed">Completed: ${new Date(job.completed_at).toLocaleString()}</span>` : ''}
          ${job.archived_at ? `<span class="job-archived-at">Archived: ${new Date(job.archived_at).toLocaleString()}</span>` : ''}
          ${job.poll_attempts != null ? `<span class="job-poll-attempts">Poll attempts: ${job.poll_attempts}</span>` : ''}
        </div>
        <div class="job-details">
          <div class="job-field"><strong>Prompt:</strong> ${escapeHtml(job.prompt)}</div>
          <div class="job-field"><strong>Frames:</strong> ${job.frames} | <strong>Seed:</strong> ${job.seed}</div>

          ${job.status === 'done' && (job.video_url || job.video_local_url) ? `
            <div class="job-field job-video-section">
              <strong>Result (success)</strong>
              <div class="video-actions">
                <a href="${escapeAttr(videoUrl)}" target="_blank" rel="noopener" class="btn-view-video">Open video in new tab</a>
                <button type="button" class="btn-copy-link" data-url="${escapeAttr(job.video_url || videoUrl)}">Copy link</button>
                <button type="button" class="btn-download-video" data-job-id="${escapeAttr(job.job_id)}" data-has-local="${job.video_local_url ? '1' : '0'}">${job.video_local_url ? 'Downloaded' : 'Download'}</button>
              </div>
              <div class="video-preview">
                <video src="${escapeAttr(videoUrl)}" controls preload="metadata" class="result-video" data-job-id="${escapeAttr(job.job_id)}">Your browser does not support video.</video>
              </div>
            </div>
          ` : ''}

          ${job.last_error_code ? `
            <div class="job-field error-field">
              <strong>Error:</strong> ${job.last_error_code} - ${escapeHtml(job.last_error_message || '')}
            </div>
          ` : ''}

          <div class="job-field job-notes-field">
            <strong>Notes</strong>
            <textarea class="job-notes-input" data-job-id="${escapeAttr(job.job_id)}" rows="2" placeholder="Add a note...">${escapeHtml(job.job_notes || '')}</textarea>
            <button type="button" class="btn-save-notes" data-job-id="${escapeAttr(job.job_id)}">Save notes</button>
          </div>

          ${job.logs && job.logs.length > 0 ? `
            <div class="job-logs">
              <details>
                <summary>Logs (${job.logs.length})</summary>
                <ul>
                  ${job.logs.map((log) => `
                    <li>
                      <span class="log-time">${new Date(log.timestamp).toLocaleTimeString()}</span>
                      <span class="log-message">${escapeHtml(log.message)}</span>
                    </li>
                  `).join('')}
                </ul>
              </details>
            </div>
          ` : ''}
        </div>
      </div>
    `}).join('');

    window.scrollTo(0, scrollY);
    jobsList.scrollTop = scrollTop;

    jobsList.querySelectorAll('.btn-copy-link').forEach((btn) => {
      btn.addEventListener('click', () => {
        const url = btn.getAttribute('data-url');
        if (url && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(url).then(() => {
            btn.textContent = 'Copied!';
            setTimeout(() => { btn.textContent = 'Copy link'; }, 2000);
          });
        }
      });
    });

    jobsList.querySelectorAll('.btn-check').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const jobId = btn.getAttribute('data-job-id');
        if (!jobId) return;
        btn.disabled = true;
        try {
          const res = await fetch(`${API_BASE}/api/gui/jobs/${encodeURIComponent(jobId)}`);
          if (res.ok) loadJobs();
        } finally {
          btn.disabled = false;
        }
      });
    });

    jobsList.querySelectorAll('.btn-download-video').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const jobId = btn.getAttribute('data-job-id');
        const hasLocal = btn.getAttribute('data-has-local') === '1';
        if (hasLocal) {
          alert('Already downloaded. The player above is using the local file.');
          return;
        }
        if (!jobId) return;
        btn.disabled = true;
        btn.textContent = 'Downloading...';
        try {
          const res = await fetch(`${API_BASE}/api/gui/jobs/${encodeURIComponent(jobId)}/download-video`, { method: 'POST' });
          const data = await res.json();
          if (data.already_downloaded) {
            alert('Already downloaded. Refreshing list.');
            loadJobs();
            return;
          }
          if (data.downloaded && data.video_local_url) {
            loadJobs();
            return;
          }
          if (!res.ok) {
            alert(data.message || 'Download failed');
          }
        } finally {
          btn.disabled = false;
          btn.textContent = 'Download';
        }
      });
    });

    jobsList.querySelectorAll('.btn-archive').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const jobId = btn.getAttribute('data-job-id');
        if (!jobId) return;
        btn.disabled = true;
        try {
          const res = await fetch(`${API_BASE}/api/gui/jobs/${encodeURIComponent(jobId)}/archive`, { method: 'POST' });
          if (res.ok) loadJobs();
        } finally {
          btn.disabled = false;
        }
      });
    });

    jobsList.querySelectorAll('.btn-unarchive').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const jobId = btn.getAttribute('data-job-id');
        if (!jobId) return;
        btn.disabled = true;
        try {
          const res = await fetch(`${API_BASE}/api/gui/jobs/${encodeURIComponent(jobId)}/unarchive`, { method: 'POST' });
          if (res.ok) loadJobs();
        } finally {
          btn.disabled = false;
        }
      });
    });

    jobsList.querySelectorAll('.btn-remove-from-recent').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const jobId = btn.getAttribute('data-job-id');
        if (!jobId) return;
        btn.disabled = true;
        try {
          const res = await fetch(`${API_BASE}/api/gui/jobs/${encodeURIComponent(jobId)}/hide-from-recent`, { method: 'POST' });
          if (res.ok) loadJobs();
        } finally {
          btn.disabled = false;
        }
      });
    });

    jobsList.querySelectorAll('.btn-delete').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const jobId = btn.getAttribute('data-job-id');
        if (!jobId || !confirm('Delete this job permanently? This cannot be undone.')) return;
        btn.disabled = true;
        try {
          const res = await fetch(`${API_BASE}/api/gui/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
          if (res.ok) loadJobs();
        } finally {
          btn.disabled = false;
        }
      });
    });

    jobsList.querySelectorAll('.btn-save-notes').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const jobId = btn.getAttribute('data-job-id');
        const card = btn.closest('.job-card');
        const textarea = card ? card.querySelector('.job-notes-input') : null;
        if (!jobId || !textarea) return;
        const notes = textarea.value || '';
        btn.disabled = true;
        try {
          const res = await fetch(`${API_BASE}/api/gui/jobs/${encodeURIComponent(jobId)}/notes`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ notes }),
          });
          if (res.ok) {
            btn.textContent = 'Saved!';
            setTimeout(() => { btn.textContent = 'Save notes'; }, 2000);
          }
        } finally {
          btn.disabled = false;
        }
      });
    });

    schedulePollIfRunning(jobs);
  } catch (error) {
    jobsList.innerHTML = `<div class="error">Error loading jobs: ${escapeHtml(error.message)}</div>`;
  }
}

function schedulePollIfRunning(jobs) {
  const hasRunning = jobs.some((j) => j.status === 'running');
  if (hasRunning) {
    setTimeout(loadJobs, POLL_INTERVAL_MS);
  }
}

document.getElementById('refreshBtn').addEventListener('click', () => loadJobs());

document.getElementById('refreshStatusBtn').addEventListener('click', async () => {
  const btn = document.getElementById('refreshStatusBtn');
  btn.disabled = true;
  btn.textContent = 'Refreshing...';
  try {
    const res = await fetch(`${API_BASE}/api/gui/jobs/refresh-status`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      loadJobs();
      if (data.refreshed !== undefined) {
        btn.textContent = `Refreshed ${data.refreshed} job(s)`;
        setTimeout(() => { btn.textContent = 'Refresh all statuses'; }, 2000);
      }
    }
  } finally {
    btn.disabled = false;
    if (btn.textContent === 'Refreshing...') btn.textContent = 'Refresh all statuses';
  }
});

document.getElementById('tabRecent').addEventListener('click', () => {
  currentTab = 'recent';
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
  document.getElementById('tabRecent').classList.add('active');
  loadJobs();
});

document.getElementById('tabCompleted').addEventListener('click', () => {
  currentTab = 'completed';
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
  document.getElementById('tabCompleted').classList.add('active');
  loadJobs();
});

document.getElementById('tabArchive').addEventListener('click', () => {
  currentTab = 'archived';
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
  document.getElementById('tabArchive').classList.add('active');
  loadJobs();
});

function escapeHtml(text) {
  if (text == null) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function escapeAttr(text) {
  if (text == null) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

loadJobs();
