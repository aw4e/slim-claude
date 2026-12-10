// Builds the Rust binary (hooks + slimsh) for one platform into dist/ and records which source it came from.
// Usage: node scripts/build-dist.mjs [--target <triple>]   build one platform (default: this machine)
//        node scripts/build-dist.mjs --sums               only rewrite dist/SHA256SUMS
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const crate = path.join(root, 'hooks', 'rust');
const dist = path.join(root, 'dist');
const NAMES = {
  'x86_64-pc-windows-msvc': 'slimsh-win32-x64.exe',
  'x86_64-unknown-linux-musl': 'slimsh-linux-x64',
  'aarch64-unknown-linux-musl': 'slimsh-linux-arm64',
  'aarch64-apple-darwin': 'slimsh-darwin-arm64',
  'x86_64-apple-darwin': 'slimsh-darwin-x64',
};
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** Hash of everything the binary is built from; line endings do not count. */
export function sourceHash() {
  const files = ['Cargo.toml', 'Cargo.lock', ...fs.readdirSync(path.join(crate, 'src')).sort().map((f) => `src/${f}`)];
  return sha(files.map((f) => `${f}\n${fs.readFileSync(path.join(crate, f), 'utf8').replaceAll('\r\n', '\n')}`).join('\n'));
}

function writeSums() {
  const lines = fs.readdirSync(dist).filter((f) => f.startsWith('slimsh-') && !f.endsWith('.old')).sort().map((f) => `${sha(fs.readFileSync(path.join(dist, f)))}  ${f}`);
  fs.writeFileSync(path.join(dist, 'SHA256SUMS'), `${lines.join('\n')}\n`);
}

function build(target) {
  const name = NAMES[target];
  if (!name) throw new Error(`unsupported target ${target}; known: ${Object.keys(NAMES).join(', ')}`);
  const cargoHome = process.env.CARGO_HOME ?? path.join(os.homedir(), '.cargo');
  // Remap so the published binary carries no paths from the build machine.
  const rustupHome = process.env.RUSTUP_HOME ?? path.join(os.homedir(), '.rustup'); // std paths when rust-src is installed
  const flags = [`--remap-path-prefix=${cargoHome}=cargo`, `--remap-path-prefix=${rustupHome}=rustup`, `--remap-path-prefix=${root}=repo`];
  // static CRT: no VC++ runtime needed. /Brepro: the same source and toolchain give a byte-identical file.
  if (target.endsWith('msvc')) flags.push('-Ctarget-feature=+crt-static', '-Clink-arg=/Brepro');
  const targetDir = path.join(crate, 'target', 'dist');
  execFileSync('cargo', ['build', '--release', '--locked', '--target', target, '--target-dir', targetDir], {
    cwd: crate, stdio: 'inherit', env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') },
  });
  fs.mkdirSync(dist, { recursive: true });
  const built = path.join(targetDir, target, 'release', target.includes('windows') ? 'slim-hook.exe' : 'slim-hook');
  const dest = path.join(dist, name);
  // A running slimsh locks the file on Windows, but still lets it be renamed.
  if (fs.existsSync(dest)) {
    try { fs.rmSync(`${dest}.old`, { force: true }); } catch { /* still running from an earlier rebuild */ }
    fs.renameSync(dest, fs.existsSync(`${dest}.old`) ? `${dest}.${process.pid}.old` : `${dest}.old`);
  }
  fs.copyFileSync(built, dest);
  try { fs.rmSync(`${dest}.old`, { force: true }); } catch { /* in use: ignored by git, removed next build */ }
  if (process.platform !== 'win32') fs.chmodSync(path.join(dist, name), 0o755);
  fs.writeFileSync(path.join(dist, 'source.sha256'), `${sourceHash()}\n`);
  writeSums();
  console.log(`built dist/${name}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--sums')) writeSums();
  else {
    const i = process.argv.indexOf('--target');
    build(i >= 0 ? process.argv[i + 1] : execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host: (.*)$/m)[1].trim());
  }
}
