// Fails when something that should never be in this repository is. Run before every release and on every pull request.
// Usage: node scripts/security-check.mjs
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f));
const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
const problems = [];

const DIST_BINARY = /^dist\/slimsh-(win32-x64\.exe|linux-(x64|arm64)|darwin-(x64|arm64))$/;
// Invisible and direction-changing characters can hide instructions from a reviewer but not from a model.
const HIDDEN = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/u;

for (const f of files) {
  const data = read(f);
  if (data.subarray(0, 8000).includes(0)) {
    if (f !== '.claude-plugin/icon.png' && !DIST_BINARY.test(f)) problems.push(`unexpected binary file: ${f}`);
    continue;
  }
  data.toString('utf8').split('\n').forEach((line, i) => { if (HIDDEN.test(line)) problems.push(`hidden character: ${f}:${i + 1}`); });
}

// dist/ holds only the binaries and their two records: a planted git.exe there would be run by slimsh.
const binaries = files.filter((f) => DIST_BINARY.test(f));
for (const f of files.filter((x) => x.startsWith('dist/'))) {
  if (!DIST_BINARY.test(f) && f !== 'dist/SHA256SUMS' && f !== 'dist/source.sha256') problems.push(`unexpected file in dist/: ${f}`);
}
const sums = read('dist/SHA256SUMS').toString().trim().split('\n').map((l) => l.trim().split(/\s+/));
for (const f of binaries) {
  const want = sums.find(([, name]) => name === path.basename(f))?.[0];
  if (want !== crypto.createHash('sha256').update(read(f)).digest('hex')) problems.push(`checksum mismatch: ${f}`);
}

// What the plugin runs or connects to by itself is a fixed list. Changing it must be a deliberate edit here too.
const SERVERS = {
  context7: { type: 'http', url: 'https://mcp.context7.com/mcp' },
  gh_grep: { type: 'http', url: 'https://mcp.grep.app' },
  slimsh: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/slimsh.mjs'] },
};
const manifest = JSON.parse(read('.claude-plugin/plugin.json'));
if (JSON.stringify(manifest.mcpServers) !== JSON.stringify(SERVERS)) problems.push('plugin.json mcpServers differ from the reviewed list');
if (manifest.hooks) problems.push('plugin.json declares inline hooks; only hooks/hooks.json is reviewed');
if (files.includes('.mcp.json') || files.includes('settings.json')) problems.push('a root .mcp.json or settings.json must not exist');
const HOOK = /^node "\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/(guard-destructive|guard-secrets|check-json|council-nudge|session-start)\.mjs"$/;
for (const group of Object.values(JSON.parse(read('hooks/hooks.json')).hooks).flat()) {
  for (const hook of group.hooks) if (hook.type !== 'command' || !HOOK.test(hook.command)) problems.push(`unreviewed hook: ${hook.command ?? hook.type}`);
}

for (const p of problems) console.log('FAIL', p);
console.log(problems.length ? `${problems.length} problem(s)` : `security check passed (${files.length} files)`);
process.exit(problems.length ? 1 : 0);
