//! The Python learner-loop gate: prove the python pack's commands against the real sandbox.
//!
//!     cargo run --example python_loop        (npm run verify:python)
//!
//! The rust-book pack has `learner_loop`; this is its counterpart for the python pack. Every step runs
//! the pack's declared command (manifest `toolchain.commands`) through `toolchain_sandbox_invocation` +
//! `run_sandboxed_command_with`, the functions the terminal uses, with the pack's bundled interpreter,
//! on the learner's workspace at the end of an act. Every command runs under the limits the MANIFEST declares for it
//! (`toolchain.commands[*].limits`, clamped and defaulted as the app does), not limits of the gate's own, so a lesson
//! that needs more than its command declares fails here, as it would in a learner's terminal. What this proves, that
//! no unit test did:
//!
//!   0. every earlier act's finished workspace passes its own tests in the sandbox (the floor's threads, the servers,
//!      the SQL store), the files laid down as the app lays them when the act's last lesson opens
//!   1. the course's last programs (its last act's finished files) load in the sandbox, and one runs bare and prints
//!   2. `python -m unittest` finds the `gates` package and writes one `... ok` line per test, then `OK`,
//!      on stderr: the lines the `test` command's `stdout_artifacts` and `success_pattern` read
//!   3. a program that fails its tests REALLY reports failure (the lessons' read_error steps have a signal)
//!
//! The workspace is the learner's at the course's last lesson, read from the pack rather than named here, because the
//! course's end moves as the rebuild brings each act back (2026-10-25): a standalone act ends on one lesson's file and
//! test, a building act on the whole program and every test still live.
//!   4. `python -m py_compile` separates a broken file from a fixed one
//!      A virtual environment that copies the interpreter (the packaging lesson's learner may write that) fits the
//!      run command's file limit.
//!   5. a program reading stdin gets EOF at once (no hang), and no `__pycache__` is written
//!   6. when the pack ships a code map: `codemap index` and `codemap where` answer from the sandbox, through the
//!      terminal's own path (the command's env puts the map on its PYTHONPATH), `codemap timeline` records a call's
//!      certainty change after a patch elsewhere (what Session changes lists), and a learner's program still
//!      cannot import jedi
//!   7. when the pack declares the jmdebug debugger: a real stepping session in the sandbox, driven over the run's
//!      own pipe as the app drives it (a breakpoint in a function, its locals, a watched expression, a conditional
//!      breakpoint, typed input still reaching the program); `debug --postmortem` keeps a crash's values and the
//!      lines that never ran; a learner's program cannot import jmdebug
//!   8. when the pack declares Ruff and Pyrefly: each runs from the toolchain in the sandbox with the pack's settings,
//!      finds what it should, passes clean code, and leaves no settings in the workspace
//!
//! Exits non-zero on the first failure. Needs the python pack placed (npm run pack:place).
use std::path::{Path, PathBuf};

use app_lib::{
    execution::{interactive, prepare_toolchain_run, run_toolchain_in, toolchain_sandbox_invocation_net},
    PreparedRun,
    sandbox::run_sandboxed_command_with,
    toolchain::{get_target_triple, resolve_toolchain_in_roots, CommandLimits, Toolchain},
};

/// The most output the gate keeps of a run that declares no `output_kb`: the app's own default for a command.
const MAX_OUT: usize = 50 * 1024;
/// Step 1's wall-clock budget: long enough to load a program and reach its first line of output, short enough that a
/// server, which runs until stopped, does not hold the gate for a minute. Every other limit is the command's own.
const STARTUP_WALL_SECS: u64 = 10;

/// The CPU seconds every child this process has waited for has used so far (zero where the platform has no rusage).
fn children_cpu_secs() -> f64 {
    #[cfg(unix)]
    {
        // SAFETY: getrusage fills one stack struct and reads nothing else.
        let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
        if unsafe { libc::getrusage(libc::RUSAGE_CHILDREN, &mut usage) } == 0 {
            let secs = |t: libc::timeval| t.tv_sec as f64 + t.tv_usec as f64 / 1e6;
            return secs(usage.ru_utime) + secs(usage.ru_stime);
        }
    }
    0.0
}

fn manifest_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

struct Loop {
    ws: PathBuf,
    /// The last act's finished programs, workspace paths: what step 1 runs and step 3 breaks.
    programs: Vec<String>,
    python: PathBuf,
    root: PathBuf,
    spec: Toolchain,
}

struct Ran {
    success: bool,
    stdout: String,
    stderr: String,
}

impl Loop {
    /// Run the pack's command `name` as the learner would type it, with `extra` after it.
    fn run(&self, name: &str, extra: &[&str]) -> Result<Ran, String> {
        self.run_with(name, extra, None)
    }

    /// Run the pack's command `name` under the budget the manifest declares for it (`toolchain.commands[*].limits`),
    /// clamped and defaulted exactly as the app does: a gate that ran under limits of its own would pass what the
    /// learner's terminal refuses. `wall_secs` replaces only the declared wall clock (step 1's short startup).
    fn run_with(&self, name: &str, extra: &[&str], wall_secs: Option<u64>) -> Result<Ran, String> {
        let cmd_spec = self.spec.commands.iter().find(|c| c.name == name).ok_or(format!("no `{name}` command"))?;
        let mut limits = CommandLimits::resource_limits_for(&self.spec, cmd_spec.limits.as_ref());
        if let Some(wall) = wall_secs {
            limits.wall_secs = wall;
        }
        let limits = &limits;
        let max_out = CommandLimits::output_bytes_from_declared(cmd_spec.limits.as_ref(), MAX_OUT);
        let mut argv: Vec<String> = cmd_spec.argv.clone();
        argv.extend(extra.iter().map(|s| s.to_string()));
        // The command's own loopback declaration, as the terminal applies it: Act IV's tests serve and call.
        let cmd = toolchain_sandbox_invocation_net(&self.ws, &self.python, Some(&self.root), &self.spec, &argv, limits, None, None, cmd_spec.loopback);
        let (before, started) = (children_cpu_secs(), std::time::Instant::now());
        let out = run_sandboxed_command_with(cmd, limits, max_out)?;
        // What the declared budget is measured against: the command's wall clock and the CPU its processes used, each
        // against its limit, so a limit sized for this machine shows how much room a slower one has.
        if name == "test" && wall_secs.is_none() {
            println!("  measured: `{name}` took {:.1}s of {}s wall and {:.1}s of {}s CPU in its processes",
                     started.elapsed().as_secs_f64(), limits.wall_secs, children_cpu_secs() - before, limits.cpu_secs);
        }
        Ok(Ran { success: out.success, stdout: out.stdout, stderr: out.stderr })
    }

    /// A command run as the terminal runs it when not interactive: through `run_toolchain_in`, so its own env applies.
    fn run_cmd(&self, name: &str, args: &[&str]) -> Result<Ran, String> {
        let out = run_toolchain_in(&self.ws, &self.python, Some(self.root.clone()), &self.spec, name,
                                   Some(args.iter().map(|s| s.to_string()).collect()), None, None)?;
        Ok(Ran { success: out.success, stdout: out.stdout, stderr: out.stderr })
    }

    fn write(&self, rel: &str, text: &str) {
        let path = self.ws.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).expect("mkdir");
        std::fs::write(path, text).expect("write");
    }
}

fn check(ok: bool, label: &str, detail: &str) -> Result<(), String> {
    if ok {
        println!("  ok: {label}");
        Ok(())
    } else {
        Err(format!("{label}\n{detail}"))
    }
}

fn copy_tree(from: &Path, to: &Path) {
    for entry in std::fs::read_dir(from).expect("read_dir") {
        let entry = entry.expect("entry");
        let dest = to.join(entry.file_name());
        if entry.path().is_dir() {
            std::fs::create_dir_all(&dest).expect("mkdir");
            copy_tree(&entry.path(), &dest);
        } else {
            std::fs::copy(entry.path(), dest).expect("copy");
        }
    }
}

fn steps(l: &Loop) -> Result<(), String> {
    // 1. Each finished program loads in the sandbox.
    // A building act's finished programs are command-line tools: most need arguments and print their usage
    // without them, a server runs until stopped, and one waits for typed input. Their behavior is what step 2's
    // tests prove, so here each one only has to load in the sandbox (its own imports and the course's package
    // resolve, its syntax reads), and at least one has to run bare and print (2026-10-29).
    let mut printed = 0;
    for program in &l.programs {
        let ran = l.run_with("run", &[program], Some(STARTUP_WALL_SECS))?;
        let broken = ["SyntaxError", "ImportError", "ModuleNotFoundError", "IndentationError"]
            .iter()
            .any(|e| ran.stderr.contains(e));
        check(!broken, &format!("python {program} loads in the sandbox"), &format!("stdout:\n{}\nstderr:\n{}", ran.stdout, ran.stderr))?;
        if ran.success && !ran.stdout.trim().is_empty() {
            printed += 1;
        }
    }
    check(printed > 0, "at least one finished program runs bare and prints", &format!("{:?}", l.programs))?;

    // 2. Every live test passes, one `... ok` line each on stderr, then OK.
    let ran = l.run("test", &[])?;
    let per_test = ran.stderr.lines().filter(|line| line.starts_with("test_gate_") && line.ends_with("... ok")).count();
    check(
        ran.success && per_test >= 1 && ran.stderr.lines().any(|line| line.starts_with("OK")),
        &format!("python -m unittest: {per_test} per-test ok lines and OK on stderr"),
        &format!("stdout:\n{}\nstderr:\n{}", ran.stdout, ran.stderr),
    )?;

    // 3. Emptied programs fail the tests, with FAIL or ERROR lines a lesson can quote.
    let finished: Vec<(String, String)> = l.programs.iter()
        .map(|p| (p.clone(), std::fs::read_to_string(l.ws.join(p)).expect("read a finished program")))
        .collect();
    for (p, _) in &finished {
        l.write(p, "\"\"\"Emptied by the loop: every test that reads it must now fail.\"\"\"\n");
    }
    let ran = l.run("test", &[])?;
    check(
        !ran.success
            && (ran.stderr.contains("FAIL: test_gate_") || ran.stderr.contains("ERROR: test_gate_"))
            && ran.stderr.contains("FAILED"),
        "emptied programs fail the tests, and say which",
        &format!("stderr:\n{}", ran.stderr),
    )?;
    for (p, text) in &finished {
        l.write(p, text);
    }

    // 4. py_compile tells a broken file from a fixed one.
    l.write("broken.py", "print(\"unterminated)\n");
    let ran = l.run("check", &["broken.py"])?;
    check(!ran.success && ran.stderr.contains("SyntaxError"), "python -m py_compile reports a broken file", &ran.stderr)?;
    l.write("broken.py", "print(\"terminated\")\n");
    let ran = l.run("check", &["broken.py"])?;
    check(ran.success, "python -m py_compile accepts the fixed file", &ran.stderr)?;
    std::fs::remove_file(l.ws.join("broken.py")).ok();

    // A virtual environment that COPIES the interpreter (venv.create's default, where `python -m venv` links it on Linux
    // and macOS) writes a file of the interpreter's size: the packaging lesson's learner may write either, and the
    // command's file limit has to hold the larger. Without pip, so this is only the copy.
    l.write("copyenv.py", "import venv\nvenv.create('copyenv', with_pip=False, symlinks=False)\nprint('copied')\n");
    let ran = l.run("run", &["copyenv.py"])?;
    check(ran.success && ran.stdout.trim() == "copied", "a virtual environment that copies the interpreter fits the run's file limit",
          &format!("stdout:\n{}\nstderr:\n{}", ran.stdout, ran.stderr))?;
    // The environment's own interpreter makes a temporary folder its child can write into and it can remove, as pip's
    // install into a new environment does. On Windows a 0o700 folder shut the sandbox out unless the interpreter's
    // sitecustomize applied, and a venv's interpreter missed it while it lived in site-packages (2026-11-08).
    l.write("envtmp.py", "import os, shutil, subprocess, sys, tempfile\nd = tempfile.mkdtemp()\n\
subprocess.run([sys.executable, '-c', 'import sys; open(sys.argv[1], \"w\").write(\"x\")', os.path.join(d, 'f')], check=True)\n\
shutil.rmtree(d)\nprint('venv temp ok')\n");
    l.write("inenv.py", "import os, subprocess, sys\nwin = os.name == 'nt'\n\
py = os.path.join('copyenv', 'Scripts' if win else 'bin', 'python.exe' if win else 'python')\n\
sys.exit(subprocess.run([py, 'envtmp.py']).returncode)\n");
    let ran = l.run("run", &["inenv.py"])?;
    check(ran.success && ran.stdout.trim() == "venv temp ok", "a virtual environment's interpreter makes a temporary folder its child can write and it can remove",
          &format!("stdout:\n{}\nstderr:\n{}", ran.stdout, ran.stderr))?;
    std::fs::remove_dir_all(l.ws.join("copyenv")).ok();
    for f in ["copyenv.py", "envtmp.py", "inenv.py"] {
        std::fs::remove_file(l.ws.join(f)).ok();
    }

    // 5. stdin is at EOF (no hang), and the run left no bytecode behind.
    l.write("ask.py", "try:\n    input()\nexcept EOFError:\n    print(\"eof\")\n");
    let ran = l.run("run", &["ask.py"])?;
    check(ran.success && ran.stdout.trim() == "eof", "a program reading stdin gets EOF at once", &ran.stderr)?;
    let caches: Vec<_> = walk(&l.ws).into_iter().filter(|p| p.ends_with("__pycache__")).collect();
    check(caches.is_empty(), "no __pycache__ in the workspace", &format!("{caches:?}"))?;

    // 6. The code map, when the pack declares it: run as the terminal runs it, so the command's own env applies.
    if l.spec.commands.iter().any(|c| c.name == "codemap") {
        l.write("rates.py", "def rate(units):\n    return units * 2\n");
        l.write("desk.py", "from rates import rate\n\n\ndef night():\n    return rate(3)\n");
        let map = |args: &[&str]| run_toolchain_in(&l.ws, &l.python, Some(l.root.clone()), &l.spec, "codemap",
                                                    Some(args.iter().map(|s| s.to_string()).collect()), None, None);
        let indexed = map(&["--json", "index"])?;
        check(indexed.success && indexed.stdout.contains("\"files\""), "codemap index reads the workspace in the sandbox", &format!("{}{}", indexed.stdout, indexed.stderr))?;
        let answer = map(&["--json", "where", "rates.rate"])?;
        check(answer.success && answer.stdout.contains("\"symbol\": \"rates.rate\"") && answer.stdout.contains("desk.night"),
              "codemap where names rates.rate and its caller desk.night", &format!("{}{}", answer.stdout, answer.stderr))?;
        // Session changes: a patch in another file makes desk.night's call to rates.rate one the map can't tell, and the
        // edit log says so as a certainty change, the entry the Session changes list shows with its call.
        l.write("patcher.py", "import rates\n\n\ndef fake(units):\n    return 0\n\n\nrates.rate = fake\n");
        let changes = map(&["--json", "timeline"])?;
        check(changes.success && changes.stdout.contains("\"direction\": \"less_certain\"")
                  && changes.stdout.contains("desk.night's call to rates.rate went from certain to can't tell: rate is patched at patcher.py:8"),
              "codemap timeline records a call becoming one the map can't tell after a patch elsewhere",
              // the whole session is long: what it says about rates.rate is the part worth reading
              &format!("{:?}{}", changes.stdout.split("\"words\": ").filter(|w| w.contains("rate")).map(|w| &w[..w.len().min(400)]).collect::<Vec<_>>(), changes.stderr))?;
        std::fs::remove_file(l.ws.join("patcher.py")).ok();
        // A failed run's output, saved where the app saves it, explained from the map: the misspelling is named.
        l.write("typo.py", "def main():\n    units = 3\n    return untis\n\n\nmain()\n");
        let failed = l.run("run", &["typo.py"])?;
        check(!failed.success && failed.stderr.contains("NameError"), "a misspelled name fails the run", &failed.stderr)?;
        app_lib::workspace::save_last_run_in(&l.ws, &failed.stderr).map_err(|e| e.to_string())?;
        let explained = map(&["--json", "diagnose", app_lib::workspace::LAST_RUN])?;
        check(explained.success && explained.stdout.contains("\"claim\": \"similar_name\"") && explained.stdout.contains("\"claim\": \"raised_at\""),
              "codemap diagnose explains it in the sandbox: where it stopped, and the similar name", &format!("{}{}", explained.stdout, explained.stderr))?;
        std::fs::remove_file(l.ws.join("typo.py")).ok();
        // A file Python cannot read stops the run before it starts, with no Traceback header; a group of exceptions made
        // in place has no traceback but the group's own. The map places both on the learner's line.
        let placed = |file: &str, body: &str, site: &str, what: &str| -> Result<(), String> {
            l.write(file, body);
            let failed = l.run("run", &[file])?;
            app_lib::workspace::save_last_run_in(&l.ws, &failed.stderr).map_err(|e| e.to_string())?;
            let answer = map(&["--json", "after-run", app_lib::workspace::LAST_RUN])?;
            check(!failed.success && answer.success && answer.stdout.contains(&format!("\"site\": \"{site}\"")), what,
                  &format!("{}\n{}{}", failed.stderr, answer.stdout, answer.stderr))?;
            std::fs::remove_file(l.ws.join(file)).ok();
            Ok(())
        };
        placed("unread.py", "def rate(units):\n    if units > 2\n        return 1\n", "unread.py:2",
               "codemap places a SyntaxError that stopped the run on its line")?;
        placed("grouped.py", "def check():\n    raise ExceptionGroup(\"two lots failed\", [ValueError(\"L1001\"), KeyError(\"L1002\")])\n\n\ncheck()\n",
               "grouped.py:2", "codemap places an exception group on the line that raised it")?;
        // A test that passed and now fails, set against what changed since: the broken function is on its path.
        l.write("stock.py", "def level(units):\n    return sum(units)\n");
        l.write("gates/test_stock_cm.py", "import unittest\n\nimport stock\n\n\nclass Gate(unittest.TestCase):\n    def test_level(self):\n        self.assertEqual(stock.level([2, 3]), 5)\n");
        let follow = |ran: &Ran| -> Result<String, String> {
            app_lib::workspace::save_last_run_in(&l.ws, &format!("{}\n{}", ran.stdout, ran.stderr)).map_err(|e| e.to_string())?;
            let out = map(&["--json", "after-run", app_lib::workspace::LAST_RUN])?;
            if out.success { Ok(out.stdout) } else { Err(out.stderr) }
        };
        let green = l.run("test", &["gates.test_stock_cm"])?;
        let recorded = follow(&green)?;
        check(green.success && recorded.contains("\"passed\": true"), "after-run records a passing test run", &recorded)?;
        l.write("stock.py", "def level(units):\n    return sum(units) - 1\n");
        let red = l.run("test", &["gates.test_stock_cm"])?;
        let since = follow(&red)?;
        check(!red.success && since.contains("\"claim\": \"on_path\"") && since.contains("\"subject\": \"stock.level\""),
              "after a failure, the function changed since the test last passed is on its path", &since)?;
        for f in ["stock.py", "gates/test_stock_cm.py"] {
            std::fs::remove_file(l.ws.join(f)).ok();
        }
        l.write("peek.py", "import jedi\n");
        let ran = l.run("run", &["peek.py"])?;
        check(!ran.success && ran.stderr.contains("No module named 'jedi'"), "a learner's program cannot import the map's jedi", &ran.stderr)?;
        for f in ["rates.py", "desk.py", "peek.py"] {
            std::fs::remove_file(l.ws.join(f)).ok();
        }
    }
    if l.spec.debugger.as_deref() == Some("jmdebug/1") {
        debugger_steps(l)?;
    }
    // 8. The optional tools, when the pack declares them: each runs from the toolchain's bin/ in the sandbox, as the
    //    terminal runs it, with the pack's settings (kept in the toolchain, never the workspace) applied.
    if l.spec.commands.iter().any(|c| c.name == "ruff-check") {
        tool_steps(l)?;
    }
    Ok(())
}

/// A tool command run as the terminal runs it: the command's `program` resolved in the toolchain, its env applied.
fn run_tool(l: &Loop, name: &str, args: &[&str]) -> Result<Ran, String> {
    let program = l.spec.command(name).and_then(|c| c.program.clone()).ok_or(format!("`{name}` names no program"))?;
    let (bin, root) = resolve_toolchain_in_roots(std::slice::from_ref(&l.root), &program);
    let root = root.ok_or(format!("{program} is not in the toolchain's bin/"))?;
    let out = run_toolchain_in(&l.ws, &bin, Some(root), &l.spec, name,
                               Some(args.iter().map(|s| s.to_string()).collect()), None, None)?;
    Ok(Ran { success: out.success, stdout: out.stdout, stderr: out.stderr })
}

fn tool_steps(l: &Loop) -> Result<(), String> {
    l.write("lint_me.py", "import os\n\n\ndef add(item, items=[]):\n    items.append(item)\n    return items\n");
    let lint = run_tool(l, "ruff-check", &["lint_me.py"])?;
    let said = format!("{}{}", lint.stdout, lint.stderr);
    check(!lint.success && said.contains("F401"), "ruff check reports an unused import in the sandbox", &said)?;
    // B006 is not among Ruff's defaults: seeing it proves the pack's settings reached Ruff on this platform.
    check(said.contains("B006"), "ruff check applies the pack's settings (B006, a mutable default)", &said)?;
    l.write("tidy.py", "x = 1\nprint(x)\n");
    let fmt = run_tool(l, "ruff-format", &["--check", "tidy.py"])?;
    check(fmt.success, "ruff format --check passes a tidy file", &format!("{}{}", fmt.stdout, fmt.stderr))?;
    l.write("typed.py", "def double(n: int) -> int:\n    return n * 2\n\n\ndouble(\"two\")\n");
    let types = run_tool(l, "pyrefly-check", &["typed.py"])?;
    let said = format!("{}{}", types.stdout, types.stderr);
    check(!types.success && said.contains("bad-argument-type"), "pyrefly check reports a str passed for an int in the sandbox", &said)?;
    l.write("typed.py", "def double(n: int) -> int:\n    return n * 2\n\n\ndouble(2)\n");
    let clean = run_tool(l, "pyrefly-check", &["typed.py"])?;
    check(clean.success, "pyrefly check passes a well-typed file", &format!("{}{}", clean.stdout, clean.stderr))?;
    let stray: Vec<_> = walk(&l.ws).into_iter()
        .filter(|p| p.file_name().is_some_and(|n| n == "ruff.toml" || n == "pyrefly.toml" || n == ".ruff_cache"))
        .collect();
    check(stray.is_empty(), "the tools write no settings or cache into the workspace's own files", &format!("{stray:?}"))?;
    for f in ["lint_me.py", "tidy.py", "typed.py"] {
        std::fs::remove_file(l.ws.join(f)).ok();
    }
    Ok(())
}

const MARK: &str = "\x1ejmdebug ";

/// One `debug ...` run in the sandbox with stdin open, as the terminal starts it (`run_interactive`): the command's
/// env from `prepare_toolchain_run`, its loopback declaration, the session's events read off stderr.
struct DebugRun {
    rx: std::sync::mpsc::Receiver<interactive::InteractiveEvent>,
    stderr: String,
    seen: usize,
}

impl DebugRun {
    fn start(l: &Loop, args: &[&str]) -> Result<DebugRun, String> {
        let prepared = prepare_toolchain_run(&l.ws, &l.python, Some(l.root.clone()), &l.spec, "debug",
                                             Some(args.iter().map(|s| s.to_string()).collect()), None, None)?;
        let PreparedRun::Ready { argv, limits, env, .. } = prepared else { return Err("debug: prepare failed".into()) };
        let cmd = toolchain_sandbox_invocation_net(&l.ws, &l.python, Some(&l.root), &l.spec, &argv, &limits, Some(&env), None, true);
        let (tx, rx) = std::sync::mpsc::channel();
        let tx = std::sync::Mutex::new(tx);
        interactive::start(cmd, &limits, std::sync::Arc::new(move |e| { let _ = tx.lock().unwrap().send(e); }))?;
        Ok(DebugRun { rx, stderr: String::new(), seen: 0 })
    }

    /// The next jmdebug event of `kind` (events before it are passed over); the program's own stderr is kept.
    fn wait(&mut self, kind: &str) -> Result<serde_json::Value, String> {
        loop {
            let complete = self.stderr.rfind('\n').map(|i| i + 1).unwrap_or(0);
            while self.seen < complete {
                let end = self.seen + self.stderr[self.seen..].find('\n').unwrap();
                let line = self.stderr[self.seen..end].to_string();
                self.seen = end + 1;
                if let Some(json) = line.strip_prefix(MARK) {
                    let event: serde_json::Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
                    if event["event"] == kind {
                        return Ok(event);
                    }
                }
            }
            match self.rx.recv_timeout(std::time::Duration::from_secs(30)) {
                Ok(interactive::InteractiveEvent::Output { stream, text, .. }) if stream == "stderr" => self.stderr.push_str(&text),
                Ok(interactive::InteractiveEvent::Output { .. }) => {}
                Ok(interactive::InteractiveEvent::Exit { stderr, .. }) => {
                    return Err(format!("the run ended before a `{kind}` event; stderr:\n{stderr}"));
                }
                Err(_) => return Err(format!("no `{kind}` event in 30 s; stderr so far:\n{}", self.stderr)),
            }
        }
    }

    fn send(&self, command: serde_json::Value) -> Result<(), String> {
        interactive::send_line(&format!("{MARK}{command}"))
    }

    fn finish(self) -> Result<(bool, String), String> {
        loop {
            match self.rx.recv_timeout(std::time::Duration::from_secs(30)).map_err(|_| "the debug run did not end")? {
                interactive::InteractiveEvent::Exit { success, stdout, .. } => return Ok((success, stdout)),
                _ => continue,
            }
        }
    }
}

fn debugger_steps(l: &Loop) -> Result<(), String> {
    use serde_json::json;
    l.write("lots.py", "def tally(units):\n    total = 0\n    for n in units:\n        total += n\n    return total\n\n\n\
                        name = input()\nprint(tally([2, 3, 4]), name)\n");
    // A breakpoint inside a function: the stop names it, its locals are there, a watch is evaluated where it stopped.
    let mut run = DebugRun::start(l, &["lots.py"])?;
    run.wait("ready")?;
    run.send(json!({"cmd": "start", "breakpoints": {"lots.py": [{"line": 4, "condition": "n == 3"}]}, "watches": ["total * 10"]}))?;
    interactive::send_line("Mike")?;
    let stop = run.wait("stopped")?;
    check(stop["line"] == 4 && stop["frames"][0]["name"] == "tally" && stop["frames"][1]["name"] == "<module>",
          "debug stops at a breakpoint in tally, under the module that called it", &stop.to_string())?;
    check(stop["watches"][0]["value"] == "20", "the conditional breakpoint skipped n == 2; the watch total * 10 is 20 there", &stop.to_string())?;
    run.send(json!({"cmd": "variables", "ref": stop["frames"][0]["locals_ref"]}))?;
    let vars = run.wait("variables")?;
    let names: Vec<&str> = vars["variables"].as_array().into_iter().flatten().filter_map(|v| v["name"].as_str()).collect();
    check(names == ["units", "total", "n"], "the paused frame's locals are units, total and n", &vars.to_string())?;
    run.send(json!({"cmd": "out"}))?;
    let back = run.wait("stopped")?;
    check(back["line"] == 9 && back["frames"][0]["name"] == "<module>", "step out returns to the calling line", &back.to_string())?;
    run.send(json!({"cmd": "continue"}))?;
    let (ok, stdout) = run.finish()?;
    check(ok && stdout.contains("9 Mike"), "the program finishes with its typed input intact", &stdout)?;

    // The post-mortem: a crash's values and the lines that never ran, as one marked report on stderr.
    l.write("vendor.py", "def vendor(row):\n    if not row:\n        return None\n    return row['vendor_id']\n\n\nprint(vendor({'vendor': 'ACME'}))\n");
    let ran = l.run_cmd("debug", &["--postmortem", "vendor.py"])?;
    let report = ran.stderr.split('\n').find_map(|line| line.strip_prefix(MARK)).unwrap_or("{}");
    let report: serde_json::Value = serde_json::from_str(report).map_err(|e| e.to_string())?;
    let frame = &report["report"]["failures"][0]["frames"][1];
    check(!ran.success && ran.stderr.contains("KeyError: 'vendor_id'") && !ran.stderr.contains("runpy"),
          "debug --postmortem fails as the program does, with the learner's own traceback", &ran.stderr)?;
    check(frame["function"] == "vendor" && frame["values"]["row"]["keys"] == json!(["'vendor'"])
              && report["report"]["not_run"]["vendor.py"] == json!([3]),
          "the post-mortem keeps row's keys where it failed, and line 3 as never run", &report.to_string())?;
    l.write("peek.py", "import jmdebug\n");
    let ran = l.run("run", &["peek.py"])?;
    check(!ran.success && ran.stderr.contains("No module named 'jmdebug'"), "a learner's program cannot import jmdebug", &ran.stderr)?;
    for f in ["lots.py", "vendor.py", "peek.py"] {
        std::fs::remove_file(l.ws.join(f)).ok();
    }
    Ok(())
}

fn walk(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() {
            out.push(path.clone());
            out.extend(walk(&path));
        }
    }
    out
}

fn main() {
    let triple = get_target_triple();
    let root = manifest_dir().join("toolchains").join("python").join(triple);
    let python = [root.join("bin").join("python"), root.join("python.exe")]
        .into_iter()
        .find(|p| p.exists())
        .unwrap_or_else(|| {
            eprintln!("[python_loop] no bundled interpreter under {}: place the python pack (npm run pack:place)", root.display());
            std::process::exit(1);
        });
    let pack = manifest_dir().join("..").join("public").join("packs").join("python");
    let manifest: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(pack.join("manifest.json")).expect("read the placed python manifest"))
            .expect("parse manifest");
    let spec: Toolchain = serde_json::from_value(manifest["toolchain"].clone()).expect("the manifest's toolchain block");

    // Every act's pack files (fixtures, the gates' helpers, the starter triage.py) but only the tests of the act being
    // laid out, then that act's finished workspace over them: the learner's state at the end of the act, as the app lays
    // it out (each act runs only its own tests; an Act I test of the whole report would fail on the
    // lines later acts add to it). A stored second version of a file (`@<digest>/...`) is not a workspace path.
    let acts = |kind: &str| -> Vec<PathBuf> {
        let mut dirs: Vec<PathBuf> = std::fs::read_dir(pack.join("portfolio").join(kind))
            // Acts only: the community edition's `community/` folder holds projects, not the course's last act.
            .map(|rd| {
                rd.flatten()
                    .map(|e| e.path())
                    .filter(|p| p.is_dir() && p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("act")))
                    .collect()
            })
            .unwrap_or_default();
        dirs.sort();
        dirs
    };
    let file_dirs = acts("files");
    let reference_dirs = acts("reference");
    let read_json = |name: &str| -> serde_json::Value {
        serde_json::from_str(&std::fs::read_to_string(pack.join(name)).unwrap_or_else(|e| panic!("read {name}: {e}")))
            .unwrap_or_else(|e| panic!("parse {name}: {e}"))
    };
    let portfolio = read_json("portfolio/index.json");
    let corpus = read_json("corpus.json");
    // The act's last lesson is the last corpus chapter (course order) whose files bring one of the act's tests. The
    // tests that lesson has retired do not run there: in a standalone act that is every earlier lesson's test.
    let last_lesson_of = |act: &str| -> Option<String> {
        let tests_of_act = format!("portfolio/files/{act}/gates/test_");
        corpus.as_array().expect("the corpus is a list").iter()
            .filter_map(|e| e["id"].as_str())
            .rfind(|id| {
                portfolio["lessons"][id].as_array().is_some_and(|files| {
                    files.iter().any(|f| f["source"].as_str().is_some_and(|s| s.starts_with(&tests_of_act)))
                })
            })
            .map(str::to_string)
    };
    // The learner's workspace at the end of act number `at` (an index into the acts, in course order).
    let lay = |at: usize| -> Loop {
        let ws = std::env::temp_dir().join(format!("journeyman_python_loop_{}_{at}", std::process::id()));
        let _ = std::fs::remove_dir_all(&ws);
        std::fs::create_dir_all(&ws).expect("mk workspace");
        // The files the app lays down when the act's last lesson opens: each one at its workspace path, from the
        // version of it that lesson names (a gate helper a later act changed keeps an earlier act's own copy).
        let act = file_dirs[at].file_name().and_then(|n| n.to_str()).unwrap_or("act").to_string();
        let last_lesson = last_lesson_of(&act);
        for file in last_lesson.iter().filter_map(|id| portfolio["lessons"][id.as_str()].as_array()).flatten() {
            let (Some(path), Some(source)) = (file["path"].as_str(), file["source"].as_str()) else { continue };
            if path.starts_with('@') {
                continue;
            }
            let dest = ws.join(path);
            std::fs::create_dir_all(dest.parent().expect("parent")).expect("mkdir");
            std::fs::copy(pack.join(source), dest).unwrap_or_else(|e| panic!("copy {source}: {e}"));
        }
        let mut programs = Vec::new();
        if let Some(finished) = reference_dirs.get(at) {
            copy_tree(finished, &ws);
            // Top-level programs only: a package's modules are run by its tests, not on their own.
            for entry in std::fs::read_dir(finished).expect("read the reference").flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if entry.path().is_file() && name.ends_with(".py") {
                    programs.push(name);
                }
            }
            programs.sort();
        }
        if let Some(last) = &last_lesson {
            for retired in portfolio["retired"][last.as_str()].as_array().into_iter().flatten().filter_map(|p| p.as_str()) {
                std::fs::remove_file(ws.join(retired)).ok();
            }
        }
        println!("[python_loop] {act}: the last lesson with a test: {}; programs: {}", last_lesson.as_deref().unwrap_or("none"), programs.join(", "));
        Loop { ws, programs, python: python.clone(), root: root.clone(), spec: spec.clone() }
    };

    // The course's last act gets every step; each earlier act only has to pass its own tests in the sandbox, under the
    // test command's declared limits, since that is where its heaviest lessons (the floor's threads, the servers,
    // the SQL store) run, and a limit one of them cannot live in fails here and not in a learner's terminal.
    let Some(last) = file_dirs.len().checked_sub(1) else {
        eprintln!("[python_loop] the pack has no acts");
        std::process::exit(1);
    };
    let mut result = Ok(());
    for (at, file_dir) in file_dirs.iter().enumerate().take(last) {
        let l = lay(at);
        let act = file_dir.file_name().and_then(|n| n.to_str()).unwrap_or("act").to_string();
        if result.is_ok() {
            result = every_test_passes(&l, &act);
        }
        let _ = std::fs::remove_dir_all(&l.ws);
    }
    let l = lay(last);
    println!("[python_loop] {} with {}", l.ws.display(), l.python.display());
    if result.is_ok() {
        result = steps(&l);
    }
    let _ = std::fs::remove_dir_all(&l.ws);
    match result {
        Ok(()) => println!("[python_loop] every step passed"),
        Err(e) => {
            eprintln!("[python_loop] FAILED: {e}");
            std::process::exit(1);
        }
    }
}

/// An earlier act's finished workspace passes every test it runs, in the sandbox, with one result line for each.
fn every_test_passes(l: &Loop, act: &str) -> Result<(), String> {
    let ran = l.run("test", &[])?;
    let per_test = ran.stderr.lines().filter(|line| line.starts_with("test_") && line.ends_with("... ok")).count();
    check(
        ran.success && per_test >= 1 && ran.stderr.lines().any(|line| line.starts_with("OK")),
        &format!("{act}: python -m unittest passes in the sandbox, {per_test} tests"),
        &format!("stdout:\n{}\nstderr:\n{}", ran.stdout, ran.stderr),
    )
}
