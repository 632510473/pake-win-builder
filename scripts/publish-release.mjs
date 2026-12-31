/**
 * Create a GitHub Release for the built MSI and persist exact asset URLs to dist/release-info.json.
 * Uses the pre-installed `gh` CLI authenticated via built-in GITHUB_TOKEN (zero extra secrets required).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const META_PATH = path.join(ROOT, '.build-meta.json');
const DIST_DIR = path.join(ROOT, 'dist');
const RELEASE_INFO_PATH = path.join(DIST_DIR, 'release-info.json');

function runGh(args) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function main() {
  const repo = (process.env.GITHUB_REPOSITORY || '').trim();
  const runId = (process.env.GITHUB_RUN_ID || Date.now().toString()).trim();
  if (!repo) {
    throw new Error('Missing GITHUB_REPOSITORY environment variable.');
  }

  const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
  const msiPath = meta.file_path || path.join(DIST_DIR, meta.file_name);
  if (!fs.existsSync(msiPath)) {
    throw new Error(`MSI file not found: ${msiPath}`);
  }

  const tag = `pkg-${meta.software_id}-v${meta.version}-${runId}`;
  const title = `${meta.software_name} v${meta.version}`;
  const notes = [
    `自动打包生成的 Windows MSI 安装包。`,
    '',
    `- **软件 ID**：\`${meta.software_id}\``,
    `- **软件名称**：${meta.software_name}`,
    `- **版本**：\`${meta.version}\``,
    `- **发布者**：${meta.publisher}`,
    `- **文件名**：\`${meta.file_name}\``,
    `- **大小**：${(meta.file_size / 1024 / 1024).toFixed(2)} MB (\`${meta.file_size}\` bytes)`,
    `- **SHA256**：\`${meta.sha256}\``,
    `- **运行 ID**：\`${runId}\``,
  ].join('\n');

  const notesPath = path.join(DIST_DIR, 'release-notes.md');
  fs.writeFileSync(notesPath, notes, 'utf8');

  console.log(`Creating GitHub Release ${tag} ...`);
  runGh([
    'release',
    'create',
    tag,
    msiPath,
    '--repo',
    repo,
    '--title',
    title,
    '--notes-file',
    notesPath,
  ]);

  // Query GitHub API for exact asset ID and API URL (required when repo is Private)
  const rawRelease = runGh(['api', `repos/${repo}/releases/tags/${encodeURIComponent(tag)}`]);
  const release = JSON.parse(rawRelease);
  const asset =
    (release.assets || []).find((a) => a.name === meta.file_name) || (release.assets || [])[0];

  if (!asset) {
    throw new Error(`Release ${tag} was created, but no uploaded asset was found.`);
  }

  const releaseInfo = {
    release_id: release.id,
    release_tag: release.tag_name,
    release_url: release.html_url,
    asset_id: asset.id,
    asset_api_url: asset.url,
    download_url: asset.browser_download_url,
    file_name: asset.name,
    file_size: asset.size,
  };

  fs.writeFileSync(RELEASE_INFO_PATH, `${JSON.stringify(releaseInfo, null, 2)}\n`, 'utf8');

  const githubOutput = process.env.GITHUB_OUTPUT;
  if (githubOutput) {
    const lines = [
      `release_tag=${releaseInfo.release_tag}`,
      `release_url=${releaseInfo.release_url}`,
      `asset_id=${releaseInfo.asset_id}`,
      `asset_api_url=${releaseInfo.asset_api_url}`,
      `download_url=${releaseInfo.download_url}`,
    ];
    fs.appendFileSync(githubOutput, `${lines.join('\n')}\n`, 'utf8');
  }

  console.log('=== Release published ===');
  console.log(JSON.stringify(releaseInfo, null, 2));
}

try {
  main();
} catch (err) {
  console.error(`[ERROR] ${err.message}`);
  if (err.stderr) {
    console.error(err.stderr.toString());
  }
  process.exit(1);
}
