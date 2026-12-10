// Starts the prebuilt slimsh binary for this platform. stdio is handed straight to it.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const ext = process.platform === 'win32' ? '.exe' : '';
// Windows on ARM runs the x64 build under emulation.
const arches = process.platform === 'win32' ? [process.arch, 'x64'] : [process.arch];
const bin = arches.map((a) => path.join(dist, `slimsh-${process.platform}-${a}${ext}`)).find((p) => fs.existsSync(p));

if (!bin) {
  console.error(`slimsh: no prebuilt binary for ${process.platform}-${process.arch}. Build one with: node scripts/build-dist.mjs`);
  process.exit(1);
}
if (!ext) {
  try { fs.chmodSync(bin, 0o755); } catch { /* read-only install: git already keeps the exec bit */ }
}
const child = spawn(bin, ['mcp'], { stdio: 'inherit' });
child.on('error', (err) => { console.error(`slimsh: cannot start ${bin}: ${err.message}`); process.exit(1); });
child.on('exit', (code) => process.exit(code ?? 1));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
