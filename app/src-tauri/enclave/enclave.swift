// The device key in the Secure Enclave (macOS): four C functions the Rust ledger calls (src/ledger/enclave.rs).
//
// CryptoKit makes a P-256 key inside the Secure Enclave and hands back its sealed blob: bytes that only this Mac's
// Secure Enclave can use, so the blob can sit in a plain file in app data and the key still never leaves the chip.
// Measured on an M4 Mac (2026-10-13): this works for an unsigned build, where a keychain-held key does not
// (errSecMissingEntitlement, -34018).
//
// Compiled into a static library by build.rs on macOS only. Every function returns 0 on success.
import CryptoKit
import Foundation

@_cdecl("jm_enclave_available")
public func jm_enclave_available() -> Int32 {
    SecureEnclave.isAvailable ? 1 : 0
}

/// Make a key. Writes its sealed blob (up to `blobCap` bytes) and its 65-byte uncompressed public key.
@_cdecl("jm_enclave_create")
public func jm_enclave_create(
    _ blobOut: UnsafeMutablePointer<UInt8>, _ blobCap: Int, _ blobLen: UnsafeMutablePointer<Int>,
    _ publicOut: UnsafeMutablePointer<UInt8>
) -> Int32 {
    do {
        let key = try SecureEnclave.P256.Signing.PrivateKey()
        let blob = key.dataRepresentation
        guard blob.count <= blobCap else { return -2 }
        blob.copyBytes(to: blobOut, count: blob.count)
        blobLen.pointee = blob.count
        key.publicKey.x963Representation.copyBytes(to: publicOut, count: 65)
        return 0
    } catch {
        return -1
    }
}

/// Sign `msg` (ECDSA P-256 over its SHA-256) with the key in `blob`. Writes the 64-byte raw r||s signature and
/// the key's 65-byte public key, so the caller can name the key that signed.
@_cdecl("jm_enclave_sign")
public func jm_enclave_sign(
    _ blob: UnsafePointer<UInt8>, _ blobLen: Int, _ msg: UnsafePointer<UInt8>, _ msgLen: Int,
    _ sigOut: UnsafeMutablePointer<UInt8>, _ publicOut: UnsafeMutablePointer<UInt8>
) -> Int32 {
    do {
        let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: Data(bytes: blob, count: blobLen))
        let signature = try key.signature(for: Data(bytes: msg, count: msgLen))
        signature.rawRepresentation.copyBytes(to: sigOut, count: 64)
        key.publicKey.x963Representation.copyBytes(to: publicOut, count: 65)
        return 0
    } catch {
        return -1
    }
}
