# Journeyman sandbox

This file describes how Journeyman confines a program it runs for you, on each platform. A program is yours, or a
pack's, or one the AI mentor wrote. The sandbox makes sure it can write only inside the workspace and cannot reach the
network beyond the computer's own loopback address.

The sandbox is part of the shell. The threat it answers is a program, yours or generated, that tries to write outside the workspace or reach the network.

## What holds on every platform

1. A hard wall-clock timeout ends a run that does not finish. The child is killed with `SIGKILL` or `TerminateProcess`.
2. A batch run keeps at most 50 KB of output. An interactive run streams through a 4 MB budget across both streams.
   Output past the budget is dropped and the run is ended with a plain message (`src/execution/output_flow.rs`).
3. Compiling and running happen inside the app-data `workspace/` folder.
4. Offline mode is forced for the build tools (for example `CARGO_NET_OFFLINE=true`).
5. Nothing a run starts outlives it. The app stops runs when it quits. A small reaper process kills them if the app
   crashes or is killed (`src/sandbox/lifetime.rs`).

## Check what confines this machine

```bash
cd app/src-tauri
cargo run --example probe              # capability tier and the sandbox profile
bash scripts/verify_sandbox.sh         # attacks the live sandbox, exits non-zero if an attack works
```

The profile (`src/sandbox/profile.rs`) says which layers are on and why one is off. Nothing can turn a layer down.

## Linux

Linux has the strongest sandbox. It combines Landlock, a seccomp filter, resource limits and a cgroup.

### Filesystem and network (Landlock, `src/sandbox/landlock.rs`)

- Read access covers essential system paths (`/usr`, `/lib`, `/lib64`, `/etc`) and the toolchain roots.
- Write access covers only the workspace. Symlinks can be made only inside it.
- `TMPDIR` is redirected inside the workspace.
- Network access is refused. In serve mode, with Landlock ABI 4 or newer, TCP on the learner ports 7870 to 7899 is
  allowed. Below ABI 4 serve mode is refused with the reason.
- Bubblewrap is a fallback. It is used when the kernel has no Landlock and `bwrap` is installed. Setting
  `JOURNEYMAN_SANDBOX=bwrap` chooses it. It runs as a separate program and is never linked. The app uses the
  system's `bwrap` on the path. The downloads do not carry it. With neither Landlock nor `bwrap`, a confined run is refused with a message that says how to install Bubblewrap. A Linux run
  never starts under resource limits alone.

### Resource limits

Each limit is set before the program starts.

- Memory per process is 1,024 MB by default (`RLIMIT_AS`). A pack may declare more, up to 8,192 MB.
- CPU time is 10 seconds (`RLIMIT_CPU`).
- A single file may be at most 50 MB (`RLIMIT_FSIZE`).
- A per-run disk budget of 512 MB by default (up to 8,192 MB) is checked after the run. Files the run wrote are
  removed, largest first, until the workspace is back under budget. Older files are never touched.
- The process count is bounded relative to the user's current tasks, with a margin of 256 (512 for a compiler's own
  commands), so a fork bomb is refused.
- Where a user systemd manager exists, each run is placed in a transient cgroup scope with a total memory cap, no swap
  and a process cap. If systemd is present but the scope cannot be made, the run is refused. Without systemd the
  per-process limits apply.

### Syscall filter (seccomp, `src/sandbox/seccomp.rs`)

A hand-written filter denies calls such as `ptrace`, `mount` and `unshare`. Sockets are limited to `AF_UNIX` outside
serve mode. A run cannot leave its process group or session, change a file owner, or type into the launching
terminal. Calls whose safety depends on memory or a process id (`chmod` and the descriptor forms, `bind`, `listen`,
and signals) are answered by a supervisor thread in the app (`src/sandbox/supervise.rs`).

- `chmod` works only on files inside the workspace.
- A server that asks for `0.0.0.0` is bound to loopback instead.
- A run can signal only its own processes. On kernels with Landlock ABI 6 the kernel scopes signals itself.
- With no supervisor the routed calls fail with `ENOSYS`. They are never allowed.
- Where Yama `ptrace_scope` is 2 or 3, the `chmod` and `bind` routes are left off. The probe says so.

### Known limits on Linux

- A client in serve mode can connect to a learner port on another host, because Landlock limits ports and not
  addresses. Nothing outside can connect in.
- Kernels older than 5.19 may repeat an emulated `kill` or fail a restarted `bind`.

## macOS

A run is wrapped in `sandbox-exec` with a profile built by `macos_sandbox_profile` (`src/sandbox/macos.rs`). It starts
from allow everything, then removes two things.

- All network access is denied, except loopback for serve mode on the learner ports.
- Writes are denied except inside the workspace, in both its given and its resolved path.

It also denies reads of common secret paths in the home folder, such as `.ssh`, `.aws`, `.gnupg` and the keychains.
Everything else stays readable so the toolchain can load its libraries.

macOS has no read-only root and no syscall filter, and `sandbox_status()` reports that. Memory limits depend on how
Darwin treats `RLIMIT_AS`, which is not enforced like Linux, so memory is not guaranteed to be capped. The timeout, the
output cap and the reaper apply.

## Windows

A run goes through `wincage`, a small program built beside the app (`wincage/`). It starts the child inside an
AppContainer.

- The container has no capabilities, so the kernel refuses outside network access.
- It can write only inside the workspace. The workspace is granted read and write. The toolchain folders are granted
  read and execute. The rest of the user profile is invisible. `TEMP` is redirected to `<workspace>/.wincage-tmp`.
- A Job Object caps memory (1,024 MB), CPU time (10 seconds) and active processes (64), and kills the whole tree when
  the job closes. Windows has no per-file size limit, so the disk guard removes an oversize file after the run.
- If the cage cannot be set up, `wincage` exits with code 121 and the program never runs uncaged. Without
  `wincage.exe` the run is limited to a timeout only, and the status says so.
- `wincage` watches the app's process. If the app dies, the cage ends the run.
- Programs in separate caged runs can reach each other over `127.0.0.1`. The Browser tab reaches a caged server
  through `wincage --fetch`, a loopback-only GET.

### Known limits on Windows

- The cage's `bind`, `listen` and UDP calls can succeed even though no traffic crosses. The firewall's built-in
  AppContainer policy drops it. Extra Windows Filtering Platform filters exist in `wincage/src/wfp.rs`, but they are
  not offered in this release (`NETWORK_FILTERS_OFFERED = false` in `src/sandbox/net_filters.rs`), and the app does not
  install them.
- The cage is tested with `cargo test -p wincage --test windows_escape` on Windows.

## Building and testing on Windows

Run commands from Python or `cmd`. Some antivirus products kill PowerShell scripts. Install Rust, the Visual Studio
2022 Build Tools with the C++ workload, Node.js and Python. Clone with `core.autocrlf=false`. Then follow the build
steps in the top-level `README.md`, run `cargo build -p wincage` and run the escape suite above.
