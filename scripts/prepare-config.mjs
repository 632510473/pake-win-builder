/**
 * Prepare Tauri v2 & app-config.json from workflow_dispatch environment variables.
 * All user-supplied values are read from process.env to avoid shell injection.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const TEMPLATE_DIR = path.join(ROOT, 'template');
const TAURI_DIR = path.join(TEMPLATE_DIR, 'src-tauri');
const ICONS_DIR = path.join(TAURI_DIR, 'icons');

function requireEnv(name) {
  const val = (process.env[name] ?? '').trim();
  if (!val) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
}

function optionalEnv(name, fallback = '') {
  const val = (process.env[name] ?? '').trim();
  return val || fallback;
}

function sanitizeSoftwareId(raw) {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  if (!cleaned) {
    throw new Error(`Invalid software_id: "${raw}"`);
  }
  return cleaned;
}

function sanitizeDisplayName(raw) {
  // Remove Windows forbidden filename/path characters and control chars
  const cleaned = raw
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  if (!cleaned) {
    throw new Error(`Invalid software_name: "${raw}"`);
  }
  return cleaned;
}

function sanitizePublisher(raw) {
  const cleaned = raw
    .replace(/[\x00-\x1f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || 'gzwmdy';
}

function normalizeVersion(raw) {
  const input = (raw || '1.0.0').trim().replace(/^[vV]+/, '');
  const parts = input.match(/\d+/g);
  if (!parts || parts.length === 0) {
    return '1.0.0';
  }
  // WiX ProductVersion accepts major.minor.patch (integers 0..255 for major/minor, 0..65535 for patch)
  const major = Math.min(255, Math.max(0, Number.parseInt(parts[0] ?? '1', 10)));
  const minor = Math.min(255, Math.max(0, Number.parseInt(parts[1] ?? '0', 10)));
  const patch = Math.min(65535, Math.max(0, Number.parseInt(parts[2] ?? '0', 10)));
  if (major === 0 && minor === 0 && patch === 0) {
    return '1.0.0';
  }
  return `${major}.${minor}.${patch}`;
}

function validateHttpUrl(raw, fieldName) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid URL for ${fieldName}: "${raw}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol for ${fieldName}: "${parsed.protocol}"`);
  }
  return parsed.toString();
}

function deterministicUuid(seed) {
  // Deterministic UUID v5-style from SHA-256 so rebuilding the same software_id cleanly upgrades
  const hash = crypto.createHash('sha256').update(`cn.gzwmdy.pake.wix:${seed}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

function parseDimension(raw, fallback, min, max) {
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function parseBool(raw, fallback = true) {
  if (!raw) return fallback;
  const lower = raw.toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(lower)) return true;
  if (['false', '0', 'no', 'off'].includes(lower)) return false;
  return fallback;
}

async function prepareCustomIcon(iconUrl) {
  console.log(`Downloading custom icon from ${iconUrl} ...`);
  const res = await fetch(iconUrl, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) {
    throw new Error(`Failed to download icon_url: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 32 || buf.length > 10 * 1024 * 1024) {
    throw new Error(`Icon file size out of range: ${buf.length} bytes`);
  }

  // Detect ICO header (00 00 01 00)
  const isIco = buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00;
  if (isIco) {
    fs.writeFileSync(path.join(ICONS_DIR, 'icon.ico'), buf);
    console.log('Custom .ico icon applied directly.');
    return;
  }

  // Otherwise save temporary PNG/source image and convert with tauri icon CLI
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const ext = isPng ? 'png' : 'img';
  const tempPath = path.join(ICONS_DIR, `custom.${ext}`);
  fs.writeFileSync(tempPath, buf);

  try {
    const tauriBin = path.join(
      TEMPLATE_DIR,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'tauri.cmd' : 'tauri'
    );
    execFileSync(tauriBin, ['icon', tempPath, '-o', ICONS_DIR], {
      cwd: TEMPLATE_DIR,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    console.log('Custom icon converted to multi-size icons via tauri CLI.');
  } finally {
    if (fs.existsSync(tempPath)) {
      fs.unlinkSync(tempPath);
    }
  }
}

async function main() {
  const softwareIdRaw = requireEnv('INPUT_SOFTWARE_ID');
  const softwareNameRaw = requireEnv('INPUT_SOFTWARE_NAME');
  const targetUrlRaw = requireEnv('INPUT_TARGET_URL');

  const softwareId = sanitizeSoftwareId(softwareIdRaw);
  const softwareName = sanitizeDisplayName(softwareNameRaw);
  const targetUrl = validateHttpUrl(targetUrlRaw, 'target_url');
  const version = normalizeVersion(optionalEnv('INPUT_VERSION', '1.0.0'));
  const publisher = sanitizePublisher(optionalEnv('INPUT_PUBLISHER', ''));
  const callbackUrlRaw = optionalEnv('INPUT_CALLBACK_URL', '');
  const callbackUrl = callbackUrlRaw ? validateHttpUrl(callbackUrlRaw, 'callback_url') : '';
  const iconUrlRaw = optionalEnv('INPUT_ICON_URL', '');
  const iconUrl = iconUrlRaw ? validateHttpUrl(iconUrlRaw, 'icon_url') : '';
  const width = parseDimension(optionalEnv('INPUT_WINDOW_WIDTH', '1280'), 1280, 640, 3840);
  const height = parseDimension(optionalEnv('INPUT_WINDOW_HEIGHT', '800'), 800, 480, 2160);
  const hideMenu = parseBool(optionalEnv('INPUT_HIDE_MENU', 'true'), true);
  const userAgent = optionalEnv('INPUT_USER_AGENT', '');

  const identifier = `cn.gzwmdy.pake.app${softwareId.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  const upgradeCode = deterministicUuid(softwareId);

  if (iconUrl) {
    try {
      await prepareCustomIcon(iconUrl);
    } catch (err) {
      console.warn(`[WARN] Custom icon failed (${err.message}); falling back to default icon.`);
    }
  }

  // Write embedded runtime config read by src-tauri/src/lib.rs
  const appConfig = {
    title: softwareName,
    url: targetUrl,
    width,
    height,
    resizable: true,
    hide_menu: hideMenu,
    user_agent: userAgent,
  };
  fs.writeFileSync(
    path.join(TAURI_DIR, 'app-config.json'),
    `${JSON.stringify(appConfig, null, 2)}\n`,
    'utf8'
  );

  // Write dynamic Tauri v2 bundle config (keeps Cargo.toml & Cargo.lock static for max cache hit)
  const tauriConfig = {
    $schema: 'https://schema.tauri.app/config/2',
    productName: softwareName,
    version,
    identifier,
    build: {
      frontendDist: '../dist',
    },
    app: {
      withGlobalTauri: false,
      windows: [],
      security: {
        csp: null,
      },
    },
    bundle: {
      active: true,
      targets: ['msi'],
      publisher,
      icon: ['icons/icon.ico'],
      windows: {
        webviewInstallMode: {
          type: 'downloadBootstrapper',
          silent: true,
        },
        wix: {
          language: ['zh-CN'],
          upgradeCode,
        },
      },
    },
  };
  fs.writeFileSync(
    path.join(TAURI_DIR, 'tauri.conf.json'),
    `${JSON.stringify(tauriConfig, null, 2)}\n`,
    'utf8'
  );

  const meta = {
    software_id: softwareId,
    software_name: softwareName,
    version,
    publisher,
    identifier,
    upgrade_code: upgradeCode,
    target_url: targetUrl,
    callback_url: callbackUrl,
    window: { width, height, hide_menu: hideMenu },
    file_name: `pake-app-${softwareId}-v${version}.msi`,
    built_at: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(ROOT, '.build-meta.json'),
    `${JSON.stringify(meta, null, 2)}\n`,
    'utf8'
  );

  // Export non-sensitive metadata for subsequent workflow steps
  const githubOutput = process.env.GITHUB_OUTPUT;
  if (githubOutput) {
    const lines = [
      `software_id=${softwareId}`,
      `version=${version}`,
      `file_name=${meta.file_name}`,
      `has_callback=${callbackUrl ? 'true' : 'false'}`,
    ];
    fs.appendFileSync(githubOutput, `${lines.join('\n')}\n`, 'utf8');
  }

  console.log('=== Build configuration prepared ===');
  console.log(JSON.stringify(meta, null, 2));
}

main().catch((err) => {
  console.error(`[ERROR] ${err.message}`);
  process.exit(1);
});
