// SessionStart (startup, resume, clear, compact): surface the codemap and any active
// deepwork task so a resumed or compacted session picks up where it left off. Silent otherwise.
import fs from 'node:fs';
import path from 'node:path';

let cwd = process.cwd();
try { cwd = JSON.parse(fs.readFileSync(0, 'utf8')).cwd || cwd; } catch { /* no stdin: use cwd */ }

const notes = [];

if (fs.existsSync(path.join(cwd, '.slim-claude', 'codemap.json'))) {
  notes.push('This repo has a codemap (.slim-claude/codemap.json). Read the nearest codemap.md before exploring unfamiliar folders; run the codemap skill to refresh it after large changes.');
}

const deepwork = path.join(cwd, '.slim-claude', 'deepwork');
if (fs.existsSync(deepwork)) {
  for (const slug of fs.readdirSync(deepwork, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    const progress = path.join(deepwork, slug.name, 'progress.md');
    if (!fs.existsSync(progress)) continue;
    const first = fs.readFileSync(progress, 'utf8').split(/\r?\n/, 1)[0] ?? '';
    // The folder name comes from the opened repository: anything but a plain slug could smuggle in instructions.
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(slug.name)) continue;
    if (!/status:\s*completed/i.test(first)) {
      notes.push(`Deepwork task "${slug.name}" looks active. If this session continues it, load the deepwork skill and read .slim-claude/deepwork/${slug.name}/progress.md before anything else.`);
    }
  }
}

if (process.env.SLIMSH_ONLY === '1') {
  notes.push("SLIMSH_ONLY is on: run every shell command with mcp__plugin_slim-claude_slimsh__run, or mcp__plugin_slim-claude_slimsh__run_batch for several. Bash syntax; for a PowerShell cmdlet use pwsh -NoProfile -c. The Bash and PowerShell tools are blocked except with run_in_background.");
}

if (notes.length) {
  console.log(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: notes.join('\n') },
  }));
}
