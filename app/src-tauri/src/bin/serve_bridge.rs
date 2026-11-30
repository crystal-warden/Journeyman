//! serve-bridge — the inside half of Journeyman's sandboxed serve mode.
//!
//! Runs INSIDE the bwrap sandbox (copied into the learner workspace, executed there). It:
//!   1. brings the network namespace's loopback up (bwrap leaves `lo` down; inside the userns
//!      this process holds CAP_NET_ADMIN over its own netns, so an ioctl suffices),
//!   2. spawns the learner's command (`cargo run`), inheriting the sandbox env,
//!   3. accepts connections on a unix socket in the workspace (the ONE thing that crosses the
//!      sandbox boundary — the workspace directory is already the rw bind) and proxies each one
//!      to 127.0.0.1:<port> inside the namespace.
//!
//! The learner's server binds loopback exactly as the book wrote it; the app's outside half
//! forwards a real TCP port to the unix socket, so a real browser reaches it. Egress for
//! learner code remains impossible: the namespace has no interfaces but `lo`, and this bridge
//! only ever CONNECTS inward.
//!
//! Exits when the learner's process exits, with its status.

#[cfg(not(unix))]
fn main() {
  eprintln!("serve_bridge: the inside half of serve mode is unix-only (unix sockets + a Linux network namespace)");
  std::process::exit(2);
}

// The socket copy shared with serve mode's outside half (src/execution/relay.rs). Included by path because this program
// runs inside the sandbox and must stay standalone, not link the app's library and its graphical libraries.
#[cfg(unix)]
#[path = "../execution/relay.rs"]
mod relay;

#[cfg(unix)]
fn main() {
  imp::main()
}

#[cfg(unix)]
mod imp {
use crate::relay::spawn_pipe_pair;
use std::net::TcpStream;
use std::os::unix::net::UnixListener;
use std::process::{exit, Command};
use std::time::Duration;

fn lo_up() -> Result<(), String> {
  // Modern bubblewrap raises `lo` in the new network namespace itself, so the common case is
  // "already up" — check FIRST, because the redundant set is what needs CAP_NET_ADMIN we
  // deliberately do not have. Only if lo is genuinely down do we attempt the ioctl, and only
  // then is failure fatal.
  // SAFETY: plain socket and ioctl calls on a socket this block opens and closes on every path. `ifreq` is a C struct
  // of integers and byte arrays, so all-zero is a valid value; the name "lo\0" (3 bytes) fits its 16-byte field.
  // SIOCGIFFLAGS fills the flags member of the union, which is the member read and then written back.
  #[cfg(target_os = "linux")]
  unsafe {
    let fd = libc::socket(libc::AF_INET, libc::SOCK_DGRAM, 0);
    if fd < 0 {
      return Err("socket() for ifconfig failed".into());
    }
    let mut ifr: libc::ifreq = std::mem::zeroed();
    for (i, b) in b"lo\0".iter().enumerate() {
      ifr.ifr_name[i] = *b as libc::c_char;
    }
    if libc::ioctl(fd, libc::SIOCGIFFLAGS, &mut ifr) < 0 {
      libc::close(fd);
      return Err("SIOCGIFFLAGS failed".into());
    }
    if ifr.ifr_ifru.ifru_flags & libc::IFF_UP as libc::c_short != 0 {
      libc::close(fd);
      return Ok(()); // bwrap already brought it up
    }
    ifr.ifr_ifru.ifru_flags |= (libc::IFF_UP | libc::IFF_RUNNING) as libc::c_short;
    if libc::ioctl(fd, libc::SIOCSIFFLAGS, &ifr) < 0 {
      libc::close(fd);
      return Err("lo is down and cannot be raised (no CAP_NET_ADMIN)".into());
    }
    libc::close(fd);
  }
  Ok(())
}


pub fn main() {
  let args: Vec<String> = std::env::args().skip(1).collect();
  let sep = args.iter().position(|a| a == "--").unwrap_or_else(|| {
    eprintln!("usage: serve-bridge --sock <path> --port <p> -- <cmd> [args...]");
    exit(2);
  });
  let (opts, cmdline) = args.split_at(sep);
  let cmdline = &cmdline[1..];
  let sock = opts
    .windows(2)
    .find(|w| w[0] == "--sock")
    .map(|w| w[1].clone())
    .expect("--sock");
  let port: u16 = opts
    .windows(2)
    .find(|w| w[0] == "--port")
    .and_then(|w| w[1].parse().ok())
    .expect("--port");

  if let Err(e) = lo_up() {
    eprintln!("[serve-bridge] {e}");
    exit(3);
  }

  let _ = std::fs::remove_file(&sock);
  let listener = UnixListener::bind(&sock).unwrap_or_else(|e| {
    eprintln!("[serve-bridge] cannot bind {sock}: {e}");
    exit(3);
  });

  let mut child = Command::new(&cmdline[0])
    .args(&cmdline[1..])
    .spawn()
    .unwrap_or_else(|e| {
      eprintln!("[serve-bridge] cannot spawn {:?}: {e}", cmdline);
      exit(3);
    });

  // The bridge lives exactly as long as the learner's process.
  std::thread::spawn(move || {
    for conn in listener.incoming() {
      let Ok(unix_side) = conn else { continue };
      // The server may still be compiling — retry the inward connection briefly.
      let mut tcp_side = None;
      for _ in 0..600 {
        match TcpStream::connect(("127.0.0.1", port)) {
          Ok(s) => {
            tcp_side = Some(s);
            break;
          }
          Err(_) => std::thread::sleep(Duration::from_millis(100)),
        }
      }
      let Some(tcp_side) = tcp_side else {
        eprintln!("[serve-bridge] nothing listening on 127.0.0.1:{port}");
        continue;
      };
      spawn_pipe_pair(tcp_side, unix_side);
    }
  });

  let status = child.wait().expect("wait on learner process");
  exit(status.code().unwrap_or(1));
}
}
