// Asks for confirmation (never denies) before hard-to-reverse shell commands.
// Covers Bash, PowerShell, and the optional slimsh MCP (run: cmd, run_batch: cmds).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PATTERNS = [
  [/\bgit\s+push\b[^|;&]*(--force\b|--force-with-lease\b|\s-f\b)/, 'force-push rewrites remote history'],
  [/\bgit\s+reset\s+--hard\b/, 'git reset --hard discards uncommitted work'],
  [/\bgit\s+clean\b[^|;&]*\s-[a-z]*f/, 'git clean -f deletes untracked files'],
  [/\bgit\s+worktree\s+remove\b/, 'removes a worktree'],
  [/\borca\s+worktree\s+rm\b/, 'removes an Orca worktree'],
  [/\brm\s+(-[a-zA-Z]*[rR][a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*[rR])[a-zA-Z]*\b/, 'recursive force delete'],
  [/\brm\b[^|;&\n]*(--recursive\b[^|;&\n]*--force\b|--force\b[^|;&\n]*--recursive\b)/, 'recursive force delete'],
  [/\bfind\b[^|;&\n]*\s-delete\b/, 'find -delete removes every match'],
  [/\bgit\s+push\b[^|;&\n]*\s\+[\w./-]/, 'a +ref push rewrites remote history'],
  [/\b(remove-item|ri|rm|rmdir|rd|del)\b[^|;&\n]*(\s-r(ecurse)?\b[^|;&\n]*\s-f(orce|o)?\b|\s-f(orce|o)?\b[^|;&\n]*\s-r(ecurse)?\b)/i, 'recursive force delete'],
  [/\b(rmdir|rd)\s+\/s\b/i, 'recursive directory delete'],
];

let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { process.exit(0); }
const ti = input.tool_input ?? {};

// Opt-in: SLIMSH_ONLY=1 sends shell work to slimsh. Background commands stay (slimsh has no background mode),
// and nothing is blocked when this platform has no slimsh binary to send it to.
const dist = path.join(process.env.CLAUDE_PLUGIN_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), 'dist');
const hasSlimsh = () => fs.existsSync(path.join(dist, `slimsh-${process.platform}-${process.platform === 'win32' ? 'x64.exe' : process.arch}`));
if (process.env.SLIMSH_ONLY === '1' && /^(Bash|PowerShell)$/.test(input.tool_name ?? '') && !ti.run_in_background && hasSlimsh()) {
  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: "slim-claude: SLIMSH_ONLY is on. Run this with mcp__plugin_slim-claude_slimsh__run (or mcp__plugin_slim-claude_slimsh__run_batch for several commands). Bash syntax; for a PowerShell cmdlet use: pwsh -NoProfile -c '...'.",
    },
  }));
  process.exit(0);
}

const command = [ti.command, ti.cmd, ...(Array.isArray(ti.cmds) ? ti.cmds : [])]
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
