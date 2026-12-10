// Tests slimsh over real stdio JSON-RPC, through the same launcher and dist/ binary users get.
// Usage: node hooks/test-shell.mjs   (after changing hooks/rust: node scripts/build-dist.mjs first)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { sourceHash } from '../scripts/build-dist.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const built = fs.readFileSync(path.join(here, '..', 'dist', 'source.sha256'), 'utf8').trim();

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slimsh-test-'));
const server = spawn(process.execPath, [path.join(here, 'slimsh.mjs')], { env: { ...process.env, CLAUDE_PROJECT_DIR: tmp }, stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = new Map();
readline.createInterface({ input: server.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
let seq = 0;
const rpc = (method, params) => new Promise((resolve, reject) => {
  const id = ++seq;
  const timer = setTimeout(() => reject(new Error(`no reply to ${method} ${JSON.stringify(params)}`)), 30000);
  waiting.set(id, (m) => { clearTimeout(timer); resolve(m); });
  server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
});
const call = async (name, args) => {
  const began = Date.now();
  const { result } = await rpc('tools/call', { name, arguments: args });
  return { text: result.content[0].text, error: result.isError, ms: Date.now() - began };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const check = (label, ok, detail = '') => { if (!ok) fail++; console.log(ok ? 'ok  ' : 'FAIL', label, ok ? '' : detail.slice(0, 300)); };

check('dist/ binary was built from the current source', built === sourceHash(), 'run: node scripts/build-dist.mjs');
const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
check('initialize names the server', init.result.serverInfo.name === 'slimsh');
const list = await rpc('tools/list', {});
check('tools are run and run_batch', list.result.tools.map((t) => t.name).join() === 'run,run_batch');

let r = await call('run', { cmd: 'echo hello' });
check('echo', !r.error && r.text.startsWith('hello') && /\[exit 0/.test(r.text), r.text);
r = await call('run', { cmd: 'exit 3' });
check('non-zero exit is an error', r.error && /\[exit 3/.test(r.text), r.text);
r = await call('run', { cmd: 'echo "a b" \'c|d\' \\$x; printf "%s" "q\\"uote"' });
check('quotes and metacharacters survive', r.text.includes('a b c|d $x') && r.text.includes('q"uote'), r.text);
r = await call('run', { cmd: 'echo out; echo err >&2' });
check('stderr is captured', r.text.includes('out') && r.text.includes('err'), r.text);
r = await call('run', { cmd: 'printf "x\\ny\\nz\\n" | grep y | wc -l' });
check('pipes and coreutils work', r.text.trim().startsWith('1'), r.text);
r = await call('run', { cmd: 'git --version' });
check('direct native command', !r.error && r.text.includes('git version'), r.text);
r = await call('run', { cmd: 'pwd' });
check('default cwd is the project dir', r.text.includes(path.basename(tmp)), r.text);
fs.mkdirSync(path.join(tmp, 'sub dir'));
r = await call('run', { cmd: 'pwd', cwd: path.join(tmp, 'sub dir') });
check('cwd with a space', r.text.includes('sub dir'), r.text);
if (process.platform === 'win32') {
  const posix = tmp.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replaceAll('\\', '/');
  r = await call('run', { cmd: 'pwd', cwd: posix });
  check('Git Bash style cwd', !r.error && r.text.includes(path.basename(tmp)), r.text);
}
r = await call('run', { cmd: 'echo hi', cwd: path.join(tmp, 'nope') });
check('bad cwd is a clean error', r.error && r.text.includes('cannot start'), r.text);

r = await call('run', { cmd: 'sleep 6 & echo done' });
check('background child does not stall the call', r.text.startsWith('done') && r.ms < 3000, `${r.ms}ms ${r.text}`);

const marker = path.join(tmp, 'survivor');
r = await call('run', { cmd: '(sleep 3; touch survivor) & wait', timeout_ms: 700 });
check('timeout returns an error quickly', r.error && r.text.includes('timed out') && r.ms < 2500, `${r.ms}ms ${r.text}`);
await sleep(3500);
check('timeout killed the child processes', !fs.existsSync(marker));

r = await call('run', { cmd: 'for i in $(seq 1 20000); do echo line-$i; done' });
check('long output is capped with head and tail', r.text.length < 18000 && r.text.includes('line-1\n') && r.text.includes('line-20000') && r.text.includes('bytes omitted'), String(r.text.length));
const spill = r.text.match(/full output: (.*?) \.\.\./)?.[1];
check('full output is kept on disk', !!spill && fs.statSync(spill).size > 100000, spill ?? 'no path');
if (spill) fs.rmSync(spill, { force: true });

r = await call('run_batch', { cmds: ['sleep 1; echo A', 'sleep 1; echo B', 'sleep 1; echo C', 'sleep 1; echo D'] });
check('batch runs in parallel', r.ms < 2800 && !r.error, `${r.ms}ms`);
check('batch keeps order and labels', r.text.indexOf('$ sleep 1; echo A') < r.text.indexOf('$ sleep 1; echo D') && /A[\s\S]*B[\s\S]*C[\s\S]*D/.test(r.text), r.text);
r = await call('run_batch', { cmds: ['echo ok', 'exit 2'] });
check('one failing job marks the batch', r.error && r.text.includes('[exit 2') && r.text.includes('ok'), r.text);

for (const [label, name, args] of [['empty cmd', 'run', { cmd: '  ' }], ['missing cmds', 'run_batch', {}], ['non-string cmd in batch', 'run_batch', { cmds: ['echo', 1] }], ['unknown tool', 'nope', {}]]) {
  r = await call(name, args);
  check(`rejects ${label}`, r.error && r.text.startsWith('slimsh:'), r.text);
}
server.stdin.write('not json\n');
r = await call('run', { cmd: 'echo alive' });
check('survives a garbage line', r.text.startsWith('alive'), r.text);

server.stdin.end();
await new Promise((res) => server.on('close', res));
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* a background sleep may still hold the folder */ }
console.log(fail ? `${fail} FAILED` : 'ALL PASSED');
process.exit(fail ? 1 : 0);
