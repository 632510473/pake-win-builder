/**
 * Send build result callback to backend with optional HMAC-SHA256 signature.
 * Always runs after build/release so backend can update status to 2 (success) or roll back to 0 (failed).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const META_PATH = path.join(ROOT, '.build-meta.json');
const RELEASE_INFO_PATH = path.join(ROOT, 'dist', 'release-info.json');

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    console.warn(`[WARN] Failed to parse ${filePath}: ${err.message}`);
    return null;
  }
}

async function postWithRetry(url, rawBody, headers, maxAttempts = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: rawBody,
        signal: AbortSignal.timeout(15000),
      });
      const text = await res.text();
      if (res.ok) {
        console.log(`Callback succeeded (HTTP ${res.status}): ${text.slice(0, 300)}`);
        return;
      }
      lastErr = new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
      // Retry only on 5xx or 429
      if (res.status < 500 && res.status !== 429) {
        throw lastErr;
      }
    } catch (err) {
      lastErr = err;
      if (err.message?.startsWith('HTTP 4')) {
        throw err;
      }
    }
    if (attempt < maxAttempts) {
      const waitMs = attempt * 2000;
      console.warn(`[WARN] Callback attempt ${attempt} failed (${lastErr.message}). Retrying in ${waitMs}ms...`);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  throw lastErr;
}

async function main() {
  const meta = readJsonIfExists(META_PATH) ?? {};
  const releaseInfo = readJsonIfExists(RELEASE_INFO_PATH);

  const callbackUrl = (process.env.CALLBACK_URL || meta.callback_url || '').trim();
  if (!callbackUrl) {
    console.log('No callback_url provided; skipping backend callback.');
    return;
  }

  const secret = (process.env.CALLBACK_SECRET || '').trim();
  const buildStatus = (process.env.BUILD_STATUS || 'failed').toLowerCase() === 'success' ? 'success' : 'failed';
  const serverUrl = (process.env.GITHUB_SERVER_URL || 'https://github.com').replace(/\/$/, '');
  const repo = process.env.GITHUB_REPOSITORY || '';
  const runId = process.env.GITHUB_RUN_ID || '';
  const runUrl = repo && runId ? `${serverUrl}/${repo}/actions/runs/${runId}` : '';

  const softwareIdRaw = meta.software_id || process.env.INPUT_SOFTWARE_ID || '';
  const softwareId = /^\d+$/.test(softwareIdRaw) ? Number.parseInt(softwareIdRaw, 10) : softwareIdRaw;

  const payload =
    buildStatus === 'success' && releaseInfo
      ? {
          software_id: softwareId,
          status: 'success',
          software_name: meta.software_name || process.env.INPUT_SOFTWARE_NAME || '',
          version: meta.version || '',
          file_name: releaseInfo.file_name || meta.file_name || '',
          file_size: releaseInfo.file_size || meta.file_size || 0,
          sha256: meta.sha256 || '',
          repo,
          release_id: releaseInfo.release_id ?? null,
          release_tag: releaseInfo.release_tag || '',
          release_url: releaseInfo.release_url || '',
          asset_id: releaseInfo.asset_id ?? null,
          asset_api_url: releaseInfo.asset_api_url || '',
          download_url: releaseInfo.download_url || '',
          github_run_id: runId,
          github_run_url: runUrl,
          error_message: '',
        }
      : {
          software_id: softwareId,
          status: 'failed',
          software_name: meta.software_name || process.env.INPUT_SOFTWARE_NAME || '',
          version: meta.version || '',
          file_name: '',
          file_size: 0,
          sha256: '',
          repo,
          release_id: null,
          release_tag: '',
          release_url: '',
          asset_id: null,
          asset_api_url: '',
          download_url: '',
          github_run_id: runId,
          github_run_url: runUrl,
          error_message:
            process.env.ERROR_MESSAGE ||
            (buildStatus === 'success'
              ? 'Release metadata missing after build.'
              : `MSI build failed. Check logs: ${runUrl}`),
        };

  const rawBody = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'pake-win-builder-callback/1.0',
    'X-Pake-Timestamp': timestamp,
  };

  if (secret) {
    const sig = crypto
      .createHmac('sha256', secret)
      .update(`${timestamp}.${rawBody}`)
      .digest('hex');
    headers['X-Pake-Signature'] = `sha256=${sig}`;
  } else {
    console.warn('[WARN] CALLBACK_SECRET is not configured; sending unsigned callback.');
  }

  console.log(`Sending ${payload.status} callback to ${callbackUrl} ...`);
  await postWithRetry(callbackUrl, rawBody, headers, 3);
}

main().catch((err) => {
  console.error(`[ERROR] Callback failed: ${err.message}`);
  // Do not exit 1 on callback failure during success? Actually exiting 1 surfaces callback issues clearly in Actions UI.
  process.exit(1);
});
