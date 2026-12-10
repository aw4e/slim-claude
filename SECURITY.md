# Security

## Reporting

Open a private report under the repository's **Security** tab if available. If it is not, open an issue that says only
that you have a security report, without details, and wait for a private contact.

## What this plugin can do on your machine

- **slimsh runs any command the model sends.** It is not a sandbox, your `Bash(...)` permission rules do not apply to
  it, and in `bypassPermissions` mode nothing prompts you. Disable it in `/mcp` if you do not want that.
- **Hooks are Node scripts** that run on your tool calls and prompts.
- **Two remote MCP servers** (`context7`, `gh_grep`) return text from the internet. Treat their output as untrusted: it
  can contain instructions aimed at the model.

## What is not a security boundary

- The destructive-command and secret guards match common spellings. They catch mistakes, not an adversary: a command
  can be written in many ways that no pattern list covers.
- "Review-only" agents with a shell follow a rule in their prompt; nothing stops a shell command from writing.

## Checking what you install

- `dist/` holds a prebuilt binary. Checksums are in `dist/SHA256SUMS`, the source is in `hooks/rust`. To avoid trusting
  it, build your own: `node scripts/build-dist.mjs`.
- `node scripts/security-check.mjs` checks for hidden characters, unexpected binaries, files planted in `dist/`, and any
  change to the commands or servers the plugin starts on its own.
