/**
 * HolyAxiom — Crypto primitives
 * Thin wrappers around Web Crypto API.
 * Will be replaced by hardware-backed calls (ATECC608B) in L1+.
 */

export async function sha256(data) {
  const buf = data instanceof ArrayBuffer ? data
    : data instanceof Uint8Array ? data.buffer
    : new TextEncoder().encode(data).buffer;
  return crypto.subtle.digest('SHA-256', buf);
}

export async function sha256Hex(data) {
  const digest = await sha256(data);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Bytes(data) {
  return new Uint8Array(await sha256(data));
}

/** Chain-hash: SHA-256(data || prevHash) */
export async function chainHash(data, prevHashHex) {
  const dataBytes = data instanceof ArrayBuffer ? new Uint8Array(data)
    : data instanceof Uint8Array ? data
    : new TextEncoder().encode(data);
  const prevBytes = prevHashHex
    ? hexToBytes(prevHashHex)
    : new Uint8Array(32); // genesis: 32 zero bytes
  const combined = new Uint8Array(dataBytes.length + prevBytes.length);
  combined.set(dataBytes);
  combined.set(prevBytes, dataBytes.length);
  return sha256Hex(combined.buffer);
}

/** Merkle root of an array of hex hashes */
export async function merkleRoot(hashes) {
  if (hashes.length === 0) return '0'.repeat(64);
  if (hashes.length === 1) return hashes[0];
  const pairs = [];
  for (let i = 0; i < hashes.length; i += 2) {
    const a = hashes[i];
    const b = hashes[i + 1] ?? hashes[i]; // odd: duplicate last
    const combined = hexToBytes(a + b);
    pairs.push(await sha256Hex(combined.buffer));
  }
  return merkleRoot(pairs);
}

/** Verify a SHA-256 hash against data */
export async function verifyHash(data, expectedHex) {
  const actual = await sha256Hex(data);
  return actual === expectedHex;
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}
