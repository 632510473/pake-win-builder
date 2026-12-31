/**
 * Locate the built MSI bundle, copy it to dist/ with an ASCII-safe filename,
 * compute SHA-256 & byte size, and record metadata in .build-meta.json.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const META_PATH = path.join(ROOT, '.build-meta.json');
const MSI_DIR = path.join(ROOT, 'template', 'src-tauri', 'target', 'release', 'bundle', 'msi');
const DIST_DIR = path.join(ROOT, 'dist');

function main() {
  if (!fs.existsSync(META_PATH)) {
    throw new Error('.build-meta.json not found. Run prepare-config.mjs first.');
  }
  const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));

  if (!fs.existsSync(MSI_DIR)) {
    throw new Error(`MSI output directory not found: ${MSI_DIR}`);
  }

  const msiFiles = fs
    .readdirSync(MSI_DIR)
    .filter((f) => f.toLowerCase().endsWith('.msi'))
    .map((f) => {
      const fullPath = path.join(MSI_DIR, f);
      return { name: f, fullPath, stat: fs.statSync(fullPath) };
    })
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);

  if (msiFiles.length === 0) {
    throw new Error(`No .msi file produced in ${MSI_DIR}`);
  }

  const source = msiFiles[0];
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const targetPath = path.join(DIST_DIR, meta.file_name);
  fs.copyFileSync(source.fullPath, targetPath);

  const fileBuf = fs.readFileSync(targetPath);
  const sha256 = crypto.createHash('sha256').update(fileBuf).digest('hex');

  meta.original_msi_name = source.name;
  meta.file_path = targetPath;
  meta.file_size = fileBuf.length;
  meta.sha256 = sha256;
  fs.writeFileSync(META_PATH, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  const githubOutput = process.env.GITHUB_OUTPUT;
  if (githubOutput) {
    const lines = [
      `msi_path=${targetPath}`,
      `file_name=${meta.file_name}`,
      `file_size=${meta.file_size}`,
      `sha256=${sha256}`,
    ];
    fs.appendFileSync(githubOutput, `${lines.join('\n')}\n`, 'utf8');
  }

  console.log('=== MSI collected ===');
  console.log(`Source : ${source.name}`);
  console.log(`Output : ${targetPath}`);
  console.log(`Size   : ${(meta.file_size / 1024 / 1024).toFixed(2)} MB (${meta.file_size} bytes)`);
  console.log(`SHA256 : ${sha256}`);
}

try {
  main();
} catch (err) {
  console.error(`[ERROR] ${err.message}`);
  process.exit(1);
}
