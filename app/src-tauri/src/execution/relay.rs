//! The copy between a TCP socket and a unix socket that sandboxed serve mode runs on both sides of the sandbox boundary.
//!
//! The outside half (`serve.rs`) forwards a browser's TCP connection to the unix socket in the workspace, and the inside
//! half (`src/bin/serve_bridge.rs`) forwards that socket to the learner's server on loopback. Both copy bytes the same
//! way, so this one file serves both. The bridge is a standalone program that runs inside the sandbox and must not link
//! the app's library (that would make it depend on the app's graphical libraries), so it includes this file by path.
//! Nothing here uses anything but the standard library.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::os::unix::net::UnixStream;

/// The write half of a proxied socket, closed when its direction ends. Each copy thread holds a duplicate (`try_clone`)
/// of the socket the other thread writes to, so dropping one handle never sends end-of-file while the other lives. A
/// server that ends its answer by closing the connection (HTTP/1.0, no Content-Length) then left the browser waiting
/// until it timed out (2026-10-27, reproduced: 10 s timeout before, 6 ms with this).
pub trait HalfClose: Write {
  fn close_write(&self);
}

impl HalfClose for TcpStream {
  fn close_write(&self) {
    let _ = self.shutdown(std::net::Shutdown::Write);
  }
}

impl HalfClose for UnixStream {
  fn close_write(&self) {
    let _ = self.shutdown(std::net::Shutdown::Write);
  }
}

/// Copy `from` to `to` on its own thread until either side ends, then close the write half of `to`.
pub fn pipe(mut from: impl Read + Send + 'static, mut to: impl HalfClose + Send + 'static) {
  std::thread::spawn(move || {
    let mut buf = [0u8; 16 * 1024];
    loop {
      match from.read(&mut buf) {
        Ok(0) | Err(_) => break,
        Ok(n) => {
          if to.write_all(&buf[..n]).is_err() {
            break;
          }
        }
      }
    }
    to.close_write();
  });
}

/// Connect a TCP socket and a unix socket both ways, each direction on its own thread. A socket that cannot be
/// duplicated is dropped, which closes both.
pub fn spawn_pipe_pair(tcp: TcpStream, unix: UnixStream) {
  let (Ok(tcp_r), Ok(unix_r)) = (tcp.try_clone(), unix.try_clone()) else { return };
  pipe(tcp_r, unix);
  pipe(unix_r, tcp);
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::net::TcpListener;
  use std::time::Duration;

  #[test]
  fn an_answer_that_ends_by_closing_reaches_the_browser_as_end_of_file() {
    // The learner's side writes an HTTP/1.0 answer and closes; the browser must see the whole body and then EOF,
    // while it still holds its own end open (it never half-closes after its request).
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let mut browser = TcpStream::connect(addr).unwrap();
    let (proxied, _) = listener.accept().unwrap();
    let (bridge_end, mut learner_end) = UnixStream::pair().unwrap();
    spawn_pipe_pair(proxied, bridge_end);
    browser.write_all(b"GET / HTTP/1.1\r\n\r\n").unwrap();
    let mut request = [0u8; 18];
    learner_end.read_exact(&mut request).unwrap();
    learner_end.write_all(b"HTTP/1.0 200 OK\r\n\r\nhello").unwrap();
    learner_end.shutdown(std::net::Shutdown::Both).unwrap();
    drop(learner_end);
    browser.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let mut answer = Vec::new();
    browser.read_to_end(&mut answer).expect("end of file within five seconds, not a timeout");
    assert!(answer.ends_with(b"hello"));
  }
}
