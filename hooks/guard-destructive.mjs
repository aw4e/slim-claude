// Asks for confirmation (never denies) before hard-to-reverse shell commands.
// Covers Bash, PowerShell, and the optional fastsh MCP (run: cmd, run_batch: cmds/jobs, session: cmd/input).
import fs from 'node:fs';

const PATTERNS = [
  [/\bgit\s+push\b[^|;&]*(--force\b|--force-with-lease\b|\s-f\b)/, 'force-push rewrites remote history'],
  [/\bgit\s+reset\s+--hard\b/, 'git reset --hard discards uncommitted work'],
  [/\bgit\s+clean\b[^|;&]*\s-[a-z]*f/, 'git clean -f deletes untracked files'],
  [/\bgit\s+worktree\s+remove\b/, 'removes a worktree'],
  [/\borca\s+worktree\s+rm\b/, 'removes an Orca worktree'],
  [/\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\b/, 'recursive force delete'],
  [/\b(remove-item|ri|rm|rmdir|rd|del)\b[^|;&\n]*(\s-r(ecurse)?\b[^|;&\n]*\s-f(orce|o)?\b|\s-f(orce|o)?\b[^|;&\n]*\s-r(ecurse)?\b)/i, 'recursive force delete'],
  [/\b(rmdir|rd)\s+\/s\b/i, 'recursive directory delete'],
];

let ti = {};
try { ti = JSON.parse(fs.readFileSync(0, 'utf8')).tool_input ?? {}; } catch { process.exit(0); }
const jobs = Array.isArray(ti.jobs) ? ti.jobs.map((j) => j?.cmd) : [];
const command = [ti.command, ti.cmd, ti.input, ...(Array.isArray(ti.cmds) ? ti.cmds : []), ...jobs]
  .filter((c) => typeof c === 'string').join('\n');

const hit = PATTERNS.find(([re]) => re.test(command));
if (hit) {
  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: `slim-claude guard: ${hit[1]}. Confirm before running.`,
    },
  }));
}
