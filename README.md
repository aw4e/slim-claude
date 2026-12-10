# slim-claude

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-white.svg">
    <img src="assets/logo.svg" alt="slim-claude logo" width="96" height="96">
  </picture>
</p>

An orchestrator that plans work and hands it to specialist subagents (search, architecture review,
UI, implementation, audits), plus skills and a few safety hooks, for Claude Code. Adapted from
[oh-my-opencode-slim](https://github.com/alvinunreal/oh-my-opencode-slim) (MIT).

> **Status: beta (v0.2.1).** Passes `claude plugin validate`; the hooks have automated tests (73 cases, plus 26 for slimsh) and a
> fresh-clone release gate. A live smoke suite (`scripts/smoke-live.mjs`, 36 real `claude -p` sessions on Windows)
> confirms that with the orchestrator as main agent every agent is dispatched, read-only agents stay read-only,
> the council runs 3 seats on 3 models plus a synthesis, and all skills load. Seven cases plant a known defect
> (SQL injection, swallowed error, untested branch, duplicated code, off-by-one, var/closure) and check the audit
> agents name it, plus one clean-code control; this measures recall on small cases, not general review quality. Not yet verified: interactive sessions, macOS and Linux. Issues welcome.

## Quick start

1. **Install**
   ```
   /plugin marketplace add aw4e/slim-claude
   /plugin install slim-claude@slim-claude
   ```
   To try it from a local checkout instead: `claude --plugin-dir <path-to-this-folder>`.
2. **Start with the orchestrator.** A plugin cannot make an agent the default, so either launch with it:
   ```
   claude --agent slim-claude:orchestrator
   ```
   or set it once in your own `~/.claude/settings.json` (or a project's `.claude/settings.json`):
   ```json
   { "agent": "slim-claude:orchestrator" }
   ```
   Without this step the plugin still adds its agents and skills, but nothing delegates for you.
3. **Try it.** Ask for something with a few parts, for example: *"Find where auth is handled, then have
   someone review the design and implement the fix."* The orchestrator should dispatch `explorer`,
   `oracle`, and `fixer` as subagents. Run `/agents` to see everything the plugin added, and
   `/slim-claude:council <question>` for a multi-model second opinion.
4. **Keep costs in check.** `/slim-claude:preset` switches the model tier (`cheap`, `balanced`, `max`).

Nothing else is required. Obsidian, Orca, `rtk`, and a debugger backend are optional and skipped when absent.

## What's inside

| Agent | Model | Job |
|---|---|---|
| orchestrator | session model | plans, delegates, verifies (run it as the main agent) |
| explorer | haiku | read-only codebase search and docs research (uses `context7`, `gh_grep`) |
| oracle | opus | architecture, hard debugging, review (read-only) |
| designer | sonnet | UI/UX design and implementation |
| fixer | sonnet | bounded implementation |
| observer | sonnet | images, PDFs, screenshots, diagrams |
| councillor / council | per seat / opus | multi-model consensus (see the `council` skill) |
| janitor, paladin | session model | read-only audits: maintainability, security |
| arbiter, hunter, proctor | session model | review merge-readiness, error paths, test gaps; they have a shell, so "do not edit" is a rule, not a sandbox |
| validator, debugger, documenter, chronicler | session model | run tests/builds, live debugging (needs a debugger MCP), docs |

Skills (invoke as `/slim-claude:<name>`): `deepwork` (multi-phase heavy builds), `interview` (spec Q&A),
`council`, `worktrees` (isolated git lanes, Orca-aware), `codemap` (repo map), `clonedeps` (dependency source),
`simplify`, `verification-planning`, `step-back`, `deanchor`, `ai-estimates`, `reflect`, `obsidian`
(optional), `preset`, `slim-claude` (configure this plugin). Project state lives in `.slim-claude/`.

Optional extras not loaded by default (reverse-engineering agents) are in [`extras/`](extras/README.md).

## Cost

Every subagent is a separate model session with its own context, so delegating costs more than doing a small task
yourself. Measured in the live suite on tiny tasks (orchestrator on the session model): one delegated task about
$0.06-0.16, a council run about $0.18-0.23 (three seats plus a synthesis, one on opus). Real tasks on real
projects will cost more and scale with how much code the agents read. Ways to stay in control:

- Skip the orchestrator for small edits; start a plain session instead.
- `/slim-claude:preset` with `cheap` moves search and chores to haiku and sonnet.
- Use `council` and `oracle` (opus) only for decisions that deserve it.
- Watch usage in your first sessions before pointing it at a large project.

## slimsh (bundled shell server)

The plugin ships **slimsh**, a small MCP server written in Rust, with two tools: `run` (one command) and `run_batch`
(independent commands in parallel, in one tool call). It starts with the plugin; there is nothing to build or register.

- **It runs whatever command it is given and is not a sandbox.** Claude Code asks permission for it as an MCP tool, and
  your `Bash(...)` allow and deny rules do not apply to it. Choosing "always allow" lets the model run any command, and in `bypassPermissions` mode there is no prompt at all.
  The slim-claude destructive-command guard does cover it. To turn it off: `/mcp`, then disable `slimsh`.
- Plain calls to native tools (`git`, `node`, `cargo`, `python`, `rg`, `gh`, ...) start without a shell; anything else
  runs in bash (Git Bash on Windows; set `SLIMSH_BASH` to override).
- Output goes to a temp file, so a background child cannot stall a call. A timeout kills the process tree. Long output
  returns head and tail, with the full file path.
- Measured on one Windows machine, per call: `git --version` 34 ms direct, 50 ms through bash; a new `pwsh` about
  250 ms. Eight `git` calls take 61 ms in one `run_batch` against 273 ms one after another. Against a bash-based tool the
  per-command gain is small; the larger saving is that a batch is one model turn instead of eight.
- No persistent session: `cd` and variables do not carry over between calls. No interactive input.
- **Send everything to slimsh (opt-in).** Set `"env": { "SLIMSH_ONLY": "1" }` in your `settings.json`: the Bash and
  PowerShell tools are then denied (except background commands) and the model is told to use slimsh. This applies to
  every session and every plugin on that machine, and your `Bash(...)` permission rules stop mattering.

**The binary.** `dist/` holds the prebuilt file, **Windows x64 only for now**; the source is [`hooks/rust`](hooks/rust). Checksums are in
`dist/SHA256SUMS`. To avoid trusting a prebuilt file, build it yourself: `node scripts/build-dist.mjs` (needs Rust).
On a platform with no file in `dist/`, slimsh shows as failed in `/mcp` and everything else works. On Windows, an
update cannot replace the file while a session is using it; close Claude Code first.

The idea comes from [fastsh](https://github.com/QwinkleTee/fastsh); slimsh is written from scratch and shares no code.

## Hooks

All local; nothing is sent anywhere. The guards ask for confirmation; they never deny.

- `SessionStart`: points the session at `.slim-claude/codemap.json` and any active deepwork task, so resume and compaction keep context.
- `UserPromptSubmit`: once per session, nudges toward the `council` skill when the prompt asks for consensus or a second opinion.
- `PreToolUse` Bash, PowerShell, slimsh: confirms force-push, `git reset --hard`, `git clean -f`, recursive force deletes (`rm -rf`, `Remove-Item -Recurse -Force`, `rmdir /s`), and worktree removal.
- `PreToolUse` Write/Edit: confirms writes to `.env*` (except `.example`), `*.pem`, `*.key`, SSH keys, or content that looks like a cloud/GitHub/Anthropic/Slack key or private key block.
- `PostToolUse` Write/Edit: after a `.json` edit, reports a parse error back to the model.

Hooks run on Node by default (about 50 ms per call). An optional Rust port starts in about 7-9 ms; build it per machine:

```
cd hooks/rust && cargo build --release
node hooks/use-rust.mjs on      # off | status
node hooks/test.mjs --rust      # parity check against the Node hooks
```

The binary is git-ignored, so other users and OSes keep the Node default. A plugin update restores Node; re-run `on`.

## Customize

Edit the `model:` line in any `agents/*.md`. Subagents can only use Claude models (`opus`, `sonnet`,
`haiku`, or a full model ID). Add an agent by dropping a `.md` in `agents/` and a routing line in
`agents/orchestrator.md`. The council roster is the table in `skills/council/SKILL.md`. Durable
overrides go in `~/.claude/agents/` or `.claude/agents/` so plugin updates do not erase them.

## Development

Release notes: [`CHANGELOG.md`](CHANGELOG.md). Security notes: [`SECURITY.md`](SECURITY.md).

Before a release, run all three:

```
claude plugin validate .
node hooks/test.mjs                    # add --rust for the Rust hooks
node scripts/build-dist.mjs            # after changing hooks/rust: rebuild dist/ for this platform
node hooks/test-shell.mjs              # slimsh, through the shipped launcher and binary
node scripts/security-check.mjs        # hidden characters, planted files, checksums, reviewed servers and hooks
gh workflow run binaries               # build and commit dist/ for every platform
node scripts/check-fresh-clone.mjs     # clones origin as a Windows user would (autocrlf=true) and re-validates
node scripts/smoke-live.mjs            # live: real claude -p sessions per agent/skill; costs money (~$2-3 in total)
```

## Not ported from oh-my-opencode-slim

- Mixing non-Claude providers per agent, presets with fallback chains (needs a proxy).
- tmux panes, TUI sidebar, interview browser dashboard, companion app, ast-grep tools.
- OpenCode-specific hooks (apply-patch rewrite, foreground fallback, cache monitor, tool-loop guard).

## Credits and license

MIT. Built on oh-my-opencode-slim and community agents from the oh-my-opencode marketplace, with
`hunter` and `proctor` derived from Archon. Upstream copyright notices are retained in
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). Some orchestrator rules are adapted from [lil-slim](https://github.com/Hytam-Tech/lil-slim). Not affiliated with or endorsed by those projects.

## Privacy

The bundled MCP servers (`context7`, `gh_grep`) are remote: library and code-search queries made by you
or the agents are sent to mcp.context7.com and mcp.grep.app. Disable either one in `/mcp`. The
hooks and the slimsh shell server run locally and send nothing (commands you run through slimsh do whatever those commands do). Full statement: [`PRIVACY.md`](PRIVACY.md).
