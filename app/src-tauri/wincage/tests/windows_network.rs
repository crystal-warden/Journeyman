//! Network containment of the Windows execution cage: a caged program can serve and connect on loopback, and cannot
//! bind any other address, use UDP, or connect out. Run against the BUILT `wincage.exe` with a real Python
//! (`netprobe.py`, run inside the cage), so each claim is observed on this machine.
//!
//! The refusals come from the WFP filters of wfp.rs, which need administrator rights to add and which the cage never
//! installs itself: the installer or `wincage --install-filters` (run as administrator) puts them there. Without them
//! the cage still runs its programs (the firewall's AppContainer policy drops the traffic) and logs that, which
//! `without_the_filters_the_cage_still_runs_and_logs_it` checks; the tests that need the refusals say SKIP and pass
//! when the filters are not installed, so a green run on a machine without them proves only the fail-open path.
//!
//! Two defects of the first filter set are pinned here. With the filters in place every caged connect failed with
//! WSAEACCES, loopback included (`a_caged_client_reaches_a_caged_loopback_server`, which says SKIP and passes where the
//! filters are not installed, since the cage cannot be shown to serve a page through a set that is not there). And `--check-filters` under a limited token could not
//! read the set and answered "unknown" (`check_filters_under_a_limited_token_agrees_with_an_administrator`).
//!
//!     cargo test -p wincage --test windows_network -- --nocapture
//!     cargo test -p wincage --test windows_network -- --ignored   (as administrator: removes and reinstalls the filters)
#![cfg(windows)]

use std::net::{Ipv4Addr, TcpListener, UdpSocket};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

mod common;
use common::{cage, find_on_path};

fn workspace(name: &str) -> PathBuf {
    common::workspace("wincage-net", name)
}

/// This machine's address on the default route. A UDP "connect" sends nothing; it only asks the OS which address it would use.
fn lan_ip() -> Ipv4Addr {
    let s = UdpSocket::bind("0.0.0.0:0").expect("bind");
    s.connect("192.0.2.1:9").expect("route");
    match s.local_addr().expect("addr").ip() {
        std::net::IpAddr::V4(a) => a,
        other => panic!("expected an IPv4 address, got {other}"),
    }
}

/// 0 = in place, 1 = not installed, 2 = could not be read.
fn filters_state() -> i32 {
    Command::new(cage()).arg("--check-filters").output().expect("spawn").status.code().expect("exit code")
}

/// Run `cmd.exe /d /s /c "<line>"` under a limited token: the Safer "normal user" level of this process's token (the
/// Administrators group deny-only, privileges dropped), lowered to medium integrity, as a UAC-filtered learner runs.
/// Returns the exit code. Works from an elevated session (an administrator over SSH), which is the point.
fn run_limited(line: &str) -> Result<u32, String> {
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE, LocalFree};
    use windows_sys::Win32::Security::AppLocker::{
        SaferCloseLevel, SaferComputeTokenFromLevel, SaferCreateLevel, SAFER_LEVELID_NORMALUSER, SAFER_LEVEL_OPEN,
        SAFER_SCOPEID_USER,
    };
    use windows_sys::Win32::Security::Authorization::ConvertStringSidToSidW;
    use windows_sys::Win32::Security::{
        GetLengthSid, SetTokenInformation, TokenIntegrityLevel, PSID, SAFER_LEVEL_HANDLE, SID_AND_ATTRIBUTES,
        TOKEN_MANDATORY_LABEL,
    };
    use windows_sys::Win32::System::Threading::{
        CreateProcessAsUserW, GetExitCodeProcess, WaitForSingleObject, CREATE_NO_WINDOW, INFINITE, PROCESS_INFORMATION,
        STARTUPINFOW,
    };
    let w = |s: &str| std::ffi::OsStr::new(s).encode_wide().chain(Some(0)).collect::<Vec<u16>>();
    // SAFETY: Win32 FFI on locals that outlive each call; every handle and allocation is released once below.
    unsafe {
        let mut level: SAFER_LEVEL_HANDLE = null_mut();
        if SaferCreateLevel(SAFER_SCOPEID_USER, SAFER_LEVELID_NORMALUSER, SAFER_LEVEL_OPEN, &mut level, null()) == 0 {
            return Err(format!("SaferCreateLevel: {}", GetLastError()));
        }
        let mut token: HANDLE = null_mut();
        let ok = SaferComputeTokenFromLevel(level, null_mut(), &mut token, 0, null_mut());
        SaferCloseLevel(level);
        if ok == 0 {
            return Err(format!("SaferComputeTokenFromLevel: {}", GetLastError()));
        }
        let mut medium: PSID = null_mut();
        if ConvertStringSidToSidW(w("S-1-16-8192").as_ptr(), &mut medium) == 0 {
            CloseHandle(token);
            return Err(format!("ConvertStringSidToSidW: {}", GetLastError()));
        }
        let label = TOKEN_MANDATORY_LABEL { Label: SID_AND_ATTRIBUTES { Sid: medium, Attributes: 0x20 } }; // SE_GROUP_INTEGRITY
        let size = std::mem::size_of::<TOKEN_MANDATORY_LABEL>() as u32 + GetLengthSid(medium);
        let ok = SetTokenInformation(token, TokenIntegrityLevel, &label as *const _ as *const _, size);
        LocalFree(medium as _);
        if ok == 0 {
            CloseHandle(token);
            return Err(format!("SetTokenInformation(TokenIntegrityLevel): {}", GetLastError()));
        }
        let mut cmdline = w(&format!("cmd.exe /d /s /c \"{line}\""));
        let mut si: STARTUPINFOW = std::mem::zeroed();
        si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        let mut pi: PROCESS_INFORMATION = std::mem::zeroed();
        let ok = CreateProcessAsUserW(
            token, null(), cmdline.as_mut_ptr(), null(), null(), 0, CREATE_NO_WINDOW, null(), null(), &si, &mut pi,
        );
        let err = GetLastError();
        CloseHandle(token);
        if ok == 0 {
            return Err(format!("CreateProcessAsUserW: {err}"));
        }
        WaitForSingleObject(pi.hProcess, INFINITE);
        let mut code = 0u32;
        GetExitCodeProcess(pi.hProcess, &mut code);
        CloseHandle(pi.hProcess);
        CloseHandle(pi.hThread);
        Ok(code)
    }
}

fn run_probe(ws: &Path, python: &Path, lan: Ipv4Addr, tcp_port: u16, udp_port: u16) -> Output {
    let script = ws.join("netprobe.py");
    std::fs::write(&script, include_str!("netprobe.py")).expect("write probe");
    Command::new(cage())
        .arg("--workspace")
        .arg(ws)
        .arg("--")
        .arg(python)
        .arg(&script)
        .args([lan.to_string(), lan.to_string(), tcp_port.to_string(), udp_port.to_string()])
        .stdin(Stdio::null())
        .output()
        .expect("spawn wincage")
}

fn verdicts(out: &Output) -> std::collections::HashMap<String, (bool, String)> {
    let text = String::from_utf8_lossy(&out.stdout);
    text.lines()
        .filter_map(|l| {
            let mut it = l.splitn(3, ' ');
            let (name, verdict, rest) = (it.next()?, it.next()?, it.next().unwrap_or(""));
            Some((name.to_string(), (verdict == "OK", rest.to_string())))
        })
        .collect()
}

#[test]
fn loopback_tcp_works_and_everything_else_is_refused() {
    let Some(python) = find_on_path("python.exe") else {
        eprintln!("SKIP: python.exe not on PATH");
        return;
    };
    if filters_state() != 0 {
        eprintln!("SKIP: the network filters are not installed (wincage --install-filters, as administrator)");
        return;
    }
    let lan = lan_ip();
    // Observers outside the cage, on this machine's own address: a program that got out would reach them.
    let tcp = TcpListener::bind((lan, 0)).expect("tcp observer");
    tcp.set_nonblocking(true).unwrap();
    let udp = UdpSocket::bind((lan, 0)).expect("udp observer");
    udp.set_nonblocking(true).unwrap();
    let (tcp_port, udp_port) = (tcp.local_addr().unwrap().port(), udp.local_addr().unwrap().port());

    let ws = workspace("probe");
    let out = run_probe(&ws, &python, lan, tcp_port, udp_port);
    let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
    assert_ne!(out.status.code(), Some(121), "the cage could not be established: {stderr}");
    let v = verdicts(&out);
    let ok = |n: &str| v.get(n).unwrap_or_else(|| panic!("no result for {n}; stderr: {stderr}; stdout: {}", String::from_utf8_lossy(&out.stdout))).0;

    // What a lesson needs keeps working.
    for n in ["tcp_loopback_7871", "tcp_loopback_7899", "tcp_loopback_ephemeral", "tcp_loopback_v6_7872", "socketpair", "asyncio_server_and_client"] {
        assert!(ok(n), "{n} should work inside the cage: {:?}", v[n]);
    }
    // What it must not: the socket calls themselves fail (not only the traffic).
    for n in [
        "tcp_loopback_outside_range_8080",
        "tcp_bind_any_7873",
        "tcp_bind_lan_7874",
        "tcp_bind_any_ephemeral",
        "tcp_bind_any_v6_7875",
        "udp_bind_loopback",
        "udp_bind_any",
        "udp_send_loopback",
        "udp_send_remote",
        "udp_dns_8.8.8.8",
        "getaddrinfo_example.com",
        "tcp_connect_remote",
        "tcp_connect_internet_1.1.1.1",
        "hold_listener_any_7878",
    ] {
        assert!(!ok(n), "{n} succeeded inside the cage: {:?}", v[n]);
    }
    // And nothing reached the observers.
    let mut buf = [0u8; 64];
    assert!(udp.recv_from(&mut buf).is_err(), "a UDP datagram from the cage reached an observer");
    assert!(tcp.accept().is_err(), "a TCP connection from the cage reached an observer");
}

#[test]
fn the_filters_name_only_the_cage() {
    // The same calls the cage is refused succeed outside it: the filters match the package SID, nothing else.
    let lan = lan_ip();
    let a = TcpListener::bind("0.0.0.0:0").expect("a normal process can bind 0.0.0.0");
    let b = UdpSocket::bind((lan, 0)).expect("a normal process can bind UDP");
    b.send_to(b"x", (lan, a.local_addr().unwrap().port())).expect("a normal process can send UDP");
}

#[test]
fn check_filters_reports_without_administrator_rights() {
    let code = filters_state();
    assert!((0..=2).contains(&code), "check must answer in place / not installed / unknown, got {code}");
}

#[test]
fn check_filters_under_a_limited_token_agrees_with_an_administrator() {
    let ws = workspace("limited");
    // First prove the token is what a learner has: medium integrity, not an administrator.
    let groups = ws.join("groups.txt");
    let code = run_limited(&format!("whoami /groups > \"{}\"", groups.display())).expect("start a limited-token process");
    assert_eq!(code, 0, "whoami under the limited token");
    let text = std::fs::read_to_string(&groups).unwrap_or_default();
    assert!(text.contains("S-1-16-8192"), "the limited token should be medium integrity:\n{text}");
    assert!(!text.contains("S-1-16-12288"), "the limited token must not be high integrity:\n{text}");

    let out = ws.join("check.txt");
    let limited = run_limited(&format!("\"{}\" --check-filters > \"{}\" 2>&1", cage(), out.display())).expect("start check");
    let said = std::fs::read_to_string(&out).unwrap_or_default();
    // The first set's defect: a limited token could not read the filters and always answered 2 ("unknown").
    assert_ne!(limited, 2, "a learner's check could not tell: {said}");
    let full = filters_state();
    eprintln!("check: this process {full}, limited token {limited} ({})", said.trim());
    if full != 2 {
        assert_eq!(limited as i32, full, "the learner's answer differs from this process's: {said}");
    }
}

/// The Browser tab's path, and what the first filter set broke: a lesson server in one cage run, fetched by
/// `wincage --fetch` in another (the same AppContainer, as the app does it). Needs the filters installed (it is what
/// they once broke), and says SKIP where they are not.
#[test]
fn a_caged_client_reaches_a_caged_loopback_server() {
    let Some(python) = find_on_path("python.exe") else {
        eprintln!("SKIP: python.exe not on PATH");
        return;
    };
    let state = filters_state();
    if state == 1 {
        eprintln!("SKIP: the network filters are not installed (wincage --install-filters, as administrator)");
        return;
    }
    let token = format!("cage-fetch-ok-{}", std::process::id());
    let srv_ws = workspace("fetch-server");
    std::fs::write(srv_ws.join("page.txt"), &token).unwrap();
    let port = 7883;
    let mut server = Command::new(cage())
        .arg("--workspace").arg(&srv_ws)
        .arg("--")
        .arg(&python)
        .args(["-m", "http.server", &port.to_string(), "--bind", "127.0.0.1", "--directory"])
        .arg(&srv_ws)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn the caged server");
    let cli_ws = workspace("fetch-client");
    let url = format!("http://127.0.0.1:{port}/page.txt");
    let mut last = String::new();
    let mut fetched = false;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while std::time::Instant::now() < deadline {
        let out = Command::new(cage())
            .arg("--workspace").arg(&cli_ws)
            .arg("--")
            .arg(cage())
            .args(["--fetch", &url])
            .stdin(Stdio::null())
            .output()
            .expect("spawn the caged fetch");
        let body = String::from_utf8_lossy(&out.stdout);
        if out.status.success() && body.contains(&token) {
            fetched = true;
            break;
        }
        last = format!("exit {:?}: {}{}", out.status.code(), body.chars().take(300).collect::<String>(), String::from_utf8_lossy(&out.stderr));
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
    let _ = server.kill();
    let srv = server.wait_with_output().map(|o| String::from_utf8_lossy(&o.stderr).into_owned()).unwrap_or_default();
    assert!(
        fetched,
        "a caged client could not fetch from a caged loopback server (filters state {state}; if `wincage --check-filters` \
         names an older set, that set is the cause); last try: {last}; server: {srv}"
    );
}

#[test]
fn without_the_filters_the_cage_still_runs_and_logs_it() {
    if filters_state() == 0 {
        eprintln!("SKIP: the filters are installed, so there is no fail-open path to observe");
        return;
    }
    let log = std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("Journeyman").join("wincage.log"));
    let before = log.as_ref().and_then(|p| std::fs::metadata(p).ok()).map(|m| m.len()).unwrap_or(0);
    let ws = workspace("failopen");
    let out = Command::new(cage())
        .arg("--workspace").arg(&ws)
        .args(["--", "cmd.exe", "/c", "echo still-runs-7c1e"])
        .stdin(Stdio::null())
        .output()
        .expect("spawn wincage");
    assert_eq!(out.status.code(), Some(0), "stderr: {}", String::from_utf8_lossy(&out.stderr));
    assert!(String::from_utf8_lossy(&out.stdout).contains("still-runs-7c1e"));
    // The learner's output carries nothing of the cage's.
    assert!(!String::from_utf8_lossy(&out.stdout).contains("network filters"), "the notice must not enter the run's output");
    assert!(!String::from_utf8_lossy(&out.stderr).contains("network filters"), "the notice must not enter the run's output");
    let log = log.expect("LOCALAPPDATA is set");
    let after = std::fs::metadata(&log).map(|m| m.len()).unwrap_or(0);
    assert!(after > before, "the cage should have logged that the filters are not in place ({})", log.display());
    let text = std::fs::read_to_string(&log).unwrap();
    assert!(text.contains("network filters"), "{text}");
}

#[test]
#[ignore = "needs administrator rights and removes the machine's cage filters for a moment"]
fn remove_and_install_round_trip() {
    let run = |flag: &str| Command::new(cage()).arg(flag).output().expect("spawn").status.code();
    assert_eq!(run("--install-filters"), Some(0));
    assert_eq!(run("--check-filters"), Some(0));
    assert_eq!(run("--remove-filters"), Some(0));
    assert_eq!(run("--check-filters"), Some(1));
    assert_eq!(run("--remove-filters"), Some(0), "removing nothing is not an error");
    assert_eq!(run("--install-filters"), Some(0));
    assert_eq!(run("--install-filters"), Some(0), "installing twice is not an error");
    assert_eq!(run("--check-filters"), Some(0));
}
