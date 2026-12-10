# Changelog

## 0.2.1 (beta)

Security release. Update if you installed 0.2.0 or earlier.

**Fixed**
- A folder name under `.slim-claude/deepwork/` in an opened repository was copied into session context, so a hostile repository could inject instructions just by being opened.
- slimsh could pick up a `bash.exe` planted in a parent folder, and wrote command output to guessable temp files (relevant on shared Linux/macOS machines).
- The destructive-command guard missed `rm -Rf`, `rm --recursive --force`, `find -delete`, and `git push origin +branch`.
- `serde_json` updated to 1.0.157 (RUSTSEC-2026-0649, -0650, -0659).
- `arbiter`, `hunter`, and `proctor` were described as read-only; they have a shell.

**Added**
- `SECURITY.md`, `scripts/security-check.mjs`, and a CI check that rejects pull requests changing `dist/`.
- Opt-in `SLIMSH_ONLY=1`: send all shell commands through slimsh.

**Platform:** the prebuilt slimsh binary is still Windows x64 only.

## 0.2.0 (beta)

**Fixed**
- The orchestrator now carries the basics it lost: running with `--agent` replaces the default Claude Code system prompt, so reading before editing, parallel tool calls, verification, and confirmation before destructive actions had no instruction.
- The destructive-command guard only matched the Bash tool. It now covers PowerShell too, including `Remove-Item -Recurse -Force` and `rmdir /s`.

**Added**
- slimsh: a bundled MCP shell server written in Rust, with `run` and parallel `run_batch`, shipped prebuilt in `dist/`. It starts with the plugin and runs any command it is given (not a sandbox). The guard covers it, shell agents may use it, `explorer` cannot.
- Orchestrator: effort scales with task size; a failing lane gets at most 3 rounds, then oracle, then a report; hedged claims ("should", "probably") must be backed by command output. Adapted from [lil-slim](https://github.com/Hytam-Tech/lil-slim).
- `oracle` runs at high reasoning effort.

**Platform**
- The prebuilt slimsh binary is Windows x64 only in this release. On macOS and Linux everything else works; slimsh shows as failed in `/mcp` unless you build it with `node scripts/build-dist.mjs` (needs Rust).

**Verified (Windows)**
- `claude plugin validate`, 52 hook tests (Node and Rust), 25 slimsh protocol tests through the shipped binary, a fresh-clone gate, 36 live `claude -p` sessions, and live checks that slimsh runs batches, is stopped by the guard on `git reset --hard`, and is unavailable to `explorer`.

**Not verified**
- macOS, Linux, long interactive sessions, large projects. The CI workflow for other platforms has not been run.

**Known limits**
- slimsh runs any command it is given and is not a sandbox. Your `Bash(...)` permission rules do not apply to it, and in `bypassPermissions` mode there is no prompt.

## 0.1.0 (beta)

First public release. Adapted from [oh-my-opencode-slim](https://github.com/alvinunreal/oh-my-opencode-slim) (MIT).

**Added**
- Orchestrator plus specialist subagents: explorer, oracle, designer, fixer, observer, council/councillor, and nine audit and utility agents (janitor, paladin, arbiter, hunter, proctor, validator, debugger, documenter, chronicler).
- 14 skills (deepwork, interview, council, worktrees, codemap, clonedeps, simplify, verification-planning, step-back, deanchor, ai-estimates, reflect, obsidian, preset) and a configuration skill.
- Hooks: codemap and deepwork pointers at session start, council nudge, confirmation before destructive shell commands and secret writes, JSON check after edits. Optional Rust build of the hooks.
- Optional agents in `extras/` (reverse engineering).
- Logo and plugin icon.

**Verified**
- `claude plugin validate`, 41 hook tests, a fresh-clone gate (Windows checkout settings), and 36 live `claude -p` sessions (every agent dispatched, read-only agents stay read-only, council runs 3 seats on 3 models, all skills load, audit agents find planted defects).

**Not verified**
- Interactive sessions, macOS, Linux, large projects and long conversations. The live suite checks wiring and small cases, not general quality.

**Known limits**
- The orchestrator is not the default agent; start it with `claude --agent slim-claude:orchestrator` or set `"agent"` in your own settings.
- No mixing of non-Claude model providers per agent, no tmux panes (see README, "Not ported").
- No trademark search was done for the logo.
