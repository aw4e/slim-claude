//! `slim-hook mcp`: slimsh, a small MCP stdio server that runs shell commands.
//! Tools: run {cmd, cwd?, timeout_ms?} and run_batch {cmds, cwd?, timeout_ms?} (parallel).
//! - A plain call to a known native tool (`git status`) is spawned directly; everything else goes to bash.
//! - Output goes to a temp file, not a pipe, so a background child that keeps the handle open cannot stall a call.
//! - A timeout kills the whole process tree.
//! This runs any command the model sends. It is not a sandbox.

use serde_json::{json, Value};
use std::fs::{self, File};
use std::io::{BufRead, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use std::{env, thread};

const DIRECT: [&str; 10] = ["git", "node", "cargo", "rustc", "python", "rg", "gh", "go", "bun", "deno"];
const MAX_JOBS: usize = 32;
const PARALLEL: usize = 8;
const RUN_CAP: u64 = 16_000;
const BATCH_CAP: u64 = 24_000;

/// argv for a command that needs no shell, so we can skip starting one.
fn direct_argv(cmd: &str) -> Option<Vec<&str>> {
    if cmd.contains(|c: char| "|&;<>()$`\\\"'*?[]{}~#!\n\r".contains(c)) {
        return None;
    }
    let argv: Vec<&str> = cmd.split_whitespace().collect();
    // bash would translate /c/... paths for native programs; spawning directly would not.
    if argv.iter().any(|a| a.starts_with('/') || a.contains("=/")) {
        return None;
    }
    DIRECT.contains(argv.first()?).then_some(argv)
}

/// The Git for Windows root that owns a PATH entry holding git.exe (`cmd`, `bin`, or `<flavour>/bin`).
/// Never walk further up: a bash.exe planted higher on the drive must not win.
fn git_root(dir: &Path) -> Option<PathBuf> {
    let named = |p: &Path, names: &[&str]| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| names.iter().any(|x| n.eq_ignore_ascii_case(x)));
    if !named(dir, &["cmd", "bin"]) {
        return None;
    }
    let mut root = dir.parent()?;
    if named(root, &["mingw64", "mingw32", "ucrt64", "clangarm64", "usr"]) {
        root = root.parent()?;
    }
    root.join("cmd").join("git.exe").is_file().then(|| root.to_path_buf())
}

fn find_bash() -> PathBuf {
    for var in ["SLIMSH_BASH", "CLAUDE_CODE_GIT_BASH_PATH"] {
        if let Some(p) = env::var_os(var) {
            return p.into();
        }
    }
    if !cfg!(windows) {
        return "bash".into();
    }
    // Never bare "bash": on Windows that can be WSL's System32\bash.exe.
    let from_path = env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|dir| dir.join("git.exe").is_file())
        .filter_map(|dir| git_root(&dir))
        .collect::<Vec<_>>();
    let installed = [("LOCALAPPDATA", r"Programs\Git"), ("USERPROFILE", r"scoop\apps\git\current")]
        .iter()
        .filter_map(|(var, tail)| env::var_os(var).map(|base| PathBuf::from(base).join(tail)));
    from_path
        .into_iter()
        .chain(std::iter::once(PathBuf::from(r"C:\Program Files\Git")))
        .chain(installed)
        .map(|root| root.join("usr").join("bin").join("bash.exe"))
        .find(|bash| bash.is_file())
        .unwrap_or_else(|| r"C:\Program Files\Git\usr\bin\bash.exe".into())
}

fn shell_command(cmd: &str) -> Command {
    let bash = find_bash();
    let mut c = Command::new(&bash);
    // The command travels in an env var so Windows argument quoting never rewrites it.
    c.args(["-c", r#"c=$SLIMSH_CMD; unset SLIMSH_CMD; eval "$c""#]).env("SLIMSH_CMD", cmd);
    // usr/bin/bash starts without coreutils on PATH; put its own folder first.
    if let (true, Some(bin)) = (cfg!(windows), bash.parent()) {
        let rest = env::var_os("PATH").unwrap_or_default();
        if let Ok(path) = env::join_paths(std::iter::once(bin.to_path_buf()).chain(env::split_paths(&rest))) {
            c.env("PATH", path);
        }
    }
    c
}

/// `/c/work` (Git Bash style) to `c:/work` on Windows; anything else unchanged.
fn native_path(p: &str) -> String {
    let b = p.as_bytes();
    if cfg!(windows) && b.len() >= 2 && b[0] == b'/' && b[1].is_ascii_alphabetic() && (b.len() == 2 || b[2] == b'/') {
        return format!("{}:/{}", b[1] as char, p.get(3..).unwrap_or(""));
    }
    p.to_string()
}

fn start(mut c: Command, cwd: &str, out: &File) -> std::io::Result<Child> {
    c.current_dir(cwd).stdin(Stdio::null()).stdout(out.try_clone()?).stderr(out.try_clone()?);
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut c, 0);
    c.spawn()
}

fn kill_tree(child: &mut Child) {
    let pid = child.id().to_string();
    let mut killer = if cfg!(windows) {
        // Full path: a bare name is searched next to our own exe first.
        let system = env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        let mut k = Command::new(format!(r"{system}\System32\taskkill.exe"));
        k.args(["/T", "/F", "/PID", &pid]);
        k
    } else {
        let mut k = Command::new("kill");
        k.args(["-KILL", "--", &format!("-{pid}")]);
        k
    };
    let _ = killer.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    let _ = child.kill();
    let _ = child.wait();
}

/// Whole output, or head and tail with the full file kept for later reading.
fn read_capped(path: &Path, cap: u64) -> String {
    let Ok(mut f) = File::open(path) else { return String::new() };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let mut chunk = |from: u64, n: u64| {
        let mut buf = Vec::new();
        let _ = f.seek(SeekFrom::Start(from));
        let _ = (&mut f).take(n).read_to_end(&mut buf);
        String::from_utf8_lossy(&buf).into_owned()
    };
    if len <= cap {
        let all = chunk(0, cap);
        let _ = fs::remove_file(path);
        return all;
    }
    let half = cap / 2;
    format!("{}\n[... {} bytes omitted; full output: {} ...]\n{}", chunk(0, half), len - 2 * half, path.display(), chunk(len - half, half))
}

/// A folder only this process (and this user) can use. `create` fails if the name already exists.
fn out_dir() -> std::io::Result<&'static Path> {
    static DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    if let Some(dir) = DIR.get() {
        return Ok(dir);
    }
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let dir = env::temp_dir().join(format!("slimsh-{}-{nanos:x}", std::process::id()));
    #[allow(unused_mut)]
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(&dir)?;
    Ok(DIR.get_or_init(|| dir))
}

/// Runs one command. Returns (report text, succeeded).
fn exec(cmd: &str, cwd: &str, timeout: Duration, cap: u64) -> (String, bool) {
    static SEQ: AtomicUsize = AtomicUsize::new(0);
    let created = out_dir().and_then(|dir| {
        let path = dir.join(format!("{}.log", SEQ.fetch_add(1, Ordering::Relaxed)));
        File::options().write(true).create_new(true).open(&path).map(|file| (path, file))
    });
    let (path, out) = match created {
        Ok(pair) => pair,
        Err(e) => return (format!("slimsh: cannot create output file: {e}"), false),
    };
    let began = Instant::now();
    let direct = direct_argv(cmd).and_then(|argv| {
        let mut c = Command::new(argv[0]);
        c.args(&argv[1..]);
        start(c, cwd, &out).ok()
    });
    let mut child = match direct.map_or_else(|| start(shell_command(cmd), cwd, &out), Ok) {
        Ok(c) => c,
        Err(e) => {
            let _ = fs::remove_file(&path);
            return (format!("slimsh: cannot start in {cwd}: {e}"), false);
        }
    };
    let mut pause = Duration::from_millis(1);
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if began.elapsed() < timeout => {
                thread::sleep(pause);
                pause = (pause * 2).min(Duration::from_millis(15));
            }
            _ => {
                kill_tree(&mut child);
                break None;
            }
        }
    };
    let ms = began.elapsed().as_millis();
    let body = read_capped(&path, cap);
    match status {
        Some(s) => {
            let code = s.code().map_or("signal".into(), |c| c.to_string());
            (format!("{}\n[exit {code}, {ms} ms]", body.trim_end()), s.success())
        }
        None => (format!("{}\n[timed out after {ms} ms; process tree killed]", body.trim_end()), false),
    }
}

fn call(name: &str, args: &Value) -> (String, bool) {
    let cwd = args["cwd"]
        .as_str()
        .map(native_path)
        .or_else(|| env::var("CLAUDE_PROJECT_DIR").ok())
        .unwrap_or_else(|| ".".into());
    let timeout = Duration::from_millis(args["timeout_ms"].as_u64().unwrap_or(120_000).clamp(100, 600_000));
    match name {
        "run" => match args["cmd"].as_str().filter(|c| !c.trim().is_empty()) {
            Some(cmd) => exec(cmd, &cwd, timeout, RUN_CAP),
            None => ("slimsh: `cmd` must be a non-empty string".into(), false),
        },
        "run_batch" => {
            let cmds: Option<Vec<&str>> = args["cmds"].as_array().and_then(|a| a.iter().map(Value::as_str).collect());
            let Some(cmds) = cmds.filter(|c| !c.is_empty() && c.len() <= MAX_JOBS) else {
                return (format!("slimsh: `cmds` must be an array of 1-{MAX_JOBS} strings"), false);
            };
            let cap = (BATCH_CAP / cmds.len() as u64).clamp(2_000, RUN_CAP);
            let mut report = String::new();
            let mut ok = true;
            for group in cmds.chunks(PARALLEL) {
                thread::scope(|s| {
                    let jobs: Vec<_> = group.iter().map(|cmd| (cmd, s.spawn(|| exec(cmd, &cwd, timeout, cap)))).collect();
                    for (cmd, job) in jobs {
                        let (text, good) = job.join().unwrap_or_else(|_| ("slimsh: job crashed".into(), false));
                        ok &= good;
                        report.push_str(&format!("$ {cmd}\n{}\n\n", text.trim_start_matches('\n')));
                    }
                });
            }
            (report.trim_end().to_string(), ok)
        }
        _ => (format!("slimsh: unknown tool {name}"), false),
    }
}

fn tools() -> Value {
    let common = |mut props: Value, required: &str| {
        props["cwd"] = json!({"type": "string", "description": "Working directory; default is the project root. `cd` does not persist between calls."});
        props["timeout_ms"] = json!({"type": "integer", "description": "Default 120000, max 600000"});
        json!({"type": "object", "properties": props, "required": [required]})
    };
    let tool = |name: &str, description: &str, schema: Value| {
        json!({"name": name, "description": description, "inputSchema": schema,
               "annotations": {"destructiveHint": true}, "_meta": {"anthropic/alwaysLoad": true}})
    };
    json!([
        tool("run", "Run one shell command (bash syntax). Output is stdout and stderr together, then the exit code.",
             common(json!({"cmd": {"type": "string"}}), "cmd")),
        tool("run_batch", "Run independent shell commands in parallel in one call. Prefer this over several separate calls. Not for commands that depend on each other: chain those with && inside one cmd.",
             common(json!({"cmds": {"type": "array", "items": {"type": "string"}, "maxItems": MAX_JOBS}}), "cmds")),
    ])
}

pub fn serve() {
    let stdout = Arc::new(Mutex::new(std::io::stdout()));
    let send = |out: &Mutex<std::io::Stdout>, msg: Value| {
        if let Ok(mut o) = out.lock() {
            let _ = writeln!(o, "{msg}");
            let _ = o.flush();
        }
    };
    let mut running = Vec::new();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(id) = msg.get("id").cloned() else { continue }; // notification
        let reply = |result: Value| json!({"jsonrpc": "2.0", "id": id, "result": result});
        match msg["method"].as_str().unwrap_or("") {
            "initialize" => send(&stdout, reply(json!({
                "protocolVersion": msg["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "slimsh", "version": env!("CARGO_PKG_VERSION")}
            }))),
            "ping" => send(&stdout, reply(json!({}))),
            "tools/list" => send(&stdout, reply(json!({"tools": tools()}))),
            "tools/call" => {
                // One thread per call, so a slow command does not block the next request.
                let out = Arc::clone(&stdout);
                running.push(thread::spawn(move || {
                    let (text, ok) = call(msg["params"]["name"].as_str().unwrap_or(""), &msg["params"]["arguments"]);
                    send(&out, json!({"jsonrpc": "2.0", "id": msg["id"], "result": {"content": [{"type": "text", "text": text}], "isError": !ok}}));
                }));
                running.retain(|t| !t.is_finished());
            }
            _ => send(&stdout, json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "method not found"}})),
        }
    }
    for t in running {
        let _ = t.join();
    }
    // Only succeeds when no long output was kept.
    if let Ok(dir) = out_dir() {
        let _ = fs::remove_dir(dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_native_calls_skip_the_shell() {
        assert_eq!(direct_argv("git log --oneline -3"), Some(vec!["git", "log", "--oneline", "-3"]));
        for needs_shell in ["ls -la", "git status | wc -l", "git commit -m \"a b\"", "node a.js && echo", "cargo build > log", "node /c/x.js", "git --git-dir=/c/r status", "rg a\\.b", "A=1 git status", "git add *.rs", ""] {
            assert_eq!(direct_argv(needs_shell), None, "{needs_shell}");
        }
    }

    #[test]
    fn only_a_git_install_supplies_bash() {
        let base = env::temp_dir().join(format!("slimsh-root-{}", std::process::id()));
        let git = base.join("Git");
        for dir in ["Git/cmd", "Git/ucrt64/bin", "planted/shims", "planted/usr/bin", "other/bin"] {
            fs::create_dir_all(base.join(dir)).unwrap();
        }
        fs::write(git.join("cmd/git.exe"), "").unwrap();
        assert_eq!(git_root(&git.join("cmd")), Some(git.clone()));
        assert_eq!(git_root(&git.join("ucrt64").join("bin")), Some(git.clone()));
        assert_eq!(git_root(&base.join("planted").join("shims")), None);
        assert_eq!(git_root(&base.join("other").join("bin")), None);
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn msys_paths_become_native_on_windows_only() {
        let want = if cfg!(windows) { "c:/work/x" } else { "/c/work/x" };
        assert_eq!(native_path("/c/work/x"), want);
        assert_eq!(native_path("/usr/local"), "/usr/local");
        assert_eq!(native_path("D:\\a"), "D:\\a");
    }
}
