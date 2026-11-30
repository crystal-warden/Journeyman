//! `wincage --fetch <url>`: one HTTP GET to a learner's own server, made from INSIDE the cage.
//!
//! Windows isolates loopback for AppContainers: a process outside the container (the app's Browser tab) cannot
//! reach a server a learner's program runs inside it, while processes inside it reach one another. So the app does
//! not cross that boundary from outside: it runs `wincage --workspace … -- wincage.exe --fetch <url>`, this mode runs
//! as the caged program, and the raw HTTP response comes back on stdout, over the run's own pipe.
//!
//! Only `http://` to 127.0.0.1, localhost or [::1] is fetched. Anything else is refused with exit 2. The response is
//! at most `MAX_BYTES`, read until the server closes (the request says `Connection: close`). Dependency-free.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

pub const MAX_BYTES: usize = 16 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(10);

/// A loopback URL, split: host as written, port, and the path with its query (always starting with `/`).
#[derive(Debug, PartialEq)]
pub struct Target {
    pub host: String,
    pub port: u16,
    pub path: String,
}

pub fn parse(url: &str) -> Result<Target, String> {
    let rest = url.strip_prefix("http://").ok_or("only http:// is fetched")?;
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let (host, port) = if let Some(v6) = authority.strip_prefix('[') {
        let end = v6.find(']').ok_or("an IPv6 host needs a closing ]")?;
        (format!("[{}]", &v6[..end]), v6[end + 1..].strip_prefix(':').ok_or("a port is required")?)
    } else {
        let (h, p) = authority.rsplit_once(':').ok_or("a port is required")?;
        (h.to_string(), p)
    };
    if !matches!(host.as_str(), "127.0.0.1" | "localhost" | "[::1]") {
        return Err(format!("{host} is not this computer: only 127.0.0.1, localhost and [::1] are fetched"));
    }
    let port: u16 = port.parse().map_err(|_| format!("{port} is not a port"))?;
    if path.contains(['\r', '\n', ' ']) {
        return Err("the path holds a space or a line break".into());
    }
    Ok(Target { host, port, path: path.to_string() })
}

pub fn request(t: &Target) -> String {
    format!(
        "GET {} HTTP/1.1\r\nHost: {}:{}\r\nUser-Agent: Journeyman-Browser\r\nAccept: */*\r\nConnection: close\r\n\r\n",
        t.path, t.host, t.port
    )
}

/// Fetch and write the raw response to `out`; the exit status: 0 a response, 2 a refused URL, 3 a failed fetch.
pub fn run(url: &str, out: &mut impl Write) -> i32 {
    let t = match parse(url) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("wincage --fetch: {e}");
            return 2;
        }
    };
    let host = t.host.trim_start_matches('[').trim_end_matches(']');
    let addr = match (host, t.port).to_socket_addrs().ok().and_then(|mut a| a.next()) {
        Some(a) => a,
        None => {
            eprintln!("wincage --fetch: cannot resolve {host}");
            return 3;
        }
    };
    let result = (|| -> std::io::Result<Vec<u8>> {
        let mut s = TcpStream::connect_timeout(&addr, TIMEOUT)?;
        s.set_read_timeout(Some(TIMEOUT))?;
        s.write_all(request(&t).as_bytes())?;
        let mut body = Vec::new();
        s.take(MAX_BYTES as u64 + 1).read_to_end(&mut body)?;
        Ok(body)
    })();
    match result {
        Ok(bytes) if bytes.len() > MAX_BYTES => {
            eprintln!("wincage --fetch: the response is over {} MB", MAX_BYTES / 1024 / 1024);
            3
        }
        Ok(bytes) => {
            if out.write_all(&bytes).and_then(|_| out.flush()).is_err() {
                return 3;
            }
            0
        }
        Err(e) => {
            eprintln!("wincage --fetch: {url}: {e}");
            3
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_urls_parse_and_others_are_refused() {
        assert_eq!(parse("http://127.0.0.1:7871/a/b?c=1").unwrap(),
                   Target { host: "127.0.0.1".into(), port: 7871, path: "/a/b?c=1".into() });
        assert_eq!(parse("http://localhost:8000").unwrap().path, "/");
        assert_eq!(parse("http://[::1]:9000/x").unwrap().host, "[::1]");
        for bad in ["https://127.0.0.1:1/", "http://example.com:80/", "http://10.0.0.1:80/", "http://127.0.0.1/",
                    "http://127.0.0.1:99999/", "http://127.0.0.1:80/a b"] {
            assert!(parse(bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn fetches_a_page_from_a_local_server() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut c, _) = listener.accept().unwrap();
            let mut req = [0u8; 1024];
            let n = c.read(&mut req).unwrap();
            assert!(String::from_utf8_lossy(&req[..n]).starts_with("GET /hello HTTP/1.1\r\n"));
            c.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\nhi").unwrap();
        });
        let mut out = Vec::new();
        assert_eq!(run(&format!("http://127.0.0.1:{port}/hello"), &mut out), 0);
        server.join().unwrap();
        assert!(out.starts_with(b"HTTP/1.1 200 OK\r\n") && out.ends_with(b"\r\n\r\nhi"));
    }

    #[test]
    fn a_closed_port_is_a_failed_fetch_not_a_crash() {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        assert_eq!(run(&format!("http://127.0.0.1:{port}/"), &mut Vec::new()), 3);
    }
}
