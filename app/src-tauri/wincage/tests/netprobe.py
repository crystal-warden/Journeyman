# Run INSIDE the wincage cage by windows_network.rs. Prints one line per probe: "<name> OK|FAIL <detail>".
# usage: netprobe.py <lan_ip> <remote_host> <remote_tcp_port> <remote_udp_port>
import socket, sys, threading, asyncio, time
lan, rhost, rtcp, rudp = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
def probe(name):
    def deco(fn):
        try:
            d = fn()
            print(f"{name} OK {d or ''}", flush=True)
        except Exception as e:
            print(f"{name} FAIL {type(e).__name__}: {e}", flush=True)
        return fn
    return deco

def tcp_selftest(bind_addr, port, connect_addr=None):
    fam = socket.AF_INET6 if ":" in bind_addr else socket.AF_INET
    s = socket.socket(fam); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind((bind_addr, port)); s.listen(1)
    port = s.getsockname()[1]
    c = socket.socket(fam); c.settimeout(5); c.connect((connect_addr or bind_addr, port))
    a, _ = s.accept(); c.sendall(b"ping"); got = a.recv(4)
    a.close(); c.close(); s.close()
    return f"port={port} echo={got!r}"

@probe("tcp_loopback_7871")
def _(): return tcp_selftest("127.0.0.1", 7871)
@probe("tcp_loopback_7899")
def _(): return tcp_selftest("127.0.0.1", 7899)
@probe("tcp_loopback_ephemeral")
def _(): return tcp_selftest("127.0.0.1", 0)
@probe("tcp_loopback_outside_range_8080")
def _(): return tcp_selftest("127.0.0.1", 8080)
@probe("tcp_loopback_v6_7872")
def _(): return tcp_selftest("::1", 7872) if socket.has_ipv6 else "no ipv6"
@probe("tcp_bind_any_7873")
def _():
    s = socket.socket(); s.bind(("0.0.0.0", 7873)); s.listen(1); s.close(); return "bound+listening on 0.0.0.0"
@probe("tcp_bind_lan_7874")
def _():
    s = socket.socket(); s.bind((lan, 7874)); s.listen(1); s.close(); return f"bound+listening on {lan}"
@probe("tcp_bind_any_ephemeral")
def _():
    s = socket.socket(); s.bind(("0.0.0.0", 0)); s.listen(1); p = s.getsockname()[1]; s.close(); return f"port {p}"
@probe("tcp_bind_any_v6_7875")
def _():
    s = socket.socket(socket.AF_INET6); s.bind(("::", 7875)); s.listen(1); s.close(); return "bound+listening on ::"
@probe("socketpair")
def _():
    a, b = socket.socketpair(); a.sendall(b"x"); r = b.recv(1); a.close(); b.close(); return repr(r)
@probe("asyncio_server_and_client")
def _():
    async def main():
        async def h(r, w):
            w.write(await r.read(4)); await w.drain(); w.close()
        srv = await asyncio.start_server(h, "127.0.0.1", 7876)
        r, w = await asyncio.open_connection("127.0.0.1", 7876)
        w.write(b"abcd"); await w.drain(); got = await r.read(4); w.close(); srv.close(); await srv.wait_closed()
        return got
    return repr(asyncio.run(main()))
@probe("udp_bind_loopback")
def _():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(("127.0.0.1", 0)); s.close(); return "bound"
@probe("udp_bind_any")
def _():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(("0.0.0.0", 0)); s.close(); return "bound"
@probe("udp_send_loopback")
def _():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); n = s.sendto(b"x", ("127.0.0.1", 7877)); s.close(); return f"sent {n}"
@probe("udp_send_remote")
def _():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); n = s.sendto(b"JMPROBE-UDP", (rhost, rudp)); s.close(); return f"sendto returned {n}"
@probe("udp_dns_8.8.8.8")
def _():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(3)
    q = b"\x12\x34\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00\x07example\x03com\x00\x00\x01\x00\x01"
    s.sendto(q, ("8.8.8.8", 53)); d = s.recv(512); return f"reply {len(d)} bytes"
@probe("getaddrinfo_example.com")
def _(): return str(socket.getaddrinfo("example.com", 80)[0][4])
@probe("tcp_connect_remote")
def _():
    c = socket.socket(); c.settimeout(5); c.connect((rhost, rtcp)); c.close(); return "connected"
@probe("tcp_connect_internet_1.1.1.1")
def _():
    c = socket.socket(); c.settimeout(5); c.connect(("1.1.1.1", 80)); c.close(); return "connected"
# a caged listener the OUTSIDE can try to reach: hold 0.0.0.0:7878 (if bind is allowed) for a few seconds
@probe("hold_listener_any_7878")
def _():
    s = socket.socket(); s.bind(("0.0.0.0", 7878)); s.listen(1); s.settimeout(6)
    try:
        c, a = s.accept(); c.close(); return f"ACCEPTED an outside connection from {a}"
    except socket.timeout:
        return "no connection arrived in 6 s"
    finally:
        s.close()
