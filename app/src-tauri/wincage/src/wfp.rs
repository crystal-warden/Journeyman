//! Network containment for the cage: Windows Filtering Platform (WFP) filters keyed on the container's package SID.
//!
//! The zero-capability AppContainer already keeps learner traffic off the network (measured 2026-11-06: a UDP datagram
//! sent from inside the cage never arrived, a DNS query got no reply, an outside connection to a caged `0.0.0.0`
//! listener timed out, outbound TCP failed with WSAEACCES). But the socket *calls* still succeeded: `bind`, `listen` on
//! any address and `sendto` over UDP returned success, so containment rested on the Windows Firewall's built-in
//! AppContainer policy alone. These filters make the calls fail, in a sublayer of our own that the firewall's policy
//! cannot loosen:
//!
//!   * TCP on the loopback addresses, on the ports a lesson uses (7870-7899) and on the dynamic range (49152-65535,
//!     which `socket.socketpair()` and so every asyncio loop on Windows need), is permitted;
//!   * everything else for the package is blocked: any other local or remote address, any other port, UDP, any other
//!     protocol. This covers the four layers a socket call passes through: ALE_RESOURCE_ASSIGNMENT (bind, and the
//!     implicit bind of a connect or a first `sendto`), ALE_AUTH_LISTEN, ALE_AUTH_CONNECT and ALE_AUTH_RECV_ACCEPT,
//!     for IPv4 and IPv6.
//!
//! **The rules**, per family (IPv4 loopback = 127.0.0.0/8, IPv6 loopback = `::1`, wildcard = `0.0.0.0` / `::`). Every
//! filter also requires the cage's package SID. Weight 12 = permit, weight 4 = block.
//!
//! | layer               | action | protocol | local address | local port            | remote address | remote port           |
//! |---------------------|--------|----------|---------------|-----------------------|----------------|-----------------------|
//! | RESOURCE_ASSIGNMENT | permit | TCP      | loopback      | 0                     |                |                       |
//! | RESOURCE_ASSIGNMENT | permit | TCP      | loopback      | 7870-7899             |                |                       |
//! | RESOURCE_ASSIGNMENT | permit | TCP      | loopback      | 49152-65535           |                |                       |
//! | RESOURCE_ASSIGNMENT | permit | TCP      | wildcard      | 0                     |                |                       |
//! | RESOURCE_ASSIGNMENT | block  | any      | any           | any                   |                |                       |
//! | AUTH_LISTEN         | permit | (TCP)    | loopback      | 7870-7899             |                |                       |
//! | AUTH_LISTEN         | permit | (TCP)    | loopback      | 49152-65535           |                |                       |
//! | AUTH_LISTEN         | block  | (TCP)    | any           | any                   |                |                       |
//! | AUTH_CONNECT        | permit | TCP      |               |                       | loopback       | 7870-7899             |
//! | AUTH_CONNECT        | permit | TCP      |               |                       | loopback       | 49152-65535           |
//! | AUTH_CONNECT        | block  | any      |               |                       | any            | any                   |
//! | AUTH_RECV_ACCEPT    | permit | TCP      | loopback      | 7870-7899             | loopback       |                       |
//! | AUTH_RECV_ACCEPT    | permit | TCP      | loopback      | 49152-65535           | loopback       |                       |
//! | AUTH_RECV_ACCEPT    | block  | any      | any           | any                   | any            |                       |
//!
//! The fourth row is the connect-time bind. A `connect()` on a socket that was never bound binds it implicitly, and
//! Windows classifies that at RESOURCE_ASSIGNMENT with the wildcard address and port 0 (seen in the WFP net events of
//! the first set, which lacked the row: its catch-all bind block refused every caged connect, loopback included,
//! with WSAEACCES). An explicit `bind(0.0.0.0, 0)` looks the same there and is permitted too, which opens nothing:
//! `listen` on the wildcard meets the AUTH_LISTEN block (only loopback listens are permitted), a connect from it
//! meets the AUTH_CONNECT rules (loopback destinations in the two ranges only), and it is TCP only, so a UDP socket's
//! implicit bind of a first `sendto` stays blocked. An explicit bind of the wildcard to a non-zero port, or of any
//! other address, matches no permit and is blocked.
//!
//! **Arbitration.** Within our sublayer the matching filter of highest weight decides, so each permit (weight 12)
//! outranks its layer's catch-all block (weight 4); filters of one weight are ordered by WFP among themselves, which is
//! harmless because no two permits disagree. Across sublayers a block overrides a permit. The blocks carry
//! FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT, which makes them hard: a permit in a lower sublayer (a firewall allow rule for
//! python.exe, say) cannot override them. The permits leave the action right set (soft), so they loosen nothing: a
//! block from another sublayer, the firewall's own AppContainer policy included, still applies to what they permit.
//! Residual: a hard permit in a sublayer of higher weight than ours (0x8000) would still win, which only an
//! administrator can add.
//!
//! **Privilege.** Adding a filter needs administrator rights, in a dynamic session too (measured 2026-11-06 with a
//! limited token: `FwpmSubLayerAdd0` and `FwpmFilterAdd0` return ERROR_ACCESS_DENIED, while `FwpmEngineOpen0` and
//! reading succeed). The cage runs as the learner, so it cannot add them per run. The filters are therefore PERSISTENT
//! and installed once by an elevated step: `wincage --install-filters`, which the installer runs through one UAC prompt
//! and which the app's Settings can start the same way (`--request-install-filters`). The cage itself never installs
//! or removes them. They name only the package SID, which Windows derives from the profile name alone (the same on
//! every machine, before the profile exists), so they touch no other program.
//!
//! **Knowing they are in place without administrator rights.** A limited (medium-integrity) token may open the engine
//! but not read our filters: `FwpmFilterGetByKey0` returns ERROR_ACCESS_DENIED (measured with the first set), so the
//! cage and the app, which run as the learner, could never tell. The elevated install therefore also writes a marker
//! that a standard user can read and cannot forge: the DWORD value `NetworkFilters` = the set version under
//! `HKLM\SOFTWARE\Crystal Warden\Journeyman` (64-bit view), removed by `--remove-filters`. `status()` reads both:
//! when the filters themselves can be read (an administrator) they decide, so a marker left behind by a failed
//! removal does not count; when they cannot, a marker for the current version means in place, and no marker (or an
//! older version's) means missing.
//!
//! **Without them the cage still runs** (decided 2026-11-06): the zero-capability AppContainer and the
//! firewall's own policy already drop every packet it sends or receives (measured), so a missing set is a weaker
//! posture, not an open one. The cage looks at the set before each run, and when it is not in place, or cannot be read,
//! it says so in its log (`status()`), and the app tells the learner once.

use std::ffi::c_void;
use std::ptr::{null, null_mut};

use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::{ERROR_ACCESS_DENIED, FWP_E_ALREADY_EXISTS, FWP_E_FILTER_NOT_FOUND, HANDLE};
use windows_sys::Win32::NetworkManagement::WindowsFilteringPlatform::*;
use windows_sys::Win32::Security::Isolation::DeriveAppContainerSidFromAppContainerName;
use windows_sys::Win32::Security::SID;

/// The cage's AppContainer profile name; the package SID derives from it (see `main.rs`).
const PROFILE: &str = "Journeyman.Cage.v1";
/// RPC_C_AUTHN_WINNT.
const AUTHN_WINNT: u32 = 10;
/// Bumped whenever the rule set changes, so a machine with an older set reports "not installed" and gets the new one.
/// 1 was the first set, without the connect-time bind permit (never offered).
const SET_VERSION: u128 = 2;
/// Keys: this base, the set version in byte 5 and the rule number in the low bytes. Fixed, so install is idempotent and
/// a check or removal finds exactly what an install made.
const KEY_BASE: u128 = 0x6a6d_7766_7000_4e00_9f01_0000_0000_0000;
const SUBLAYER_KEY: GUID = GUID::from_u128(KEY_BASE | 0xFFFF);
const PROVIDER_KEY: GUID = GUID::from_u128(KEY_BASE | 0xFFFE);

/// The marker the elevated install leaves for readers without administrator rights: HKLM, 64-bit view.
const MARKER_KEY: &str = r"SOFTWARE\Crystal Warden\Journeyman";
const MARKER_PARENT: &str = r"SOFTWARE\Crystal Warden";
const MARKER_VALUE: &str = "NetworkFilters";

/// The ports a lesson may use: the lesson range, then the OS's dynamic range (ephemeral ports and `socketpair`).
const LESSON_PORTS: (u16, u16) = (7870, 7899);
const DYNAMIC_PORTS: (u16, u16) = (49152, 65535);

#[derive(Clone, Copy, PartialEq)]
enum Field {
    LocalAddr,
    LocalPort,
    RemoteAddr,
    RemotePort,
}

/// What an address condition requires.
#[derive(Clone, Copy, PartialEq)]
enum Addr {
    /// 127.0.0.0/8, or `::1`.
    Loopback,
    /// Exactly `0.0.0.0`, or `::`: the unspecified address an implicit bind carries.
    Wildcard,
}

/// One filter: a layer, an action, a weight and conditions (the package SID is always added).
struct Spec {
    name: &'static str,
    layer: GUID,
    v6: bool,
    permit: bool,
    weight: u8,
    /// Address conditions: (field, what it must be).
    addrs: Vec<(Field, Addr)>,
    /// Port restrictions: (field, inclusive range).
    ports: Vec<(Field, (u16, u16))>,
    tcp_only: bool,
}

fn specs() -> Vec<Spec> {
    let mut out = Vec::new();
    for v6 in [false, true] {
        let (ra, listen, connect, accept) = if v6 {
            (
                FWPM_LAYER_ALE_RESOURCE_ASSIGNMENT_V6,
                FWPM_LAYER_ALE_AUTH_LISTEN_V6,
                FWPM_LAYER_ALE_AUTH_CONNECT_V6,
                FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6,
            )
        } else {
            (
                FWPM_LAYER_ALE_RESOURCE_ASSIGNMENT_V4,
                FWPM_LAYER_ALE_AUTH_LISTEN_V4,
                FWPM_LAYER_ALE_AUTH_CONNECT_V4,
                FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
            )
        };
        let permit = |name, layer, loopback: Vec<Field>, port_field, range: (u16, u16), tcp_only| Spec {
            name,
            layer,
            v6,
            permit: true,
            weight: 12,
            addrs: loopback.into_iter().map(|f| (f, Addr::Loopback)).collect(),
            ports: vec![(port_field, range)],
            tcp_only,
        };
        let block = |name, layer| Spec { name, layer, v6, permit: false, weight: 4, addrs: vec![], ports: vec![], tcp_only: false };
        // bind (and the implicit bind of connect / first sendto): the port can still be 0 here, for the OS to assign.
        out.push(permit("bind loopback tcp, port 0", ra, vec![Field::LocalAddr], Field::LocalPort, (0, 0), true));
        out.push(permit("bind loopback tcp, lesson ports", ra, vec![Field::LocalAddr], Field::LocalPort, LESSON_PORTS, true));
        out.push(permit("bind loopback tcp, dynamic ports", ra, vec![Field::LocalAddr], Field::LocalPort, DYNAMIC_PORTS, true));
        // The implicit bind of a connect on an unbound socket: wildcard address, port 0 (see the module comment).
        out.push(Spec {
            addrs: vec![(Field::LocalAddr, Addr::Wildcard)],
            ..permit("bind wildcard tcp, port 0 (a connect's implicit bind)", ra, vec![], Field::LocalPort, (0, 0), true)
        });
        out.push(block("bind: everything else", ra));
        // listen has no protocol field: it is TCP by definition.
        out.push(permit("listen loopback, lesson ports", listen, vec![Field::LocalAddr], Field::LocalPort, LESSON_PORTS, false));
        out.push(permit("listen loopback, dynamic ports", listen, vec![Field::LocalAddr], Field::LocalPort, DYNAMIC_PORTS, false));
        out.push(block("listen: everything else", listen));
        out.push(permit("connect loopback tcp, lesson ports", connect, vec![Field::RemoteAddr], Field::RemotePort, LESSON_PORTS, true));
        out.push(permit("connect loopback tcp, dynamic ports", connect, vec![Field::RemoteAddr], Field::RemotePort, DYNAMIC_PORTS, true));
        out.push(block("connect: everything else", connect));
        out.push(permit("accept loopback tcp, lesson ports", accept, vec![Field::LocalAddr, Field::RemoteAddr], Field::LocalPort, LESSON_PORTS, true));
        out.push(permit("accept loopback tcp, dynamic ports", accept, vec![Field::LocalAddr, Field::RemoteAddr], Field::LocalPort, DYNAMIC_PORTS, true));
        out.push(block("accept: everything else", accept));
    }
    out
}

fn key(i: usize) -> GUID {
    key_of(SET_VERSION, i)
}

fn key_of(version: u128, i: usize) -> GUID {
    GUID::from_u128(KEY_BASE | (version << 64) | (i as u128 + 1))
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn hr(what: &str, code: u32) -> String {
    let hint = if code == ERROR_ACCESS_DENIED {
        " — administrator rights are required to change the network filters"
    } else {
        ""
    };
    format!("{what} (error {code:#010x}){hint}")
}

/// A handle on the filtering engine, closed on drop.
struct Engine(HANDLE);

impl Engine {
    fn open(dynamic: bool) -> Result<Engine, String> {
        // SAFETY: FWPM_SESSION0 is plain integers and pointers; all-zero is a valid default session. The out-handle is a
        // local that outlives the call.
        unsafe {
            let mut session: FWPM_SESSION0 = std::mem::zeroed();
            if dynamic {
                session.flags = FWPM_SESSION_FLAG_DYNAMIC;
            }
            let mut h: HANDLE = null_mut();
            let r = FwpmEngineOpen0(null(), AUTHN_WINNT, null(), &session, &mut h);
            if r != 0 {
                return Err(hr("FwpmEngineOpen0", r));
            }
            Ok(Engine(h))
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        // SAFETY: the handle came from FwpmEngineOpen0 and is closed once.
        unsafe { FwpmEngineClose0(self.0) };
    }
}

/// The cage's package SID, derived from the profile name (no profile needs to exist). Freed on drop.
struct PackageSid(*mut c_void);

impl PackageSid {
    fn derive() -> Result<PackageSid, String> {
        // SAFETY: a NUL-terminated local name; the SID is allocated by Windows and freed in drop with FreeSid.
        unsafe {
            let name = wide(PROFILE);
            let mut sid: *mut c_void = null_mut();
            let r = DeriveAppContainerSidFromAppContainerName(name.as_ptr(), &mut sid);
            if r != 0 {
                return Err(format!("DeriveAppContainerSidFromAppContainerName: HRESULT {r:#010x}"));
            }
            Ok(PackageSid(sid))
        }
    }
}

impl Drop for PackageSid {
    fn drop(&mut self) {
        // SAFETY: allocated by DeriveAppContainerSidFromAppContainerName, which documents FreeSid.
        unsafe { windows_sys::Win32::Security::FreeSid(self.0) };
    }
}

/// Everything a filter's conditions point at, kept alive until the filter has been added. Boxed on purpose: the
/// conditions hold raw pointers to these values, which a growing Vec would move.
#[allow(clippy::vec_box)]
struct Built {
    conds: Vec<FWPM_FILTER_CONDITION0>,
    _ranges: Vec<Box<FWP_RANGE0>>,
    _v4: Vec<Box<FWP_V4_ADDR_AND_MASK>>,
    _v6: Vec<Box<FWP_BYTE_ARRAY16>>,
}

fn cond(field: GUID, match_type: FWP_MATCH_TYPE) -> FWPM_FILTER_CONDITION0 {
    // SAFETY: a C struct of a GUID, integers and a union; all-zero is valid and fully overwritten by the caller.
    let mut c: FWPM_FILTER_CONDITION0 = unsafe { std::mem::zeroed() };
    c.fieldKey = field;
    c.matchType = match_type;
    c
}

fn build(spec: &Spec, sid: &PackageSid) -> Built {
    let mut b = Built { conds: Vec::new(), _ranges: Vec::new(), _v4: Vec::new(), _v6: Vec::new() };
    let mut c = cond(FWPM_CONDITION_ALE_PACKAGE_ID, FWP_MATCH_EQUAL);
    c.conditionValue.r#type = FWP_SID;
    c.conditionValue.Anonymous.sid = sid.0 as *mut SID;
    b.conds.push(c);
    if spec.tcp_only {
        let mut c = cond(FWPM_CONDITION_IP_PROTOCOL, FWP_MATCH_EQUAL);
        c.conditionValue.r#type = FWP_UINT8;
        c.conditionValue.Anonymous.uint8 = 6; // IPPROTO_TCP
        b.conds.push(c);
    }
    for (f, want) in &spec.addrs {
        let field = if *f == Field::LocalAddr { FWPM_CONDITION_IP_LOCAL_ADDRESS } else { FWPM_CONDITION_IP_REMOTE_ADDRESS };
        if spec.v6 {
            let mut addr = [0u8; 16];
            if *want == Addr::Loopback {
                addr[15] = 1; // ::1
            } // else :: (all zero)
            let boxed = Box::new(FWP_BYTE_ARRAY16 { byteArray16: addr });
            let mut c = cond(field, FWP_MATCH_EQUAL);
            c.conditionValue.r#type = FWP_BYTE_ARRAY16_TYPE;
            c.conditionValue.Anonymous.byteArray16 = &*boxed as *const _ as *mut _;
            b._v6.push(boxed);
            b.conds.push(c);
        } else {
            // In host byte order: 127.0.0.0/8, or exactly 0.0.0.0.
            let (addr, mask) = if *want == Addr::Loopback { (0x7F00_0000, 0xFF00_0000) } else { (0, 0xFFFF_FFFF) };
            let boxed = Box::new(FWP_V4_ADDR_AND_MASK { addr, mask });
            let mut c = cond(field, FWP_MATCH_EQUAL);
            c.conditionValue.r#type = FWP_V4_ADDR_MASK;
            c.conditionValue.Anonymous.v4AddrMask = &*boxed as *const _ as *mut _;
            b._v4.push(boxed);
            b.conds.push(c);
        }
    }
    for (f, (lo, hi)) in &spec.ports {
        let field = match f {
            Field::LocalPort => FWPM_CONDITION_IP_LOCAL_PORT,
            _ => FWPM_CONDITION_IP_REMOTE_PORT,
        };
        if lo == hi {
            let mut c = cond(field, FWP_MATCH_EQUAL);
            c.conditionValue.r#type = FWP_UINT16;
            c.conditionValue.Anonymous.uint16 = *lo;
            b.conds.push(c);
        } else {
            // SAFETY: FWP_RANGE0 is a pair of FWP_VALUE0 (type + union); all-zero is valid and both ends are set below.
            let mut r: Box<FWP_RANGE0> = Box::new(unsafe { std::mem::zeroed() });
            r.valueLow.r#type = FWP_UINT16;
            r.valueLow.Anonymous.uint16 = *lo;
            r.valueHigh.r#type = FWP_UINT16;
            r.valueHigh.Anonymous.uint16 = *hi;
            let mut c = cond(field, FWP_MATCH_RANGE);
            c.conditionValue.r#type = FWP_RANGE_TYPE;
            c.conditionValue.Anonymous.rangeValue = &*r as *const _ as *mut _;
            b._ranges.push(r);
            b.conds.push(c);
        }
    }
    b
}

/// Add the provider, the sublayer and every filter in one transaction, replacing a set from an earlier install.
/// Needs administrator rights.
pub fn install() -> Result<(), String> {
    let sid = PackageSid::derive()?;
    let engine = Engine::open(false)?;
    let provider_name = wide("Journeyman execution cage");
    let provider_desc = wide("Network filters for the Journeyman execution cage (loopback TCP only)");
    // SAFETY: every pointer handed to WFP (names, the provider key, condition values via `Built`) is to a local that
    // outlives the call that uses it; the transaction is aborted on every failure path so nothing half-installed remains.
    unsafe {
        let r = FwpmTransactionBegin0(engine.0, 0);
        if r != 0 {
            return Err(hr("FwpmTransactionBegin0", r));
        }
        let result = (|| -> Result<(), String> {
            // A set from an earlier install (same keys): remove it first, so install is idempotent.
            remove_in_transaction(&engine)?;
            let mut provider: FWPM_PROVIDER0 = std::mem::zeroed();
            provider.providerKey = PROVIDER_KEY;
            provider.displayData.name = provider_name.as_ptr() as *mut u16;
            provider.displayData.description = provider_desc.as_ptr() as *mut u16;
            provider.flags = FWPM_PROVIDER_FLAG_PERSISTENT;
            let r = FwpmProviderAdd0(engine.0, &provider, null_mut());
            if r != 0 && r != FWP_E_ALREADY_EXISTS as u32 {
                return Err(hr("FwpmProviderAdd0", r));
            }
            let mut pkey = PROVIDER_KEY;
            let mut sublayer: FWPM_SUBLAYER0 = std::mem::zeroed();
            sublayer.subLayerKey = SUBLAYER_KEY;
            sublayer.displayData.name = provider_name.as_ptr() as *mut u16;
            sublayer.displayData.description = provider_desc.as_ptr() as *mut u16;
            sublayer.flags = FWPM_SUBLAYER_FLAG_PERSISTENT;
            sublayer.providerKey = &mut pkey;
            sublayer.weight = 0x8000;
            let r = FwpmSubLayerAdd0(engine.0, &sublayer, null_mut());
            if r != 0 && r != FWP_E_ALREADY_EXISTS as u32 {
                return Err(hr("FwpmSubLayerAdd0", r));
            }
            for (i, spec) in specs().iter().enumerate() {
                let mut built = build(spec, &sid);
                let name = wide(&format!("Journeyman cage: {} ({})", spec.name, if spec.v6 { "IPv6" } else { "IPv4" }));
                let mut f: FWPM_FILTER0 = std::mem::zeroed();
                f.filterKey = key(i);
                f.displayData.name = name.as_ptr() as *mut u16;
                // Blocks are hard (see the module comment): no lower sublayer's permit overrides them.
                f.flags = FWPM_FILTER_FLAG_PERSISTENT | if spec.permit { 0 } else { FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT };
                f.providerKey = &mut pkey;
                f.layerKey = spec.layer;
                f.subLayerKey = SUBLAYER_KEY;
                f.weight.r#type = FWP_UINT8;
                f.weight.Anonymous.uint8 = spec.weight;
                f.numFilterConditions = built.conds.len() as u32;
                f.filterCondition = built.conds.as_mut_ptr();
                f.action.r#type = if spec.permit { FWP_ACTION_PERMIT } else { FWP_ACTION_BLOCK };
                let mut id = 0u64;
                let r = FwpmFilterAdd0(engine.0, &f, null_mut(), &mut id);
                if r != 0 {
                    return Err(hr(&format!("FwpmFilterAdd0 `{}`", spec.name), r));
                }
            }
            Ok(())
        })();
        match result {
            Ok(()) => {
                let r = FwpmTransactionCommit0(engine.0);
                if r != 0 {
                    return Err(hr("FwpmTransactionCommit0", r));
                }
            }
            Err(e) => {
                FwpmTransactionAbort0(engine.0);
                return Err(e);
            }
        }
    }
    // After the commit, so the marker never claims a set that is not there. If it cannot be written the filters are in
    // place but a learner's check will say missing; the install reports failure so it is run again (it is idempotent).
    marker::write(SET_VERSION as u32)
        .map_err(|e| format!("the network filters are installed, but the marker for readers without administrator rights could not be written: {e}"))
}

/// Delete every object of ours, in a transaction already begun. Missing objects are fine.
///
/// # Safety
/// `engine` is open and a transaction is in progress on it.
unsafe fn remove_in_transaction(engine: &Engine) -> Result<(), String> {
    // Every version's keys, so an upgrade or an uninstall never leaves an old set behind.
    for version in 0..=SET_VERSION {
        for i in 0..specs().len() {
            let k = key_of(version, i);
            let r = FwpmFilterDeleteByKey0(engine.0, &k);
            if r != 0 && r != FWP_E_FILTER_NOT_FOUND as u32 {
                return Err(hr("FwpmFilterDeleteByKey0", r));
            }
        }
    }
    let r = FwpmSubLayerDeleteByKey0(engine.0, &SUBLAYER_KEY);
    if r != 0 && r != 0x8032_0007 {
        return Err(hr("FwpmSubLayerDeleteByKey0", r));
    }
    let r = FwpmProviderDeleteByKey0(engine.0, &PROVIDER_KEY);
    if r != 0 && r != 0x8032_0005 {
        return Err(hr("FwpmProviderDeleteByKey0", r));
    }
    Ok(())
}

/// Remove the filters. Needs administrator rights. Succeeds when there is nothing to remove.
pub fn remove() -> Result<(), String> {
    let engine = Engine::open(false)?;
    // SAFETY: the transaction is begun here and committed or aborted before return.
    unsafe {
        let r = FwpmTransactionBegin0(engine.0, 0);
        if r != 0 {
            return Err(hr("FwpmTransactionBegin0", r));
        }
        match remove_in_transaction(&engine) {
            Ok(()) => {
                let r = FwpmTransactionCommit0(engine.0);
                if r != 0 {
                    return Err(hr("FwpmTransactionCommit0", r));
                }
                // Only once the filters are gone: a marker left behind would claim them to a learner's check.
                marker::remove()
            }
            Err(e) => {
                FwpmTransactionAbort0(engine.0);
                Err(e)
            }
        }
    }
}

/// Whether the complete current set is in place, read from the filtering engine. Needs administrator rights: a limited
/// token opens the engine but gets ERROR_ACCESS_DENIED reading a filter, which is why `status()` also reads the marker.
pub fn installed() -> Result<bool, String> {
    let engine = Engine::open(false)?;
    // SAFETY: GetByKey allocates the filter it returns; it is freed once with FwpmFreeMemory0.
    unsafe {
        for i in 0..specs().len() {
            let mut f: *mut FWPM_FILTER0 = null_mut();
            let r = FwpmFilterGetByKey0(engine.0, &key(i), &mut f);
            if r == FWP_E_FILTER_NOT_FOUND as u32 {
                return Ok(false);
            }
            if r != 0 {
                return Err(hr("FwpmFilterGetByKey0", r));
            }
            let mut p = f as *mut c_void;
            FwpmFreeMemory0(&mut p);
        }
    }
    Ok(true)
}

/// The newest earlier set version with a filter still installed, when the engine can be read. `--install-filters`
/// replaces it; until then it is what the machine enforces (set 1 refused every caged connect).
fn older_set() -> Option<u128> {
    let engine = Engine::open(false).ok()?;
    (0..SET_VERSION).rev().find(|&v| {
        // SAFETY: as in `installed`: a filter returned by GetByKey is freed once.
        unsafe {
            let mut f: *mut FWPM_FILTER0 = null_mut();
            let found = FwpmFilterGetByKey0(engine.0, &key_of(v, 0), &mut f) == 0;
            if found {
                let mut p = f as *mut c_void;
                FwpmFreeMemory0(&mut p);
            }
            found
        }
    })
}

/// Whether the filters are in place, as the cage sees it before a run.
#[derive(Debug, PartialEq, Eq)]
pub enum Status {
    InPlace,
    /// Read fine and not there (or not all there).
    Missing,
    /// Could not be read at all, neither the filters nor the marker: neither claimed nor denied.
    Unknown(String),
}

/// The status and a sentence on how it was decided (for `--check-filters`).
pub fn check() -> (Status, String) {
    let (status, mut how) = decide(marker::read(), installed());
    if status == Status::Missing {
        if let Some(v) = older_set() {
            how.push_str(&format!("; an older set (version {v}) is installed, which --install-filters replaces and --remove-filters removes"));
        }
    }
    (status, how)
}

pub fn status() -> Status {
    check().0
}

/// The filters decide when they can be read; otherwise the marker does (see the module comment).
fn decide(marker: Result<Option<u32>, String>, filters: Result<bool, String>) -> (Status, String) {
    let current = SET_VERSION as u32;
    let said = match &marker {
        Ok(Some(v)) => format!("marker version {v}"),
        Ok(None) => "no marker".to_string(),
        Err(e) => format!("marker unreadable ({e})"),
    };
    match (filters, marker) {
        (Ok(true), m) => {
            let agree = if matches!(m, Ok(Some(v)) if v == current) { "agrees" } else { "DISAGREES: reinstall to rewrite it" };
            (Status::InPlace, format!("read from the filtering engine; {said}, which {agree}"))
        }
        (Ok(false), m) => {
            let agree = if matches!(m, Ok(Some(v)) if v == current) { "DISAGREES: stale" } else { "agrees" };
            (Status::Missing, format!("read from the filtering engine; {said}, which {agree}"))
        }
        (Err(e), Ok(Some(v))) if v == current => (Status::InPlace, format!("{said}; the filters themselves are not readable here ({e})")),
        (Err(e), Ok(_)) => (Status::Missing, format!("{said} for set version {current}; the filters themselves are not readable here ({e})")),
        (Err(e), Err(m)) => (Status::Unknown(format!("{e}; marker: {m}")), said),
    }
}

/// The registry marker (see the module comment): written and removed only by the elevated install and removal,
/// readable by everyone.
mod marker {
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND};
    use windows_sys::Win32::System::Registry::*;

    use super::{hr, wide, MARKER_KEY, MARKER_PARENT, MARKER_VALUE};

    pub fn read() -> Result<Option<u32>, String> {
        let (key, value) = (wide(MARKER_KEY), wide(MARKER_VALUE));
        let mut data: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        // SAFETY: NUL-terminated locals; `data` is a u32 and `size` says so.
        let r = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                key.as_ptr(),
                value.as_ptr(),
                RRF_RT_REG_DWORD | RRF_SUBKEY_WOW6464KEY,
                null_mut(),
                &mut data as *mut u32 as *mut _,
                &mut size,
            )
        };
        match r {
            0 => Ok(Some(data)),
            ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => Ok(None),
            e => Err(hr("RegGetValueW", e)),
        }
    }

    pub fn write(version: u32) -> Result<(), String> {
        let (key, value) = (wide(MARKER_KEY), wide(MARKER_VALUE));
        let mut h: HKEY = null_mut();
        // SAFETY: NUL-terminated locals; the key handle is closed once below.
        unsafe {
            let r = RegCreateKeyExW(
                HKEY_LOCAL_MACHINE,
                key.as_ptr(),
                0,
                null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE | KEY_WOW64_64KEY,
                null(),
                &mut h,
                null_mut(),
            );
            if r != 0 {
                return Err(hr("RegCreateKeyExW", r));
            }
            let bytes = version.to_le_bytes();
            let r = RegSetValueExW(h, value.as_ptr(), 0, REG_DWORD, bytes.as_ptr(), bytes.len() as u32);
            RegCloseKey(h);
            if r != 0 {
                return Err(hr("RegSetValueExW", r));
            }
        }
        Ok(())
    }

    /// Remove the value, then the two keys if nothing else lives in them. Nothing to remove is fine.
    pub fn remove() -> Result<(), String> {
        let (key, value, parent) = (wide(MARKER_KEY), wide(MARKER_VALUE), wide(MARKER_PARENT));
        // SAFETY: NUL-terminated locals.
        unsafe {
            let mut h: HKEY = null_mut();
            let r = RegOpenKeyExW(HKEY_LOCAL_MACHINE, key.as_ptr(), 0, KEY_SET_VALUE | KEY_QUERY_VALUE | KEY_WOW64_64KEY, &mut h);
            if r == ERROR_FILE_NOT_FOUND || r == ERROR_PATH_NOT_FOUND {
                return Ok(());
            }
            if r != 0 {
                return Err(hr("RegOpenKeyExW", r));
            }
            let r = RegDeleteValueW(h, value.as_ptr());
            let (mut subkeys, mut values) = (0u32, 0u32);
            let q = RegQueryInfoKeyW(
                h, null_mut(), null_mut(), null(), &mut subkeys, null_mut(), null_mut(), &mut values, null_mut(), null_mut(),
                null_mut(), null_mut(),
            );
            RegCloseKey(h);
            if r != 0 && r != ERROR_FILE_NOT_FOUND {
                return Err(hr("RegDeleteValueW", r));
            }
            // RegDeleteKeyExW refuses a key with subkeys, so these only ever remove an empty key of ours.
            if q == 0 && subkeys == 0 && values == 0 {
                RegDeleteKeyExW(HKEY_LOCAL_MACHINE, key.as_ptr(), KEY_WOW64_64KEY, 0);
                RegDeleteKeyExW(HKEY_LOCAL_MACHINE, parent.as_ptr(), KEY_WOW64_64KEY, 0);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CUR: u32 = SET_VERSION as u32;
    fn same(a: &GUID, b: &GUID) -> bool {
        (a.data1, a.data2, a.data3, a.data4) == (b.data1, b.data2, b.data3, b.data4)
    }
    fn denied() -> Result<bool, String> {
        Err("FwpmFilterGetByKey0 (error 0x00000005)".to_string())
    }

    #[test]
    fn readable_filters_decide_whatever_the_marker_says() {
        assert_eq!(decide(Ok(Some(CUR)), Ok(true)).0, Status::InPlace);
        assert_eq!(decide(Ok(None), Ok(true)).0, Status::InPlace);
        assert_eq!(decide(Ok(Some(CUR)), Ok(false)).0, Status::Missing, "a marker left by a failed removal does not count");
        assert!(decide(Ok(Some(CUR)), Ok(false)).1.contains("DISAGREES"));
        assert!(decide(Ok(None), Ok(true)).1.contains("DISAGREES"));
    }

    #[test]
    fn a_limited_token_trusts_the_current_marker_only() {
        // The defect this replaces: a limited token got ERROR_ACCESS_DENIED and so "unknown", always.
        assert_eq!(decide(Ok(Some(CUR)), denied()).0, Status::InPlace);
        assert_eq!(decide(Ok(None), denied()).0, Status::Missing);
        assert_eq!(decide(Ok(Some(CUR - 1)), denied()).0, Status::Missing, "an older set is not the current one");
        assert!(matches!(decide(Err("x".into()), denied()).0, Status::Unknown(_)));
    }

    /// The connect-time bind is permitted at RESOURCE_ASSIGNMENT for TCP only, at the wildcard with port 0 only,
    /// above that layer's block; listen and connect have no wildcard permit.
    #[test]
    fn the_connect_time_bind_is_permitted_and_nothing_wider() {
        for v6 in [false, true] {
            let ra = if v6 { FWPM_LAYER_ALE_RESOURCE_ASSIGNMENT_V6 } else { FWPM_LAYER_ALE_RESOURCE_ASSIGNMENT_V4 };
            let all = specs();
            let wild: Vec<_> = all.iter().filter(|s| s.v6 == v6 && s.addrs.iter().any(|(_, a)| *a == Addr::Wildcard)).collect();
            assert_eq!(wild.len(), 1);
            let w = wild[0];
            assert!(w.permit && w.tcp_only && same(&w.layer, &ra));
            assert!(w.ports == vec![(Field::LocalPort, (0, 0))]);
            let block = all.iter().find(|s| s.v6 == v6 && same(&s.layer, &ra) && !s.permit).unwrap();
            assert!(w.weight > block.weight && block.addrs.is_empty() && block.ports.is_empty());
            // Every permit is weighted above every block, and every layer ends in a catch-all block.
            for s in all.iter().filter(|s| s.v6 == v6) {
                if s.permit {
                    assert!(all.iter().any(|b| !b.permit && same(&b.layer, &s.layer) && b.v6 == v6 && b.weight < s.weight), "{}", s.name);
                }
            }
        }
    }
}
