//! The pack-declared toolchain — native mirror of `app/src/flows/toolchain.ts`.
//!
//! A pack's `manifest.toolchain` carries everything the generic runner needs to compile/run a
//! learner's code without any toolchain-specific logic in the shell: the binary, the sandbox
//! invocation (env + read-only binds), the workspace scaffold, and the command grammar.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct CommandEvents {
    /// Emitted FIRST on a re-run so a `read_error -> retry -> outcome` two-hop lands in one delivery.
    pub rerun: Option<String>,
    pub passed: Option<String>,
    pub failed: Option<String>,
    /// A single-outcome verb (e.g. `cargo_add_ok`) for commands without a pass/fail split.
    pub ok: Option<String>,
    /// Emitted instead of `passed` when the process exits 0 but its stdout does not match the
    /// command's `success_pattern` (a run that stopped short of its expected terminal result).
    #[serde(default)]
    pub incomplete: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct ToolchainCommand {
    /// The subcommand a learner types / a button runs, e.g. "check".
    pub name: String,
    /// argv template for the toolchain binary, e.g. ["check"] or ["-m","py_compile","main.py"].
    pub argv: Vec<String>,
    /// The binary program to execute for this command, if different from the toolchain's main `binary`. A plain
    /// program name, like `binary` (checked on deserialize).
    #[serde(default, deserialize_with = "de_program_name")]
    pub program: Option<String>,
    #[serde(default)]
    pub passthrough_args: bool,
    pub events: CommandEvents,
    /// Toolchain options the pack allows BEFORE `--`, by exact spelling (`-p`, `--package`, `--bin`,
    /// `--release`). Anything undeclared is refused, as before, so the pack states its whole option
    /// surface and the shell enforces it. A multi-crate workspace cannot be driven without `-p`.
    #[serde(default)]
    pub flags: BTreeMap<String, FlagKind>,
    /// Resource budget for this command. Absent means the shell's tight default; present values are
    /// clamped to the shell's ceilings (`sandbox::ResourceLimits::CEILING`), so a pack can ask for
    /// more time to compile a real dependency graph but never for unlimited resources.
    #[serde(default)]
    pub limits: Option<CommandLimits>,
    /// A step run FIRST under its own (larger) budget, so the command itself can keep a tight one.
    /// `cargo run` both compiles and runs the learner's program; declaring `prepare: {argv: ["build"]}`
    /// lets the compile take minutes while a runaway loop in the program is still stopped in seconds.
    #[serde(default)]
    pub prepare: Option<PrepareStep>,
    /// A regex stdout must match, in addition to exit 0, for a `passed` outcome; exit 0 without a
    /// match is `incomplete`. Carried for the frontend, which maps outcomes to events
    /// (`flows/toolchain.ts`); the native side keeps it so a manifest round-trips unchanged.
    #[serde(default)]
    pub success_pattern: Option<String>,
    /// A multiline regex over stdout with one capture group naming a result achieved (a named
    /// acceptance test); each match emits `<passed>@<capture>`. Carried like `success_pattern`.
    #[serde(default)]
    pub stdout_artifacts: Option<String>,
    /// The failing twin of `stdout_artifacts`: each match emits `<failed>@<capture>` (red-first lessons).
    /// Carried like `success_pattern`; read by the frontend.
    #[serde(default)]
    pub failed_artifacts: Option<String>,
    /// Where the results are written, `stdout` or `both` (Python's unittest writes to stderr). Carried
    /// like `success_pattern`; read by the frontend.
    #[serde(default)]
    pub results_stream: Option<String>,
    /// The leading arguments this command answers to when typed as its `program` (`-m unittest`), and
    /// other names for the program (`python3`). Carried for the frontend's command matching.
    #[serde(default)]
    pub match_args: Option<Vec<String>>,
    #[serde(default)]
    pub aliases: Option<Vec<String>>,
    /// The argv used instead of `argv` when the learner types the command with no arguments at all. Python's
    /// `python` alone must open the interactive interpreter, which over the terminal's pipe needs `-i -u`.
    #[serde(default)]
    pub bare_argv: Option<Vec<String>>,
    /// The command's programs may open TCP sockets on the learner's loopback ports (7870 to 7899), for
    /// lessons that run a server and a client: on Linux the run gets IP stream sockets with Landlock
    /// confining bind and connect to those ports; macOS's profile already allows that range. Off by default.
    #[serde(default)]
    pub loopback: bool,
    /// Environment for this command alone, resolved like `run.env` (`${root}`, `${vendor}`, `${ws}`; an entry
    /// that cannot resolve is dropped). A tool the pack ships for itself, such as the code map's index under
    /// `${root}/codemap`, goes on this command's `PYTHONPATH` without becoming importable by the learner's programs.
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// How the command's processes share the machine with the learner's: `background` for work the learner did not
    /// ask for and does not wait on (the code map's index after a save), which runs at low CPU and disk priority so
    /// a test run and the editor come first. Absent, or a word this build does not know, is `normal`.
    #[serde(default)]
    pub priority: CommandPriority,
}

/// A command's share of the machine (`ToolchainCommand::priority`).
#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CommandPriority {
    /// Nice 10 and idle disk priority on Linux, nice 10 on macOS, below-normal priority class on Windows.
    Background,
    /// Last, so it also stands for any word this build does not know.
    #[default]
    #[serde(other)]
    Normal,
}

/// The compile half of a compile-then-execute command. It receives the same DECLARED flags the
/// learner passed (`-p qc`, `--release`), never positionals or `--` passthrough, which belong to the
/// command itself.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct PrepareStep {
    pub argv: Vec<String>,
    #[serde(default)]
    pub limits: Option<CommandLimits>,
    /// Declared flags that make this step inapplicable, so it is skipped and the command compiles under
    /// its own budget (`cargo test --doc` cannot be pre-built with `--no-run`).
    #[serde(default)]
    pub skip_with_flags: Vec<String>,
}

/// How a declared flag consumes arguments: a `switch` stands alone, a `value` flag takes the next
/// argument, which is validated like any positional argument (charset, not itself a flag).
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FlagKind {
    Switch,
    Value,
}

/// A pack's requested budget for one command. Every field is optional; an omitted field keeps the
/// shell's default for it.
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
pub struct CommandLimits {
    pub wall_secs: Option<u64>,
    /// CPU seconds PER PROCESS (an rlimit is inherited, so each rustc gets its own budget).
    pub cpu_secs: Option<u64>,
    pub address_space_mb: Option<u64>,
    pub file_mb: Option<u64>,
    /// The aggregate the run may leave in the workspace, in MiB (all files together). A real build, whose `target/` is
    /// legitimately large, declares a higher value than the learner-program default; clamped to the ceiling.
    #[serde(default)]
    pub disk_mb: Option<u64>,
    /// How much of the command's stdout and stderr is kept, each, in KiB. A command whose output is data the app
    /// parses (the code map's JSON) asks for more than the default a person reads; never less than the default,
    /// never more than `OUTPUT_KB_CEILING`.
    #[serde(default)]
    pub output_kb: Option<u64>,
}

/// The most output a pack may ask a command to keep, per stream: 4 MiB.
pub const OUTPUT_KB_CEILING: u64 = 4096;

impl CommandLimits {
    /// The effective budget for a command: the default, overridden field by field by what the pack
    /// declared, each clamped to `[1, CEILING]`.
    pub fn to_resource_limits(&self) -> crate::sandbox::ResourceLimits {
        let base = crate::sandbox::ResourceLimits::default();
        let c = crate::sandbox::ResourceLimits::CEILING;
        crate::sandbox::ResourceLimits {
            wall_secs: self.wall_secs.unwrap_or(base.wall_secs).clamp(1, c.wall_secs),
            cpu_secs: self.cpu_secs.unwrap_or(base.cpu_secs).clamp(1, c.cpu_secs),
            address_space_mb: self.address_space_mb.unwrap_or(base.address_space_mb).clamp(1, c.address_space_mb),
            file_mb: self.file_mb.unwrap_or(base.file_mb).clamp(1, c.file_mb),
            extra_procs: base.extra_procs,
            address_rlimit: true,
            disk_mb: self.disk_mb.unwrap_or(base.disk_mb).clamp(1, c.disk_mb),
        }
    }

    /// The effective budget for a command: the default, overridden field by field by what the pack
    /// declared, each clamped to `[1, CEILING]`.
    pub fn resource_limits_from_declared(declared: Option<&CommandLimits>) -> crate::sandbox::ResourceLimits {
        match declared {
            Some(d) => d.to_resource_limits(),
            None => crate::sandbox::ResourceLimits::default(),
        }
    }

    /// `resource_limits_from_declared` for a command of `spec`: the same budget, with the toolchain's process margin.
    pub fn resource_limits_for(spec: &Toolchain, declared: Option<&CommandLimits>) -> crate::sandbox::ResourceLimits {
        // Host mode drops the per-process address-space limit (a GPU driver reserves far more virtual memory than it
        // uses); the cgroup's memory cap, the wall clock and the CPU limit still hold.
        crate::sandbox::ResourceLimits {
            extra_procs: spec.proc_margin(),
            address_rlimit: !spec.host_mode(),
            ..Self::resource_limits_from_declared(declared)
        }
    }

    /// The bytes of each stream a command keeps: `default` unless the pack declared `output_kb`, which is clamped to
    /// `[default, OUTPUT_KB_CEILING]`, so a pack can raise the cap for data output but never lower it.
    pub fn output_bytes_from_declared(declared: Option<&CommandLimits>, default: usize) -> usize {
        match declared.and_then(|d| d.output_kb) {
            Some(kb) => (kb.min(OUTPUT_KB_CEILING) as usize * 1024).max(default),
            None => default,
        }
    }
}

impl Toolchain {
    /// How many more processes (threads) than the user already has a command of this toolchain may start. A compiler
    /// fans out (cargo runs a rustc per crate, each with its own codegen threads) and needs the wide margin; any other
    /// toolchain's commands (the Python pack's tests, checks and tools) run on the learner-program default.
    pub fn proc_margin(&self) -> u64 {
        if self.kind == "rust" {
            crate::sandbox::ResourceLimits::COMPILER_PROC_MARGIN
        } else {
            crate::sandbox::ResourceLimits::DEFAULT_PROC_MARGIN
        }
    }
}

impl From<&CommandLimits> for crate::sandbox::ResourceLimits {
    fn from(limits: &CommandLimits) -> Self {
        limits.to_resource_limits()
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct RunSpec {
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub learner_env: BTreeMap<String, Vec<String>>,
    /// Extra read-only binds (a bundled toolchain root, a vendored-deps dir).
    #[serde(default)]
    pub ro_binds: Vec<String>,
    // `offline` is not a field: every run is offline, whatever a manifest says, because the sandbox
    // never grants network. Packs that still write `offline: true` deserialize unchanged (unknown
    // fields are ignored).
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct ScaffoldFile {
    pub path: String,
    pub content: String,
    /// Rewrite on every scaffold instead of create-once. True for app-owned plumbing whose bytes
    /// depend on the install location (rust's `.cargo/config.toml` vendored-sources path); false for
    /// learner content (`main.rs`) the shell must never clobber. `content` may reference `${root}`,
    /// `${vendor}`, `${ws}`; a file whose placeholders cannot all resolve is skipped.
    #[serde(default)]
    pub overwrite: bool,
}

/// The upstream-artifact digest declaration. Two honest shapes: a toolchain with per-triple bundles
/// (rust) declares a MAP of triple → digest; a single-artifact toolchain (the PrismPath wheel)
/// declares ONE digest string. Untagged so a manifest may use whichever fits. This is install-time
/// verification metadata — the run/version bridges carry it but do not consume it, so accepting both
/// keeps the terminal working for either pack shape instead of failing deserialization on a string.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(untagged)]
pub enum Sha256Spec {
    Single(String),
    PerTriple(std::collections::BTreeMap<String, String>),
}

/// How a pack's commands are confined. `Confined` (the default) is the full sandbox; `Host` runs the pack's programs
/// directly on the computer, for a pack whose tool needs what the sandbox cannot give (a GPU driver). Read only from
/// the pack's own manifest: any other value is a parse error, and the backend honors `Host` only for a toolchain
/// an installed pack declares so ([`attest_sandbox_mode`]).
#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SandboxMode {
    #[default]
    Confined,
    Host,
}

/// The toolchain's `sandbox` object: `{"mode": "confined" | "host"}`. Nothing else is accepted.
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct SandboxSpec {
    #[serde(default)]
    pub mode: SandboxMode,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Toolchain {
    /// "none" | "rust" | "python" | … — a label; behavior comes from the fields below.
    pub kind: String,
    pub id: Option<String>,
    #[serde(default)]
    pub diagnostics_format: Option<String>,
    #[serde(default)]
    pub checkpoints: Option<String>,
    #[serde(default)]
    pub debugger: Option<String>,
    /// Content-addressed bundle sha256 — the sign-off (absent for none/host). It names a directory
    /// under the resource dir, so it must be 64 lowercase hex characters (checked on deserialize).
    #[serde(default, deserialize_with = "de_sha256_hex")]
    pub hash: Option<String>,
    /// Provenance (#34, honest posture). `source_url`: the official install page a host-mode learner
    /// is pointed at / an all-in bundle discloses. `min_version`: the floor the lessons need
    /// (edition-2024 ⇒ "1.85.0"); the version check WARNS, never blocks, below it. `sha256`: the
    /// official upstream artifact digest per triple, for verifying the bundled bytes.
    #[serde(default)]
    pub source_url: Option<String>,
    #[serde(default)]
    pub min_version: Option<String>,
    #[serde(default)]
    pub sha256: Option<Sha256Spec>,
    /// "bundled" (content-addressed, in-pack) or "host". Default host.
    pub fulfill: Option<String>,
    /// Pack-relative dir holding the per-triple toolchain bytes, for bundled. Joined onto app data and
    /// resource dirs, so it must be a safe relative path (checked on deserialize).
    #[serde(default, deserialize_with = "de_pack_rel_path")]
    pub bundle_dir: Option<String>,
    /// The toolchain binary the sandbox runs, e.g. "cargo" | "python3".
    /// A plain program name, never a path (checked on deserialize): the spec reaches the backend from the webview, and a
    /// path would name a program outside the toolchain (on Windows the cage also grants the program's own folder).
    #[serde(default, deserialize_with = "de_program_name")]
    pub binary: Option<String>,
    /// Generalizes src/main.rs — the file the learner edits and runs. A workspace-relative path
    /// (checked on deserialize).
    #[serde(default, deserialize_with = "de_pack_rel_path")]
    pub entry_file: Option<String>,
    /// The observable event fired when `entry_file` is opened (rust: "main_rs_opened").
    pub entry_event: Option<String>,
    #[serde(default)]
    pub workspace_scaffold: Vec<ScaffoldFile>,
    /// The layout the workspace's files follow (e.g. "portfolio-1"). When it differs from what the
    /// workspace recorded, the learner's existing files move to `archive/` before the new scaffold is
    /// written (`portfolio::migrate_layout`); a pack that never changes layout omits it.
    #[serde(default)]
    pub workspace_layout: Option<String>,
    /// The terminal command grammar this toolchain offers. Empty ⇒ no compile loop.
    #[serde(default)]
    pub commands: Vec<ToolchainCommand>,
    pub run: Option<RunSpec>,
    /// Extra event verbs beyond the command events, for the vocabulary union.
    #[serde(default)]
    pub events: Vec<String>,
    /// How the commands are confined; absent means `confined`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sandbox: Option<SandboxSpec>,
}

/// The folder under app data that holds the developer's attestations: `attested/<pack id>/manifest.json`,
/// written by `npm run pack:place -- <pack> --install` and removed by `--uninstall`. It is not under `packs/`, so the
/// check every start makes of the installed packs (`pack::install::refuse_untrusted_installed`, which refuses a folder
/// with no kept signature) never moves it aside, and it is never listed or served as a pack.
pub const ATTESTED_DIR: &str = "attested";

/// The spec as attested: `spec` as given, except that host mode is kept only when it is the very toolchain a manifest
/// of the active pack `pack_id` declares host mode for ([`host_mode_attestation`]). The spec reaches the backend from
/// the webview, so lesson content, a learner command or a file in the workspace could otherwise claim it; a claim no
/// such manifest backs is dropped (logged). The runner's entry points do not run a spec whose claim was dropped: they go
/// through [`require_attested_sandbox_mode`], which refuses it.
pub fn attest_sandbox_mode(app_data_dir: &std::path::Path, pack_id: Option<&str>, spec: &Toolchain) -> Toolchain {
    let mut spec = spec.clone();
    if spec.host_mode() {
        if let Err(why) = host_mode_attestation(app_data_dir, pack_id, &spec) {
            log::warn!("sandbox: toolchain {:?} of pack {pack_id:?} asked for host mode, not attested: {why}", spec.id);
            spec.sandbox = None;
        }
    }
    spec
}

/// The spec a run may use, or the refusal the terminal shows. A confined spec, and a host-mode spec the active pack's
/// manifest attests ([`attest_sandbox_mode`], unchanged), are returned as attested. A spec that declares host mode
/// without that attestation is refused rather than run confined: a host-mode toolchain run in the cage fails
/// anyway, in a flood of permission errors that buries the gate's output, so the one clear message naming the cause
/// and the fix is the better result, and it is stricter, never looser. Nothing here lets a placed pack attest itself:
/// only `<app data>/packs/<id>/manifest.json` and `<app data>/attested/<id>/manifest.json` count.
pub fn require_attested_sandbox_mode(app_data_dir: &std::path::Path, pack_id: Option<&str>, spec: &Toolchain) -> Result<Toolchain, String> {
    let attested = attest_sandbox_mode(app_data_dir, pack_id, spec);
    if spec.host_mode() && !attested.host_mode() {
        log::warn!("sandbox: refused a run of toolchain {:?}: host mode is declared but not attested", spec.id);
        return Err(host_mode_unattested_message(app_data_dir, pack_id, spec));
    }
    Ok(attested)
}

/// The terminal's message for a run refused because its toolchain declares host mode and nothing attests it: the
/// cause ([`host_mode_attestation`]'s reason) and the fix.
pub fn host_mode_unattested_message(app_data_dir: &std::path::Path, pack_id: Option<&str>, spec: &Toolchain) -> String {
    let id = spec.id.as_deref().unwrap_or("(no id)");
    let why = host_mode_attestation(app_data_dir, pack_id, spec).err().unwrap_or_default();
    let pack = pack_id.filter(|p| crate::workspace::valid_pack_id(p)).unwrap_or("<pack id>");
    format!(
        "This pack's toolchain ({id}) runs outside the sandbox (host mode), and only an installed pack may do that. \
{why}, so the run was refused. \
To fix it, install the pack so its manifest is in the app's data ({}), or attest a pack you placed yourself with \
`npm run pack:place -- <pack> --install` ({}), then run the command again.",
        app_data_dir.join("packs").join(pack).join("manifest.json").display(),
        app_data_dir.join(ATTESTED_DIR).join(pack).join("manifest.json").display(),
    )
}

/// Ok when `spec` may run in host mode for the active pack `pack_id`, else the reason it may not. Host mode is bound to
/// the pack and to the whole toolchain block, not to the toolchain's id (two packs may share
/// `cpython-3.15.2`): a manifest of that pack, either the installed one (`packs/<id>/manifest.json`, a signed install
/// or the seed, checked at every start) or the developer's attestation (`attested/<id>/manifest.json`), must
/// declare host mode, and its toolchain block must be the spec the webview sent, field for field, so the binary,
/// commands, `run.env` and limits that run are the ones the manifest declares.
pub fn host_mode_attestation(app_data_dir: &std::path::Path, pack_id: Option<&str>, spec: &Toolchain) -> Result<(), String> {
    let id = spec.id.as_deref().unwrap_or("(no id)");
    let Some(pack) = pack_id else {
        return Err(format!("No pack is active, so nothing attests host mode for {id}"));
    };
    if !crate::workspace::valid_pack_id(pack) {
        return Err(format!("The active pack {pack:?} is not a valid pack id, so nothing attests host mode for {id}"));
    }
    let declared: Vec<Toolchain> = [app_data_dir.join("packs"), app_data_dir.join(ATTESTED_DIR)]
        .iter()
        .filter_map(|dir| manifest_toolchain(&dir.join(pack).join("manifest.json"), pack))
        .filter(Toolchain::host_mode)
        .collect();
    if declared.is_empty() {
        return Err(format!("No pack installed in the app's data declares host mode for {id} in pack {pack}"));
    }
    if declared.iter().any(|d| d == spec) {
        return Ok(());
    }
    Err(format!(
        "The toolchain the run asked for is not the one pack {pack}'s manifest declares host mode for: it differs in {}",
        toolchain_differences(&declared[0], spec).join(", ")
    ))
}

/// The toolchain block of the manifest at `path`, when the manifest is pack `pack`'s and the block parses.
fn manifest_toolchain(path: &std::path::Path, pack: &str) -> Option<Toolchain> {
    let text = std::fs::read_to_string(path).ok()?;
    let mut m: serde_json::Value = serde_json::from_str(&text).ok()?;
    if m["id"].as_str() != Some(pack) {
        return None;
    }
    serde_json::from_value(m["toolchain"].take()).ok()
}

/// The fields (top-level keys of the toolchain block, as both parse) in which `a` and `b` differ.
fn toolchain_differences(a: &Toolchain, b: &Toolchain) -> Vec<String> {
    let (serde_json::Value::Object(a), serde_json::Value::Object(b)) =
        (serde_json::to_value(a).unwrap_or_default(), serde_json::to_value(b).unwrap_or_default())
    else {
        return vec!["the toolchain block".into()];
    };
    let keys: std::collections::BTreeSet<&String> = a.keys().chain(b.keys()).collect();
    let differ: Vec<String> = keys.into_iter().filter(|k| a.get(*k) != b.get(*k)).cloned().collect();
    if differ.is_empty() { vec!["the toolchain block".into()] } else { differ }
}

impl Toolchain {
    /// Whether this toolchain's commands run without the sandbox (`sandbox.mode` is `host`).
    pub fn host_mode(&self) -> bool {
        self.sandbox.as_ref().is_some_and(|s| s.mode == SandboxMode::Host)
    }

    /// The command matching `name`, if the toolchain offers it — the validation gate the runner uses
    /// so a caller can never run a command the pack did not declare.
    pub fn command(&self, name: &str) -> Option<&ToolchainCommand> {
        self.commands.iter().find(|c| c.name == name)
    }

    /// Resolve command spec, with fallback for installed cargo-<name> subcommands in workspace.
    pub fn resolve_command<'a>(
        &'a self,
        command: &str,
        ws_dir: &std::path::Path,
        storage: &'a mut Option<ToolchainCommand>,
    ) -> Result<&'a ToolchainCommand, String> {
        if let Some(c) = self.command(command) {
            return Ok(c);
        }
        let tools_bin = ws_dir.join(".journeyman").join("tools").join("bin");
        let custom_binary = tools_bin.join(format!("cargo-{command}"));
        let custom_binary_exe = tools_bin.join(format!("cargo-{command}.exe"));
        if custom_binary.exists() || custom_binary_exe.exists() {
            *storage = Some(ToolchainCommand {
                name: command.to_string(),
                program: None,
                argv: vec![command.to_string()],
                passthrough_args: true,
                events: CommandEvents { rerun: None, passed: None, failed: None, ok: None, incomplete: None },
                flags: Default::default(),
                limits: None,
                prepare: None,
                success_pattern: None,
                stdout_artifacts: None, failed_artifacts: None, results_stream: None, match_args: None, aliases: None, bare_argv: None, loopback: false, env: BTreeMap::new(), priority: Default::default(),
            });
            Ok(storage.as_ref().unwrap())
        } else {
            Err(format!("command not available here: {command}"))
        }
    }
}

/// A path a pack names relative to its own directory or the workspace: relative, forward slashes, no
/// empty, `.` or `..` segment, no drive or backslash, at most 200 bytes. Dot-directories are allowed
/// (`.cargo/config.toml`). The validator's `safeRelPath` is the same rule.
pub fn pack_rel_path_ok(path: &str) -> bool {
    path.len() <= 200 && rel_path_segments_ok(path)
}

/// [`pack_rel_path_ok`] without its length cap: relative, `/`-separated, no empty, `.` or `..` segment, no drive or
/// backslash. The installer holds every archive entry and every name a signed manifest lists to it (a vendored source
/// tree's paths can be long).
pub fn rel_path_segments_ok(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains('\\')
        && !path.contains(':')
        && path.split('/').all(|seg| !seg.is_empty() && seg != "." && seg != "..")
}

/// A sha256 digest as the manifest writes it: 64 lowercase hex characters.
pub fn sha256_hex_ok(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn de_pack_rel_path<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    let v: Option<String> = Option::deserialize(d)?;
    match v {
        Some(p) if !pack_rel_path_ok(&p) => Err(serde::de::Error::custom(format!(
            "toolchain path {p:?} must be relative, with no '..', '.' or empty segment"
        ))),
        other => Ok(other),
    }
}

/// A toolchain program name: a plain file name of letters, digits and `._+-`, at most 64 characters, not `.` or `..`.
/// It is looked up in the toolchain's `bin` (or on PATH for a host toolchain), never used as a path.
pub fn program_name_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name != "."
        && name != ".."
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "._+-".contains(c))
}

fn de_program_name<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    let v: Option<String> = Option::deserialize(d)?;
    match v {
        Some(p) if !program_name_ok(&p) => Err(serde::de::Error::custom(format!(
            "toolchain program {p:?} must be a plain program name, not a path"
        ))),
        other => Ok(other),
    }
}

fn de_sha256_hex<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    let v: Option<String> = Option::deserialize(d)?;
    match v {
        Some(h) if !sha256_hex_ok(&h) => Err(serde::de::Error::custom(format!(
            "toolchain.hash {h:?} must be 64 lowercase hex characters"
        ))),
        other => Ok(other),
    }
}

/// Whether a pack's `run.ro_binds` entry may be mounted. A bind is a privileged field (it exposes host
/// files to the sandboxed child), so the only binds allowed are the toolchain's own root or vendored
/// sources and paths beneath them: the entry must START with `${root}` or `${vendor}`, followed by
/// nothing or by `/` and a relative path with no empty, `.` or `..` segment. Anything else, including
/// `${root}/../..`, a host path, or a placeholder in the middle, is never mounted. The runner and the
/// host-bundle resolver both read the list through this one rule.
pub fn ro_bind_allowed(bind: &str) -> bool {
    let rest = match bind.strip_prefix("${root}").or_else(|| bind.strip_prefix("${vendor}")) {
        Some(rest) => rest,
        None => return false,
    };
    if rest.is_empty() {
        return true;
    }
    match rest.strip_prefix('/') {
        Some(rel) => {
            !rel.contains('\\')
                && !rel.contains("${")
                && rel.split('/').all(|seg| !seg.is_empty() && seg != "." && seg != "..")
        }
        None => false,
    }
}

pub fn build_sandbox_path(
    ws_dir: &std::path::Path,
    toolchain_root: Option<&std::path::Path>,
) -> String {
    build_sandbox_path_with(ws_dir, toolchain_root, &[])
}

/// As [`build_sandbox_path`], with `extra` directories after the toolchain's own `bin` and before
/// the inherited `PATH` (the store build's Command Line Tools, `flavor::sandboxed_path_dirs`). After
/// the toolchain, so a pack's bundled `python3` still wins over the system one.
pub fn build_sandbox_path_with(
    ws_dir: &std::path::Path,
    toolchain_root: Option<&std::path::Path>,
    extra: &[std::path::PathBuf],
) -> String {
    let tools_bin = ws_dir.join(".journeyman").join("tools").join("bin");
    let mut path_entries = vec![tools_bin];
    if let Some(root) = toolchain_root {
        // bin/, and on Windows the root too, where a standalone CPython keeps python.exe.
        path_entries.extend(crate::toolchain::resolver::toolchain_bin_dirs(root));
    }
    path_entries.extend(extra.iter().cloned());
    let current_path = std::env::var_os("PATH").unwrap_or_default();
    let sep = if cfg!(windows) { ";" } else { ":" };
    let mut new_path_str = path_entries
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join(sep);
    if !current_path.is_empty() {
        new_path_str.push_str(sep);
        new_path_str.push_str(&current_path.to_string_lossy());
    }
    new_path_str
}

#[cfg(test)]
mod tests {
    use super::*;

    // Regression: a single-artifact toolchain (the PrismPath wheel) declares `sha256` as ONE digest
    // string, not a per-triple map. The terminal passes the whole manifest to `run_toolchain` /
    // `tool_version`, so a string here must deserialize — before Sha256Spec it failed with
    // "invalid type: string …, expected a map" and the terminal was dead for that pack.
    #[test]
    fn sha256_accepts_a_single_digest_string() {
        let json = r#"{
            "kind": "python",
            "binary": "python3",
            "sha256": "65162e44b5b691451043b3eb01e664b3201d0a0f6190ab0fe1e6afc7080110d8"
        }"#;
        let tc: Toolchain = serde_json::from_str(json).expect("string sha256 must deserialize");
        assert!(matches!(tc.sha256, Some(Sha256Spec::Single(_))));
    }

    // The rust shape — per-triple bundle digests — must still deserialize as a map.
    #[test]
    fn sha256_accepts_a_per_triple_map() {
        let json = r#"{
            "kind": "rust",
            "binary": "cargo",
            "sha256": { "aarch64-apple-darwin": "aa", "x86_64-unknown-linux-gnu": "bb" }
        }"#;
        let tc: Toolchain = serde_json::from_str(json).expect("map sha256 must deserialize");
        assert!(matches!(tc.sha256, Some(Sha256Spec::PerTriple(_))));
    }

    // Fields the TypeScript model declares must survive a trip through the
    // native model, or a manifest the backend hands back to the webview loses them silently.
    #[test]
    fn frontend_only_command_fields_round_trip() {
        let json = r#"{
            "kind": "python",
            "commands": [{
                "name": "run", "argv": ["run"],
                "success_pattern": "Stopped Reason:\\s*terminal",
                "stdout_artifacts": "^(gate_\\w+) ok$",
                "events": { "passed": "p", "failed": "f", "incomplete": "i" }
            }]
        }"#;
        let tc: Toolchain = serde_json::from_str(json).unwrap();
        let back = serde_json::to_value(&tc).unwrap();
        let cmd = &back["commands"][0];
        assert_eq!(cmd["success_pattern"], "Stopped Reason:\\s*terminal");
        assert_eq!(cmd["stdout_artifacts"], "^(gate_\\w+) ok$");
        assert_eq!(cmd["events"]["incomplete"], "i");
    }

    #[test]
    fn manifest_paths_and_hash_are_checked_on_deserialize() {
        let ok: Toolchain = serde_json::from_str(
            r#"{"kind":"rust","bundle_dir":"toolchain","entry_file":"receive/src/main.rs","hash":null}"#,
        )
        .expect("the shipped shapes deserialize");
        assert_eq!(ok.bundle_dir.as_deref(), Some("toolchain"));
        let digest = "a".repeat(64);
        let with_hash: Toolchain =
            serde_json::from_str(&format!(r#"{{"kind":"rust","hash":"{digest}"}}"#)).unwrap();
        assert_eq!(with_hash.hash.as_deref(), Some(digest.as_str()));

        for bad in [
            r#"{"kind":"rust","bundle_dir":"../../etc"}"#,
            r#"{"kind":"rust","bundle_dir":"/abs"}"#,
            r#"{"kind":"rust","entry_file":"a/../../b"}"#,
            r#"{"kind":"rust","entry_file":"C:/x"}"#,
            r#"{"kind":"rust","hash":"../x"}"#,
            r#"{"kind":"rust","hash":"ABC"}"#,
            // A program is a name in the toolchain, never a path: the spec comes from the webview.
            r#"{"kind":"python","binary":"/usr/bin/python3"}"#,
            r#"{"kind":"python","binary":"../../bin/sh"}"#,
            r#"{"kind":"python","binary":"C:\\Users\\x\\Documents\\a.exe"}"#,
            r#"{"kind":"python","binary":".."}"#,
            r#"{"kind":"python","commands":[{"name":"run","argv":[],"program":"/bin/sh","events":{}}]}"#,
        ] {
            assert!(serde_json::from_str::<Toolchain>(bad).is_err(), "{bad}");
        }
        for good in [
            r#"{"kind":"python","binary":"python3.13"}"#,
            r#"{"kind":"rust","binary":"cargo","commands":[{"name":"run","argv":[],"program":"rustc","events":{}}]}"#,
        ] {
            assert!(serde_json::from_str::<Toolchain>(good).is_ok(), "{good}");
        }
    }

    #[test]
    fn ro_binds_must_stay_under_the_toolchain_root_or_vendor() {
        for ok in ["${root}", "${vendor}", "${root}/site-packages", "${vendor}/a/b"] {
            assert!(ro_bind_allowed(ok), "{ok}");
        }
        for bad in [
            "/etc", "~/.ssh", "${ws}", "x${root}", "${root}/../..", "${root}/a/../../b", "${root}//a",
            "${root}/./a", "${root}a", "${vendor}/${root}", "${root}/a\\b", "",
        ] {
            assert!(!ro_bind_allowed(bad), "{bad}");
        }
    }

    // Absent is fine (host toolchains, none) — the common case.
    #[test]
    fn sha256_absent_is_none() {
        let tc: Toolchain =
            serde_json::from_str(r#"{ "kind": "none" }"#).expect("absent sha256 is valid");
        assert!(tc.sha256.is_none());
    }
}
