//! wincage — the Windows execution cage, shaped like `bwrap`: an exec wrapper the shell puts in
//! front of a learner's command.
//!
//!     wincage --workspace <dir> [--allow <dir>]... [--mem-mb N] [--cpu-secs N] [--procs N]
//!             -- <program> [args...]
//!
//! Two guarantees, matching what `sandbox-exec` gives on macOS:
//!   * **no network** — the child runs in an AppContainer with ZERO capabilities; without
//!     `internetClient`/`privateNetworkClientServer` the kernel's filtering platform refuses outbound connects.
//!     On top of that, WFP filters on the container's package SID (wfp.rs) refuse `bind`, `listen`, `connect`
//!     and UDP for everything but loopback TCP. They are installed once with administrator rights; when they are
//!     not there the cage still runs (the firewall's AppContainer policy drops the traffic anyway) and logs that
//!     on every run.
//!   * **workspace-only writes** — an AppContainer can touch only what is ACL'd to its SID. The
//!     workspace is granted read/write (inheritable); `--allow` directories and the program's own
//!     directory are granted read/execute. Everything else in the user profile is invisible; system directories stay readable via the built-in
//!     "ALL APPLICATION PACKAGES" ACE.
//!
//! Plus the limits the Unix side gets from rlimits, via a Job Object: process memory, per-job CPU
//! time, active process count, and KILL_ON_JOB_CLOSE — so when the shell's wall-clock timeout kills
//! `wincage`, the whole process tree dies with it. stdio is inherited, so the shell's pipes work
//! unchanged and the child's exit code passes through.
//!
//! One rule above all: **if the cage cannot be established, the program does not run.** Every
//! failure path exits with `EXIT_CAGE_FAILED` (121) and a `wincage:` line on stderr. A required
//! execution condition is refused with a reason, never silently degraded — the shell reads 121 as
//! "the cage failed", distinct from "the program failed".
//!
//! `wincage --fetch <url>` is a second mode: the program the app runs inside the cage to fetch a learner's page for
//! the Browser tab, since Windows keeps processes outside the container off its loopback (fetch.rs).
//!
//! Off Windows this binary is a stub that exits 2 (its fetch mode works, for tests), so the package builds everywhere.

mod fetch;
#[cfg(windows)]
mod wfp;

/// `wincage --fetch <url>`: the program the app runs INSIDE the cage to fetch a learner's page (fetch.rs).
fn fetch_mode() -> Option<i32> {
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() != Some("--fetch") {
        return None;
    }
    let url = args.next().unwrap_or_default();
    Some(fetch::run(&url, &mut std::io::stdout().lock()))
}

#[cfg(not(windows))]
fn main() {
    if let Some(code) = fetch_mode() {
        std::process::exit(code);
    }
    eprintln!("wincage: Windows-only execution cage (AppContainer + Job Object); nothing to do on this OS");
    std::process::exit(2);
}

#[cfg(windows)]
fn main() {
    if let Some(code) = fetch_mode() {
        std::process::exit(code);
    }
    if let Some(code) = filter_mode() {
        std::process::exit(code);
    }
    std::process::exit(cage::run());
}

/// `wincage --install-filters | --remove-filters | --request-install-filters | --check-filters`: manage the network
/// filters (wfp.rs). Install and remove need administrator rights and are what the installer runs;
/// `--request-install-filters` asks for them through a UAC prompt and runs `--install-filters` elevated (what the app's
/// Settings uses); the check works for anyone (a limited token reads the install's registry marker, wfp.rs). Exit 0 =
/// done / in place, 1 = (check) not in place, 2 = (check) could not be read, 121 = failed.
#[cfg(windows)]
fn filter_mode() -> Option<i32> {
    let arg = std::env::args().nth(1)?;
    let result = match arg.as_str() {
        "--install-filters" => wfp::install().map(|_| "network filters installed"),
        "--remove-filters" => wfp::remove().map(|_| "network filters removed"),
        "--request-install-filters" => elevate::run_self_elevated("--install-filters").map(|_| "network filters installed"),
        "--check-filters" => {
            let (status, how) = wfp::check();
            return Some(match status {
                wfp::Status::InPlace => {
                    println!("wincage: network filters are in place ({how})");
                    0
                }
                wfp::Status::Missing => {
                    println!("wincage: network filters are NOT installed ({how})");
                    1
                }
                wfp::Status::Unknown(e) => {
                    println!("wincage: cannot tell whether the network filters are installed: {e}");
                    2
                }
            });
        }
        _ => return None,
    };
    Some(match result {
        Ok(msg) => {
            println!("wincage: {msg}");
            0
        }
        Err(e) => {
            eprintln!("wincage: {e}");
            EXIT_FILTERS_FAILED
        }
    })
}

#[cfg(windows)]
const EXIT_FILTERS_FAILED: i32 = 121;

/// Run this same executable again with a UAC prompt (the "runas" verb) and wait for it.
#[cfg(windows)]
mod elevate {
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::null;

    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_CANCELLED};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE};
    use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

    fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    pub fn run_self_elevated(flag: &str) -> Result<(), String> {
        let exe = std::env::current_exe().map_err(|e| format!("cannot find wincage.exe: {e}"))?;
        let verb = wide(std::ffi::OsStr::new("runas"));
        let file = wide(exe.as_os_str());
        let params = wide(std::ffi::OsStr::new(flag));
        // SAFETY: SHELLEXECUTEINFOW is integers and pointers; all-zero is valid and the fields below are the ones the
        // call reads. The three wide strings are NUL-terminated locals that outlive the call. The process handle that
        // SEE_MASK_NOCLOSEPROCESS returns is waited on and closed once.
        unsafe {
            let mut info: SHELLEXECUTEINFOW = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
            info.fMask = SEE_MASK_NOCLOSEPROCESS;
            info.lpVerb = verb.as_ptr();
            info.lpFile = file.as_ptr();
            info.lpParameters = params.as_ptr();
            info.lpDirectory = null();
            info.nShow = SW_HIDE;
            if ShellExecuteExW(&mut info) == 0 {
                let e = GetLastError();
                return Err(if e == ERROR_CANCELLED {
                    "administrator approval was declined, so the network filters were not installed".to_string()
                } else {
                    format!("could not ask for administrator approval (win32 error {e})")
                });
            }
            WaitForSingleObject(info.hProcess, INFINITE);
            let mut code: u32 = 1;
            GetExitCodeProcess(info.hProcess, &mut code);
            CloseHandle(info.hProcess);
            if code == 0 {
                Ok(())
            } else {
                Err(format!("the elevated install failed (exit {code})"))
            }
        }
    }
}

#[cfg(windows)]
mod cage {
    use std::ffi::{c_void, OsStr, OsString};
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, LocalFree, SetHandleInformation, ERROR_SUCCESS, GENERIC_ALL,
        GENERIC_EXECUTE, GENERIC_READ, HANDLE, HANDLE_FLAG_INHERIT, HLOCAL, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::Security::Authorization::{
        GetNamedSecurityInfoW, GetSecurityInfo, SetEntriesInAclW, SetNamedSecurityInfoW, SetSecurityInfo,
        EXPLICIT_ACCESS_W, GRANT_ACCESS, NO_MULTIPLE_TRUSTEE, REVOKE_ACCESS, SE_FILE_OBJECT, SE_WINDOW_OBJECT,
        TRUSTEE_IS_SID, TRUSTEE_IS_UNKNOWN, TRUSTEE_W,
    };
    use windows_sys::Win32::Security::Isolation::{
        CreateAppContainerProfile, DeriveAppContainerSidFromAppContainerName,
    };
    use windows_sys::Win32::Security::{
        EqualSid, GetAce, ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION,
        INHERITED_ACE, INHERIT_ONLY_ACE, NO_INHERITANCE, OBJECT_INHERIT_ACE, PSECURITY_DESCRIPTOR, PSID,
        SECURITY_CAPABILITIES, SUB_CONTAINERS_AND_OBJECTS_INHERIT,
    };
    use windows_sys::Win32::System::Console::{
        GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
    };
    use windows_sys::Win32::System::StationsAndDesktops::{
        CloseDesktop, CloseWindowStation, CreateDesktopW, CreateWindowStationW, GetProcessWindowStation,
        GetUserObjectInformationW, OpenWindowStationW, SetProcessWindowStation, UOI_NAME,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
        JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION, JOB_OBJECT_LIMIT_JOB_TIME,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
    };
    use windows_sys::Win32::System::Threading::{
        CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess,
        InitializeProcThreadAttributeList, OpenProcess, ResumeThread, TerminateProcess, UpdateProcThreadAttribute,
        WaitForMultipleObjects, WaitForSingleObject, CREATE_SUSPENDED, EXTENDED_STARTUPINFO_PRESENT, INFINITE,
        LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
        PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
        PROCESS_SYNCHRONIZE, STARTF_USESTDHANDLES, STARTUPINFOEXW,
    };


    /// "The cage could not be established" — distinct from any exit code the program could return
    /// on its own (cmd.exe/cargo/python never use 121), so the shell can tell the two apart.
    pub const EXIT_CAGE_FAILED: i32 = 121;
    /// One profile per machine user; the SID derives from the name, so every run shares it and the
    /// ACL grants persist across runs (re-granting the same ACE is idempotent).
    const PROFILE: &str = "Journeyman.Cage.v1";
    /// HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS): the profile from a previous run.
    const HRESULT_ALREADY_EXISTS: i32 = 0x800700B7_u32 as i32;

    struct Opts {
        workspace: PathBuf,
        allow: Vec<PathBuf>,
        mem_mb: u64,
        cpu_secs: u64,
        procs: u32,
        /// The app's process id, so the cage can end the run when the app ends however it ends — not only when the
        /// shell's wall clock kills the cage. Without it the cage waited on the child alone and a killed app orphaned
        /// a caged program (audit 2.19).
        parent: Option<u32>,
        program: PathBuf,
        args: Vec<OsString>,
    }

    fn parse() -> Result<Opts, String> {
        let mut it = std::env::args_os().skip(1);
        let (mut workspace, mut allow, mut program, mut args) = (None, Vec::new(), None, Vec::new());
        let (mut mem_mb, mut cpu_secs, mut procs) = (2048u64, 120u64, 64u32);
        let mut parent: Option<u32> = None;
        let num = |v: Option<OsString>, flag: &str| -> Result<u64, String> {
            v.and_then(|s| s.to_str().and_then(|s| s.parse().ok())).ok_or_else(|| format!("{flag} needs a number"))
        };
        while let Some(a) = it.next() {
            match a.to_str() {
                Some("--workspace") => workspace = it.next().map(PathBuf::from),
                Some("--allow") => allow.push(it.next().map(PathBuf::from).ok_or("--allow needs a directory")?),
                Some("--mem-mb") => mem_mb = num(it.next(), "--mem-mb")?,
                Some("--cpu-secs") => cpu_secs = num(it.next(), "--cpu-secs")?,
                Some("--procs") => procs = num(it.next(), "--procs")? as u32,
                Some("--parent") => parent = Some(num(it.next(), "--parent")? as u32),
                Some("--") => {
                    program = it.next().map(PathBuf::from);
                    args = it.collect();
                    break;
                }
                _ => return Err(format!("unexpected argument {:?} (expected a flag, or `--` before the program)", a)),
            }
        }
        Ok(Opts {
            workspace: workspace.ok_or("--workspace <dir> is required")?,
            allow,
            mem_mb,
            cpu_secs,
            procs,
            parent,
            program: program.ok_or("no program given after `--`")?,
            args,
        })
    }

    fn wide(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    fn last_err(what: &str) -> String {
        // SAFETY: GetLastError takes nothing and reads this thread's last-error value.
        format!("{what} (win32 error {})", unsafe { GetLastError() })
    }

    pub fn run() -> i32 {
        let opts = match parse() {
            Ok(o) => o,
            Err(e) => {
                eprintln!("wincage: {e}");
                return EXIT_CAGE_FAILED;
            }
        };
        // SAFETY: `cage` is unsafe only because it is Win32 FFI throughout; it is called once, on this thread, with the
        // parsed options, and every pointer it hands Windows is to a local that outlives the call using it (see its notes).
        match unsafe { cage(&opts) } {
            Ok(code) => code,
            Err(e) => {
                eprintln!(
                    "wincage: cage NOT established — {e}; refusing to run `{}` uncaged",
                    opts.program.display()
                );
                EXIT_CAGE_FAILED
            }
        }
    }

    /// Say, in the cage's log, that the network filters are not in place. Every run, not once: the log is for whoever
    /// reads it later. Best effort; the learner's output is never touched (lesson gates compare it).
    fn note_net_filters(status: crate::wfp::Status) {
        use crate::wfp::Status;
        let line = match status {
            Status::InPlace => return,
            Status::Missing => "network filters are NOT installed: bind and UDP calls are not refused, only the firewall's AppContainer policy drops the traffic; an administrator can add the filters with `wincage.exe --install-filters`".to_string(),
            Status::Unknown(e) => format!("could not tell whether the network filters are installed ({e}); running as if they are not"),
        };
        let Some(dir) = std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("Journeyman")) else { return };
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("wincage.log");
        // A log that never grows without bound: start over past 256 KB.
        if std::fs::metadata(&path).map(|m| m.len() > 256 * 1024).unwrap_or(false) {
            let _ = std::fs::remove_file(&path);
        }
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            use std::io::Write;
            let _ = writeln!(f, "[unix {secs}] pid {} wincage: {line}", std::process::id());
        }
    }

    /// The AppContainer's SID: create the profile, or derive the SID of the one that exists.
    ///
    /// # Safety
    /// Win32 FFI over local, NUL-terminated strings that outlive the calls. The SID is allocated by Windows and never
    /// freed: the cage process uses it until it exits, moments later.
    unsafe fn container_sid() -> Result<PSID, String> {
        let name = wide(OsStr::new(PROFILE));
        let display = wide(OsStr::new("Journeyman execution cage"));
        let desc = wide(OsStr::new("Runs learner code with no network and workspace-only writes."));
        let mut sid: PSID = null_mut();
        let hr = CreateAppContainerProfile(name.as_ptr(), display.as_ptr(), desc.as_ptr(), null(), 0, &mut sid);
        if hr == 0 {
            return Ok(sid);
        }
        if hr == HRESULT_ALREADY_EXISTS {
            let hr = DeriveAppContainerSidFromAppContainerName(name.as_ptr(), &mut sid);
            if hr == 0 {
                return Ok(sid);
            }
            return Err(format!("DeriveAppContainerSidFromAppContainerName: HRESULT {hr:#010x}"));
        }
        Err(format!("CreateAppContainerProfile: HRESULT {hr:#010x}"))
    }

    /// Add one inheritable ACE granting `mask` to the container SID on `path`, keeping every existing ACE. Skipped when
    /// an earlier run's grant is still there (the container's SID is the same every run): setting the ACL walks every
    /// file below to propagate it, which made each caged run of the Python interpreter (8,957 files) take 4.6 s
    /// instead of 0.02 s (measured 2026-10-20).
    ///
    /// # Safety
    /// `sid` is a valid SID (from `container_sid`) for the length of the call.
    unsafe fn grant(path: &Path, sid: PSID, mask: u32) -> Result<(), String> {
        if granted(path, sid, mask) {
            return Ok(());
        }
        set_access(path, sid, mask, GRANT_ACCESS)
    }

    /// Remove every ACE for the container SID on `path` (the earlier grant, and its inherited copies below). Skipped
    /// when the folder holds none, for the same reason: a revoke walks the whole tree too.
    ///
    /// # Safety
    /// As for `grant`.
    unsafe fn revoke(path: &Path, sid: PSID) -> Result<(), String> {
        if explicit_aces(path, sid).map(|aces| aces.is_empty()).unwrap_or(false) {
            return Ok(());
        }
        set_access(path, sid, 0, REVOKE_ACCESS)
    }

    /// Generic rights as a file's ACL stores them (FILE_GENERIC_READ and its kin): Windows writes a grant of GR,GE as
    /// an effective (RX) entry plus an inherit-only (GR,GE) one.
    fn file_rights(mask: u32) -> u32 {
        let mut out = mask & 0x0FFF_FFFF;
        if mask & GENERIC_READ != 0 {
            out |= 0x0012_0089;
        }
        if mask & 0x4000_0000 != 0 {
            out |= 0x0012_0116; // GENERIC_WRITE
        }
        if mask & GENERIC_EXECUTE != 0 {
            out |= 0x0012_00A0;
        }
        if mask & GENERIC_ALL != 0 {
            out |= 0x001F_01FF;
        }
        out
    }

    /// The container's own (not inherited) allow entries on `path`, as (rights, flags); None when the ACL cannot be read.
    ///
    /// # Safety
    /// `sid` is a valid SID. The ACL pointer GetNamedSecurityInfoW returns points into the security descriptor it
    /// allocates, so every ACE is read before that descriptor is freed. GetAce yields a pointer into the ACL; an ACE
    /// of type 0 is an ACCESS_ALLOWED_ACE, whose SID starts at `SidStart`, inside the same ACE.
    unsafe fn explicit_aces(path: &Path, sid: PSID) -> Option<Vec<(u32, u8)>> {
        let p = wide(path.as_os_str());
        let mut acl: *mut ACL = null_mut();
        let mut sd: PSECURITY_DESCRIPTOR = null_mut();
        let e = GetNamedSecurityInfoW(
            p.as_ptr(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
            null_mut(), null_mut(), &mut acl, null_mut(), &mut sd,
        );
        if e != ERROR_SUCCESS || acl.is_null() {
            if !sd.is_null() {
                LocalFree(sd as HLOCAL);
            }
            return None;
        }
        let mut found = Vec::new();
        for i in 0..(*acl).AceCount as u32 {
            let mut ace: *mut c_void = null_mut();
            if GetAce(acl, i, &mut ace) == 0 || ace.is_null() {
                continue;
            }
            let header = &*(ace as *const ACE_HEADER);
            if header.AceType != 0 || header.AceFlags as u32 & INHERITED_ACE != 0 {
                continue; // not ACCESS_ALLOWED, or inherited from above
            }
            let allowed = &*(ace as *const ACCESS_ALLOWED_ACE);
            let ace_sid = &allowed.SidStart as *const u32 as PSID;
            if EqualSid(ace_sid, sid) != 0 {
                found.push((allowed.Mask, header.AceFlags));
            }
        }
        LocalFree(sd as HLOCAL);
        Some(found)
    }

    /// Whether `path` already grants `mask` to the container, both to itself and to everything below it.
    ///
    /// # Safety
    /// As for `explicit_aces`.
    unsafe fn granted(path: &Path, sid: PSID, mask: u32) -> bool {
        let want = file_rights(mask);
        let Some(aces) = explicit_aces(path, sid) else { return false };
        let covers = |m: u32| file_rights(m) & want == want;
        let inherit = (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE) as u8;
        let itself = aces.iter().any(|&(m, f)| f & INHERIT_ONLY_ACE as u8 == 0 && covers(m));
        let below = aces.iter().any(|&(m, f)| f & inherit == inherit && covers(m));
        itself && below
    }

    /// # Safety
    /// `sid` is a valid SID for the call. `old` points into `sd`, which Windows allocated; SetEntriesInAclW allocates
    /// `new`; both are freed once with LocalFree after their last use. `ptstrName` holds the SID because the trustee
    /// form is TRUSTEE_IS_SID, as the API defines.
    unsafe fn set_access(path: &Path, sid: PSID, mask: u32, mode: windows_sys::Win32::Security::Authorization::ACCESS_MODE) -> Result<(), String> {
        let mut p = wide(path.as_os_str());
        let mut old: *mut ACL = null_mut();
        let mut sd: PSECURITY_DESCRIPTOR = null_mut();
        let e = GetNamedSecurityInfoW(
            p.as_ptr(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
            null_mut(), null_mut(), &mut old, null_mut(), &mut sd,
        );
        if e != ERROR_SUCCESS {
            return Err(format!("GetNamedSecurityInfoW `{}` (win32 error {e})", path.display()));
        }
        let ea = EXPLICIT_ACCESS_W {
            grfAccessPermissions: mask,
            grfAccessMode: mode,
            grfInheritance: SUB_CONTAINERS_AND_OBJECTS_INHERIT,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: sid as *mut u16,
            },
        };
        let mut new: *mut ACL = null_mut();
        let e = SetEntriesInAclW(1, &ea, old, &mut new);
        if e != ERROR_SUCCESS {
            LocalFree(sd as HLOCAL);
            return Err(format!("SetEntriesInAclW `{}` (win32 error {e})", path.display()));
        }
        let e = SetNamedSecurityInfoW(
            p.as_mut_ptr(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
            null_mut(), null_mut(), new, null_mut(),
        );
        LocalFree(new as HLOCAL);
        LocalFree(sd as HLOCAL);
        if e != ERROR_SUCCESS {
            return Err(format!("SetNamedSecurityInfoW `{}` (win32 error {e})", path.display()));
        }
        Ok(())
    }


    // Access rights for window stations and desktops (WinUser.h), as plain numbers so the masks read as what they grant.
    const READ_CONTROL: u32 = 0x0002_0000;
    const WRITE_DAC: u32 = 0x0004_0000;
    const WINSTA_ENUMDESKTOPS: u32 = 0x0001;
    const WINSTA_READATTRIBUTES: u32 = 0x0002;
    const WINSTA_ACCESSGLOBALATOMS: u32 = 0x0020;
    const WINSTA_ENUMERATE: u32 = 0x0100;
    const DESKTOP_READOBJECTS: u32 = 0x0001;
    const DESKTOP_CREATEWINDOW: u32 = 0x0002;
    const DESKTOP_CREATEMENU: u32 = 0x0004;
    const DESKTOP_ENUMERATE: u32 = 0x0040;
    const DESKTOP_WRITEOBJECTS: u32 = 0x0080;
    /// The caged program's own desktop, inside the caller's window station.
    const CAGE_DESKTOP: &str = "Journeyman.Cage.v1";

    /// Add one ACE granting `mask` to the container SID on a window station or desktop, keeping every existing ACE.
    ///
    /// # Safety
    /// `h` is an open window station or desktop handle with WRITE_DAC, `sid` a valid SID.
    unsafe fn grant_window_object(h: HANDLE, sid: PSID, mask: u32) -> Result<(), String> {
        set_window_access(h, sid, mask, GRANT_ACCESS)
    }

    /// # Safety
    /// As for `set_access`, on an open window-object handle with READ_CONTROL and WRITE_DAC.
    unsafe fn set_window_access(h: HANDLE, sid: PSID, mask: u32, mode: windows_sys::Win32::Security::Authorization::ACCESS_MODE) -> Result<(), String> {
        let mut old: *mut ACL = null_mut();
        let mut sd: PSECURITY_DESCRIPTOR = null_mut();
        let e = GetSecurityInfo(h, SE_WINDOW_OBJECT, DACL_SECURITY_INFORMATION, null_mut(), null_mut(), &mut old, null_mut(), &mut sd);
        if e != ERROR_SUCCESS {
            return Err(format!("GetSecurityInfo (win32 error {e})"));
        }
        let ea = EXPLICIT_ACCESS_W {
            grfAccessPermissions: mask,
            grfAccessMode: mode,
            grfInheritance: NO_INHERITANCE,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: sid as *mut u16,
            },
        };
        let mut new: *mut ACL = null_mut();
        let e = SetEntriesInAclW(1, &ea, old, &mut new);
        if e != ERROR_SUCCESS {
            LocalFree(sd as HLOCAL);
            return Err(format!("SetEntriesInAclW (win32 error {e})"));
        }
        let e = SetSecurityInfo(h, SE_WINDOW_OBJECT, DACL_SECURITY_INFORMATION, null_mut(), null_mut(), new, null_mut());
        LocalFree(new as HLOCAL);
        LocalFree(sd as HLOCAL);
        if e != ERROR_SUCCESS {
            return Err(format!("SetSecurityInfo (win32 error {e})"));
        }
        Ok(())
    }

    /// The name of a window station or desktop.
    ///
    /// # Safety
    /// `h` is an open window station or desktop handle. The first call only asks the size (in bytes); the buffer is
    /// then at least that many bytes (u16s rounded up), and the second call writes within it.
    unsafe fn object_name(h: HANDLE) -> Option<Vec<u16>> {
        let mut needed: u32 = 0;
        GetUserObjectInformationW(h, UOI_NAME, null_mut(), 0, &mut needed);
        if needed == 0 {
            return None;
        }
        let mut buf = vec![0u16; (needed as usize).div_ceil(2)];
        if GetUserObjectInformationW(h, UOI_NAME, buf.as_mut_ptr() as *mut c_void, needed, &mut needed) == 0 {
            return None;
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        buf.truncate(len);
        Some(buf)
    }

    /// A window station and desktop of the cage's own. Without them, any program that loads user32 (directly, or
    /// through COM or Python's _ctypes) fails at start with STATUS_DLL_INIT_FAILED (0xC0000142): an AppContainer
    /// cannot open the caller's desktop (measured 2026-10-19 on Windows 11: uv, a venv's launcher and `import ctypes`
    /// all failed caged). The first fix granted the container read access to the caller's window station, WinSta0;
    /// that grant lasts until sign-out, and after it every new WebView2 in the session drew a blank page, the app's
    /// own included (its GPU process crashed in a loop; measured 2026-10-20). So the cage now makes a private window
    /// station per run, grants the container only that and the desktop inside it, and takes back any grant an
    /// earlier build left on the caller's. Best effort: on failure the program starts as before, and the handles
    /// returned are null. Returns the desktop's full name for STARTUPINFO, `<station>\<desktop>`.
    ///
    /// # Safety
    /// `sid` is a valid SID. Every name passed is a NUL-terminated local that outlives its call; every handle opened is
    /// closed on each failure path, and the two returned are the caller's to close. It switches this process's window
    /// station only for the CreateDesktopW call and switches back at once; the cage is single-threaded, so nothing
    /// else runs meanwhile.
    unsafe fn cage_desktop(sid: PSID) -> (HANDLE, HANDLE, Option<Vec<u16>>) {
        let original = GetProcessWindowStation();
        if let Some(mut name) = object_name(original as HANDLE) {
            name.push(0);
            let writable = OpenWindowStationW(name.as_ptr(), 0, READ_CONTROL | WRITE_DAC) as HANDLE;
            if !writable.is_null() {
                let _ = set_window_access(writable, sid, 0, REVOKE_ACCESS);
                CloseWindowStation(writable as _);
            }
        }
        let station_name = format!("Journeyman.Cage.{}", std::process::id());
        let sn = wide(OsStr::new(&station_name));
        // WINSTA_ALL_ACCESS for the cage process itself, which creates the desktop inside it.
        let station = CreateWindowStationW(sn.as_ptr(), 0, 0x037F | READ_CONTROL | WRITE_DAC, null()) as HANDLE;
        if station.is_null() {
            return (null_mut(), null_mut(), None);
        }
        let station_mask = WINSTA_ENUMDESKTOPS | WINSTA_READATTRIBUTES | WINSTA_ACCESSGLOBALATOMS | WINSTA_ENUMERATE | READ_CONTROL;
        if grant_window_object(station, sid, station_mask).is_err() {
            CloseWindowStation(station as _);
            return (null_mut(), null_mut(), None);
        }
        // A desktop is created in the calling process's window station: switch to the private one for the call.
        if SetProcessWindowStation(station as _) == 0 {
            CloseWindowStation(station as _);
            return (null_mut(), null_mut(), None);
        }
        let name = wide(OsStr::new(CAGE_DESKTOP));
        let desk = CreateDesktopW(
            name.as_ptr(), null(), null(), 0,
            READ_CONTROL | WRITE_DAC | DESKTOP_READOBJECTS | DESKTOP_CREATEWINDOW | DESKTOP_CREATEMENU
                | DESKTOP_ENUMERATE | DESKTOP_WRITEOBJECTS,
            null(),
        ) as HANDLE;
        SetProcessWindowStation(original);
        if desk.is_null() {
            CloseWindowStation(station as _);
            return (null_mut(), null_mut(), None);
        }
        let mask = READ_CONTROL | DESKTOP_READOBJECTS | DESKTOP_CREATEWINDOW | DESKTOP_CREATEMENU | DESKTOP_ENUMERATE
            | DESKTOP_WRITEOBJECTS;
        if grant_window_object(desk, sid, mask).is_err() {
            CloseDesktop(desk as _);
            CloseWindowStation(station as _);
            return (null_mut(), null_mut(), None);
        }
        let mut full: Vec<u16> = OsStr::new(&station_name).encode_wide().collect();
        full.push(b'\\' as u16);
        full.extend(OsStr::new(CAGE_DESKTOP).encode_wide());
        full.push(0);
        (desk, station, Some(full))
    }

    /// # Safety
    /// `h` is a handle this process owns, or null/invalid (when a standard stream is absent), in which case the call
    /// fails harmlessly and the handle is passed on unchanged.
    unsafe fn inheritable(h: HANDLE) -> HANDLE {
        SetHandleInformation(h, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
        h
    }

    /// One argument, quoted by the MSVC C runtime's rules (the ones every Windows program parses
    /// its command line with): quote when needed, double backslashes that precede a quote,
    /// backslash-escape embedded quotes.
    fn push_quoted(out: &mut Vec<u16>, a: &OsStr) {
        let s: Vec<u16> = a.encode_wide().collect();
        let (sp, tab, q, bs) = (b' ' as u16, b'\t' as u16, b'"' as u16, b'\\' as u16);
        if !s.is_empty() && !s.iter().any(|&c| c == sp || c == tab || c == q) {
            out.extend(s);
            return;
        }
        out.push(q);
        let mut pending = 0usize;
        for &c in &s {
            if c == bs {
                pending += 1;
                continue;
            }
            if c == q {
                out.extend(std::iter::repeat_n(bs, pending * 2 + 1));
                pending = 0;
                out.push(c);
                continue;
            }
            out.extend(std::iter::repeat_n(bs, pending));
            pending = 0;
            out.push(c);
        }
        out.extend(std::iter::repeat_n(bs, pending * 2));
        out.push(q);
    }

    fn command_line(program: &Path, args: &[OsString]) -> Vec<u16> {
        let mut out = Vec::new();
        push_quoted(&mut out, program.as_os_str());
        for a in args {
            out.push(b' ' as u16);
            push_quoted(&mut out, a);
        }
        out.push(0);
        out
    }

    /// `\\?\C:\dir` as `C:\dir`. The app hands over canonical paths, which Windows writes in this raw form; a
    /// program started with one as its folder (or its own path) inherits it, and the raw form does not accept `/`:
    /// `tempfile.mkdtemp()` + `'/f'` failed with "Invalid argument", and with it pytest's cache and `venv`'s pip
    /// (measured 2026-10-19). Only plain drive paths short enough for the ordinary form are changed.
    fn plain(p: &Path) -> PathBuf {
        let s = p.as_os_str().to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            let b = rest.as_bytes();
            if b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\' && rest.len() < 248 {
                return PathBuf::from(rest);
            }
        }
        p.to_path_buf()
    }

    /// # Safety
    /// Win32 FFI throughout; the notes below say why each pointer is valid for as long as Windows uses it. Handles and
    /// the attribute list are released on the success path; failure paths return at once and the process exits right
    /// after, which releases what is left.
    unsafe fn cage(o: &Opts) -> Result<i32, String> {
        // Network containment filters (wfp.rs): a missing or unreadable set is logged and the run goes on, because the
        // AppContainer and the firewall's policy already drop the traffic (measured); the app tells the learner once.
        note_net_filters(crate::wfp::status());
        let sid = container_sid()?;
        let canon = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());

        // Grants. The workspace is the only writable place; everything the program must READ is
        // granted explicitly — an AppContainer sees nothing in the user profile by default.
        grant(&o.workspace, sid, GENERIC_ALL)?;
        let mut readable: Vec<PathBuf> = o.allow.clone();
        if let Some(dir) = o.program.parent().filter(|d| !d.as_os_str().is_empty()) {
            readable.push(dir.to_path_buf());
        }
        // Earlier cages granted the machine's Rust folders to every program, and a grant outlives the run: take it
        // back unless this run names the folder itself (a Rust toolchain does, through --allow).
        let profile = std::env::var_os("USERPROFILE").map(PathBuf::from);
        let rust_homes = [
            std::env::var_os("CARGO_HOME").map(PathBuf::from).or_else(|| profile.as_ref().map(|p| p.join(".cargo"))),
            std::env::var_os("RUSTUP_HOME").map(PathBuf::from).or_else(|| profile.as_ref().map(|p| p.join(".rustup"))),
        ];
        for home in rust_homes.into_iter().flatten().filter(|h| h.is_dir()) {
            if !o.allow.iter().any(|a| canon(a) == canon(&home)) {
                let _ = revoke(&home, sid);
            }
        }
        // Nothing else: the caller names every other readable directory with --allow. The machine's Rust folders used
        // to be granted to every caged program, so a Python lesson's code could start `cargo` (cargo is not run from Python
        // content); the app now passes them for Rust toolchains only.
        for dir in readable.iter().filter(|d| d.is_dir()) {
            grant(dir, sid, GENERIC_READ | GENERIC_EXECUTE)?;
        }
        // The container cannot write the user's %TEMP%; give the toolchain one inside the workspace.
        let tmp = plain(&o.workspace).join(".wincage-tmp");
        std::fs::create_dir_all(&tmp).map_err(|e| format!("create {}: {e}", tmp.display()))?;
        std::env::set_var("TEMP", &tmp);
        std::env::set_var("TMP", &tmp);

        // Zero capabilities: no internetClient, no privateNetworkClientServer — no sockets.
        let mut caps = SECURITY_CAPABILITIES {
            AppContainerSid: sid,
            Capabilities: null_mut(),
            CapabilityCount: 0,
            Reserved: 0,
        };
        // The standard streams are the only handles the program inherits. CreateProcessW with bInheritHandles set hands
        // the child EVERY inheritable handle of this process, and this process inherits whatever the app (and anything
        // in it: WebView2, a driver) left inheritable; a handle needs no access check to use, so one to a file or a
        // pipe outside the cage would have reached past its ACLs. PROC_THREAD_ATTRIBUTE_HANDLE_LIST limits inheritance
        // to the handles named. Each must be inheritable, and named once (stdout and stderr are often one pipe).
        let mut std_handles: Vec<HANDLE> = Vec::with_capacity(3);
        for h in [GetStdHandle(STD_INPUT_HANDLE), GetStdHandle(STD_OUTPUT_HANDLE), GetStdHandle(STD_ERROR_HANDLE)] {
            if !h.is_null() && h != INVALID_HANDLE_VALUE && !std_handles.contains(&h) {
                std_handles.push(inheritable(h));
            }
        }
        let attributes = if std_handles.is_empty() { 1 } else { 2 };
        let mut size: usize = 0;
        InitializeProcThreadAttributeList(null_mut(), attributes, 0, &mut size);
        // The attribute list holds pointers, so its buffer must be pointer-aligned: a Vec<u8> is only promised 1-byte
        // alignment (its allocation happened to be aligned). u64s give 8, and at least `size` bytes.
        let mut buf = vec![0u64; size.div_ceil(8).max(1)];
        // SAFETY: `buf` outlives every use of `list` (it lives to the end of this function, after
        // DeleteProcThreadAttributeList), and holds at least the `size` bytes Windows asked for.
        let list = buf.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
        if InitializeProcThreadAttributeList(list, attributes, 0, &mut size) == 0 {
            return Err(last_err("InitializeProcThreadAttributeList"));
        }
        // SAFETY: the list stores a pointer to `caps`, not a copy, so `caps` must outlive CreateProcessW: it lives to the
        // end of this function.
        if UpdateProcThreadAttribute(
            list, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES as usize,
            &mut caps as *mut SECURITY_CAPABILITIES as *const c_void,
            std::mem::size_of::<SECURITY_CAPABILITIES>(), null_mut(), null(),
        ) == 0 {
            return Err(last_err("UpdateProcThreadAttribute(SECURITY_CAPABILITIES)"));
        }
        // SAFETY: as for `caps`: the list keeps a pointer into `std_handles`, which lives to the end of this function.
        if !std_handles.is_empty()
            && UpdateProcThreadAttribute(
                list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                std_handles.as_ptr() as *const c_void,
                std::mem::size_of_val(std_handles.as_slice()), null_mut(), null(),
            ) == 0
        {
            return Err(last_err("UpdateProcThreadAttribute(HANDLE_LIST)"));
        }

        // SAFETY: STARTUPINFOEXW is a C struct of integers, handles and pointers; all-zero is its documented empty value.
        let mut si: STARTUPINFOEXW = std::mem::zeroed();
        si.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        si.StartupInfo.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
        si.StartupInfo.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
        si.StartupInfo.hStdError = GetStdHandle(STD_ERROR_HANDLE);
        si.lpAttributeList = list;
        let (desktop, station, mut desktop_name) = cage_desktop(sid);
        // `desktop_name` stays bound (and so allocated) to the end of the function, past CreateProcessW, which reads it.
        if let Some(n) = desktop_name.as_mut() {
            si.StartupInfo.lpDesktop = n.as_mut_ptr();
        }

        let mut cmdline = command_line(&plain(&o.program), &o.args);
        // The program starts where the caller started this cage (a learner's `cd sub`), when that is inside the
        // workspace; anywhere else, at the workspace's top. It used to start at the top always.
        let start = std::env::current_dir()
            .ok()
            .map(|d| canon(&d))
            .filter(|d| d.starts_with(canon(&o.workspace)))
            .unwrap_or_else(|| o.workspace.clone());
        let cwd = wide(plain(&start).as_os_str());
        // SAFETY: PROCESS_INFORMATION is plain handles and ids; all-zero is valid. CreateProcessW gets a mutable,
        // NUL-terminated command line (it may write to it), a NUL-terminated folder, and `si`, `list`, `caps` and the
        // desktop name, all alive for the call.
        let mut pi: PROCESS_INFORMATION = std::mem::zeroed();
        // Suspended, so the limits are in force before the first instruction runs.
        // Inherit only what the handle list names (nothing at all when there are no standard streams).
        if CreateProcessW(
            null(), cmdline.as_mut_ptr(), null(), null(), if std_handles.is_empty() { 0 } else { 1 },
            EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED,
            null(), cwd.as_ptr(), &si.StartupInfo, &mut pi,
        ) == 0 {
            return Err(last_err(&format!("CreateProcessW `{}`", o.program.display())));
        }

        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            TerminateProcess(pi.hProcess, 1);
            return Err(last_err("CreateJobObjectW"));
        }
        // SAFETY: a C struct of integers; all-zero means "no limits" until the fields below are set.
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            | JOB_OBJECT_LIMIT_PROCESS_MEMORY
            | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
            | JOB_OBJECT_LIMIT_JOB_TIME
            | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
        // Saturating: a huge --mem-mb or --cpu-secs means "as much as can be said", never a wrapped small limit (or a
        // panic in a debug build).
        info.ProcessMemoryLimit = usize::try_from(o.mem_mb.saturating_mul(1024 * 1024)).unwrap_or(usize::MAX);
        info.BasicLimitInformation.ActiveProcessLimit = o.procs;
        info.BasicLimitInformation.PerJobUserTimeLimit =
            i64::try_from(o.cpu_secs.saturating_mul(10_000_000)).unwrap_or(i64::MAX); // 100 ns units
        if SetInformationJobObject(
            job, JobObjectExtendedLimitInformation,
            &info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION as *const c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0 {
            let e = last_err("SetInformationJobObject");
            TerminateProcess(pi.hProcess, 1);
            return Err(e);
        }
        if AssignProcessToJobObject(job, pi.hProcess) == 0 {
            let e = last_err("AssignProcessToJobObject");
            TerminateProcess(pi.hProcess, 1);
            return Err(e);
        }
        ResumeThread(pi.hThread);
        DeleteProcThreadAttributeList(list);

        // Wait on the child, and on the app if we were told its pid, so a killed app ends the run at once rather than
        // leaving the cage waiting forever (audit 2.19). WaitForMultipleObjects wakes on whichever happens first.
        let parent_handle: HANDLE = o
            .parent
            .filter(|p| *p != 0)
            .map(|p| OpenProcess(PROCESS_SYNCHRONIZE, 0, p))
            .filter(|h| !h.is_null())
            .unwrap_or(null_mut());
        let mut code: u32 = 0;
        if parent_handle.is_null() {
            WaitForSingleObject(pi.hProcess, INFINITE);
            GetExitCodeProcess(pi.hProcess, &mut code);
        } else {
            let handles = [pi.hProcess, parent_handle];
            let which = WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE);
            if which == WAIT_OBJECT_0 {
                // The program ended: its exit code passes through.
                GetExitCodeProcess(pi.hProcess, &mut code);
            } else {
                // The app ended first: kill the whole caged tree and report the cage ended it.
                TerminateJobObject(job, 1);
                code = EXIT_CAGE_FAILED as u32;
            }
            CloseHandle(parent_handle);
        }
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        CloseHandle(job); // KILL_ON_JOB_CLOSE: any straggler the program spawned dies here
        if !desktop.is_null() {
            CloseDesktop(desktop as _);
        }
        if !station.is_null() {
            CloseWindowStation(station as _);
        }
        Ok(code as i32)
    }
}
