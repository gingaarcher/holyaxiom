/**
 * ha-chip/atecc608b-driver.js
 *
 * ATECC608B I²C Hardware Driver
 *
 * Implements the trust boundary primitives for L1+ hardware:
 *   - ECDSA P-256 signing via ATECC608B's secure enclave
 *   - TRNG random number generation
 *   - Key provisioning in slot 0 (generate or retrieve)
 *
 * Requirements (for hardware path):
 *   - Node.js with `i2c-bus` npm package installed
 *   - ATECC608B wired to I²C bus 1 on Raspberry Pi (default address 0x60)
 *
 * Software fallback activates automatically when:
 *   - Running in a browser (no i2c-bus)
 *   - `i2c-bus` not installed
 *   - I²C device not found at any known address
 *
 * Both paths expose the same async API so callers need no special casing.
 *
 * ATECC608B I²C frame format:
 *   [wordAddr=0x03] [count] [opcode] [param1] [param2L] [param2H] [data?...] [crcL] [crcH]
 *   CRC-16 (polynomial 0x8005, bit-serial LSB-first, no reflection) over bytes [count..data]
 */

// ── Constants ─────────────────────────────────────────────────────────────────

const I2C_DEFAULT_ADDRESS = 0x60;
const I2C_ALT_ADDRESSES   = [0x30, 0x48, 0x58, 0x60, 0x64, 0x68, 0x6A, 0x6C, 0x6E];
const I2C_BUS_NUMBER      = 1;     // /dev/i2c-1 on Raspberry Pi
const KEY_SLOT            = 0;     // ATECC608B key slot for our P-256 keypair

// Command word address (always 0x03 for a full command)
const WORD_ADDR_COMMAND = 0x03;

// Opcodes
const OP_RANDOM  = 0x1B;
const OP_NONCE   = 0x16;
const OP_SIGN    = 0x41;
const OP_GEN_KEY = 0x40;
const OP_INFO    = 0x30;

// GenKey modes
const GENKEY_GENERATE    = 0x04; // generate new private key + return public key
const GENKEY_PUBLIC_ONLY = 0x00; // return public key for existing key (no re-gen)

// Nonce modes
const NONCE_PASSTHROUGH = 0x03; // load 32-byte message directly into TempKey

// Sign modes
const SIGN_INTERNAL = 0x80; // sign TempKey with slot key

// Status / response bytes
const STATUS_SUCCESS  = 0x00;
const STATUS_WAKE_OK  = 0x11;
const STATUS_BUSY     = 0xFF;

// Worst-case execution times in milliseconds (from datasheet Table 9-4)
const EXEC_MS = {
  [OP_RANDOM]:  23,
  [OP_NONCE]:    7,
  [OP_SIGN]:   115,
  [OP_GEN_KEY]:115,
  [OP_INFO]:     1,
};

// Wake timing (microseconds expressed as ms fractions)
const WAKE_LOW_MS   = 0.08;  // 80µs SDA-low pulse → use 0-byte write at bus-init
const WAKE_DELAY_MS = 2;     // 1.5ms min; use 2ms for safety
const WAKE_RETRY    = 3;

// ── Public API ────────────────────────────────────────────────────────────────

export class ATECC608BDriver {

  constructor(opts = {}) {
    this._busNumber  = opts.busNumber  ?? I2C_BUS_NUMBER;
    this._address    = opts.address    ?? I2C_DEFAULT_ADDRESS;
    this._bus        = null;
    this._inited     = false;
    this._hardware   = false;       // true when real device is confirmed
    this._publicKeyHex  = null;
    this._softwareFallback = null;  // SoftwareFallback instance
  }

  /**
   * Open the I²C bus and confirm the device is present.
   * If hardware is unavailable, silently activates software fallback.
   * @returns {{ hardware: boolean, address: number|null, publicKeyHex: string }}
   */
  async init() {
    if (this._inited) return this._initResult();

    const hwOk = await this._tryHardware();
    if (!hwOk) {
      this._softwareFallback = new SoftwareFallback();
      await this._softwareFallback.init();
      this._hardware = false;
    }

    this._inited = true;
    this._publicKeyHex = this._hardware
      ? await this._hwGetPublicKey()
      : this._softwareFallback.publicKeyHex;

    return this._initResult();
  }

  /**
   * Sign a 32-byte digest.
   * @param {Uint8Array|Buffer} hash32 - 32-byte SHA-256 digest
   * @returns {Uint8Array} 64-byte ECDSA signature (R ∥ S)
   */
  async sign(hash32) {
    this._assertInited();
    if (!this._hardware) return this._softwareFallback.sign(hash32);

    const h = toBytes(hash32, 32, 'hash32');

    // Step 1: Load digest into TempKey via Nonce(Passthrough)
    await this._command(OP_NONCE, NONCE_PASSTHROUGH, 0, h);
    await this._readResponse(1); // expect 1-byte success response

    // Step 2: Sign TempKey with key in slot 0
    const sigResp = await this._command(OP_SIGN, SIGN_INTERNAL, KEY_SLOT, null);
    const sigBytes = await this._readResponse(64);

    return sigBytes;
  }

  /**
   * Return the public key for slot 0.
   * @returns {Uint8Array} 64-byte uncompressed P-256 public key (X ∥ Y, no 0x04 prefix)
   */
  async getPublicKey() {
    this._assertInited();
    if (!this._hardware) return hexToBytes(this._softwareFallback.publicKeyHex);
    return this._hwGetPublicKey();
  }

  /**
   * Generate `numBytes` of hardware-random bytes.
   * Each Random command yields 32 bytes. Multiple calls are chained for larger requests.
   * @param {number} numBytes
   * @returns {Uint8Array}
   */
  async getRandom(numBytes) {
    this._assertInited();
    if (!this._hardware) return this._softwareFallback.getRandom(numBytes);

    const out = new Uint8Array(numBytes);
    let offset = 0;
    while (offset < numBytes) {
      await this._command(OP_RANDOM, 0x00, 0, null);
      const rand32 = await this._readResponse(32);
      const take = Math.min(32, numBytes - offset);
      out.set(rand32.subarray(0, take), offset);
      offset += take;
    }
    return out;
  }

  /**
   * Provision slot 0 with a new P-256 key.
   * WARNING: This is irreversible — the old key is permanently destroyed.
   * Returns the public key of the newly generated key.
   * @returns {Uint8Array} 64-byte public key (X ∥ Y)
   */
  async provisionNewKey() {
    this._assertInited();
    if (!this._hardware) return this._softwareFallback.provisionNewKey();

    await this._command(OP_GEN_KEY, GENKEY_GENERATE, KEY_SLOT, null);
    const pubKey = await this._readResponse(64);
    this._publicKeyHex = bytesToHex(pubKey);
    return pubKey;
  }

  /**
   * Release I²C bus resources. Safe to call even if init() was never called.
   */
  async close() {
    if (this._bus) {
      try { await this._bus.close(); } catch { /* ignore */ }
      this._bus = null;
    }
  }

  get hardware() { return this._hardware; }
  get publicKeyHex() { return this._publicKeyHex; }

  // ── Hardware I²C operations ───────────────────────────────────────────────

  async _tryHardware() {
    if (typeof window !== 'undefined') return false; // browser — skip
    try {
      const i2cBus = await import('i2c-bus');
      this._bus = await i2cBus.openPromisified(this._busNumber);
    } catch {
      return false; // i2c-bus not installed or bus not accessible
    }

    // Probe for device at known addresses
    const found = await this._probeAddresses();
    if (!found) {
      await this.close();
      return false;
    }

    // Send wake sequence and confirm response
    const awake = await this._wake();
    if (!awake) {
      await this.close();
      return false;
    }

    this._hardware = true;
    return true;
  }

  async _probeAddresses() {
    const addresses = [this._address, ...I2C_ALT_ADDRESSES.filter(a => a !== this._address)];
    for (const addr of addresses) {
      try {
        const buf = Buffer.alloc(1);
        await this._bus.i2cRead(addr, 1, buf);
        this._address = addr;
        return true;
      } catch { /* not at this address */ }
    }
    return false;
  }

  /**
   * Send ATECC608B wake-up sequence and read response.
   * Wake is triggered by writing a 0x00 byte to the broadcast address 0x00,
   * which holds SDA low long enough (~80µs at 100 kHz) to wake the device.
   */
  async _wake() {
    for (let attempt = 0; attempt < WAKE_RETRY; attempt++) {
      try {
        // Broadcast 0x00 → creates SDA-low pulse at 100 kHz
        await this._bus.i2cWrite(0x00, 1, Buffer.from([0x00])).catch(() => {});
        await sleep(WAKE_DELAY_MS);

        // Read 4-byte wake response
        const resp = Buffer.alloc(4);
        await this._bus.i2cRead(this._address, 4, resp);

        // Response: [0x04, STATUS_WAKE_OK, crcL, crcH]
        if (resp[0] === 0x04 && resp[1] === STATUS_WAKE_OK) return true;
      } catch { /* try again */ }
      await sleep(5);
    }
    return false;
  }

  /**
   * Send a command frame to the ATECC608B.
   * Frame: [0x03, count, opcode, param1, param2L, param2H, data?, crcL, crcH]
   */
  async _command(opcode, param1, param2, data) {
    const dataBytes = data ? toBytes(data) : new Uint8Array(0);
    const count     = 1 + 1 + 1 + 2 + dataBytes.length + 2; // count+op+p1+p2+data+crc

    const frame = new Uint8Array(1 + count); // +1 for word address
    let i = 0;
    frame[i++] = WORD_ADDR_COMMAND;
    frame[i++] = count;
    frame[i++] = opcode;
    frame[i++] = param1;
    frame[i++] = param2 & 0xFF;
    frame[i++] = (param2 >> 8) & 0xFF;
    frame.set(dataBytes, i);
    i += dataBytes.length;

    // CRC over frame[1..i-1] (from count byte through end of data)
    const crc = crc16(frame.subarray(1, i));
    frame[i++] = crc & 0xFF;
    frame[i++] = (crc >> 8) & 0xFF;

    await this._bus.i2cWrite(this._address, frame.length, Buffer.from(frame));
    await sleep(EXEC_MS[opcode] ?? 20);
  }

  /**
   * Read a response from the ATECC608B.
   * First reads 4 bytes to get the count, then reads the full frame.
   * @param {number} expectedDataLen  expected data payload length in bytes
   * @returns {Uint8Array} data payload (strips count + CRC)
   */
  async _readResponse(expectedDataLen) {
    const totalLen = 1 + expectedDataLen + 2; // count + data + crc
    const buf      = Buffer.alloc(totalLen);

    await this._bus.i2cRead(this._address, totalLen, buf);

    const count = buf[0];
    if (count !== totalLen) {
      // Status-only response: [count=4, status, crcL, crcH]
      if (count === 4) {
        const status = buf[1];
        if (status !== STATUS_SUCCESS) {
          throw new ATECC608BError(`Command failed with status 0x${status.toString(16)}`);
        }
        return new Uint8Array(0);
      }
      throw new ATECC608BError(`Unexpected response length: got ${count}, expected ${totalLen}`);
    }

    // Verify response CRC
    const payload = buf.subarray(0, count - 2);
    const crcActual  = buf[count - 2] | (buf[count - 1] << 8);
    const crcExpected = crc16(payload);
    if (crcActual !== crcExpected) {
      throw new ATECC608BError(`CRC mismatch in response: got 0x${crcActual.toString(16)}, expected 0x${crcExpected.toString(16)}`);
    }

    // Status byte check for data responses
    if (expectedDataLen === 1) {
      const status = buf[1];
      if (status !== STATUS_SUCCESS) {
        throw new ATECC608BError(`Command returned error status 0x${status.toString(16)}`);
      }
    }

    return new Uint8Array(buf.subarray(1, count - 2));
  }

  async _hwGetPublicKey() {
    await this._command(OP_GEN_KEY, GENKEY_PUBLIC_ONLY, KEY_SLOT, null);
    return this._readResponse(64);
  }

  _assertInited() {
    if (!this._inited) throw new ATECC608BError('Driver not initialized — call init() first');
  }

  _initResult() {
    return {
      hardware:     this._hardware,
      address:      this._hardware ? this._address : null,
      publicKeyHex: this._publicKeyHex,
      mode:         this._hardware ? 'atecc608b' : 'software',
    };
  }
}

// ── ATECC608B CRC-16 ──────────────────────────────────────────────────────────
//
// Polynomial 0x8005, initial value 0, bit-serial LSB-first per byte.
// Matches cryptoauthlib atCRC() exactly — do not change bit ordering.

function crc16(data) {
  let crc = 0;
  for (let i = 0; i < data.length; i++) {
    for (let bit = 0x01; bit !== 0x100; bit <<= 1) {
      const dataBit = (data[i] & bit) ? 1 : 0;
      const crcBit  = crc >> 15;
      crc = (crc << 1) & 0xFFFF;
      if (dataBit !== crcBit) crc ^= 0x8005;
    }
  }
  return crc;
}

// ── Software Fallback ─────────────────────────────────────────────────────────
//
// Functionally identical output to the hardware path.
// Used in browsers and when hardware is not connected.
// The probe-and-fallback in init() makes this transparent to callers.

class SoftwareFallback {

  constructor() {
    this._keyPair = null;
    this.publicKeyHex = null;
  }

  async init() {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    this._keyPair = pair;

    const raw = await crypto.subtle.exportKey('raw', pair.publicKey);
    // raw is 65 bytes: 0x04 prefix + 32-byte X + 32-byte Y
    // Strip the 0x04 prefix to match ATECC608B format (X ∥ Y only)
    this.publicKeyHex = bytesToHex(new Uint8Array(raw).subarray(1));
  }

  async sign(hash32) {
    const data   = toBytes(hash32, 32, 'hash32');
    const sigBuf = await crypto.subtle.sign(
      { name: 'ECDSA', hash: { name: 'SHA-256' } },
      this._keyPair.privateKey,
      data
    );
    return new Uint8Array(sigBuf); // 64-byte DER in Web Crypto → actually IEEE P1363 (R ∥ S)
  }

  async getRandom(numBytes) {
    const out = new Uint8Array(numBytes);
    crypto.getRandomValues(out);
    return out;
  }

  async provisionNewKey() {
    await this.init(); // regenerates key
    return hexToBytes(this.publicKeyHex);
  }
}

// ── Errors ────────────────────────────────────────────────────────────────────

export class ATECC608BError extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'ATECC608BError';
  }
}

// ── Static probe helper ───────────────────────────────────────────────────────

/**
 * Quick hardware presence check — returns true if an ATECC608B is detected
 * at any known I²C address on bus 1. Does not init the driver.
 */
export async function probeATECC608B(busNumber = I2C_BUS_NUMBER) {
  if (typeof window !== 'undefined') return false;
  try {
    const i2cBus = await import('i2c-bus');
    const bus    = await i2cBus.openPromisified(busNumber);
    let found    = false;
    for (const addr of I2C_ALT_ADDRESSES) {
      try {
        const buf = Buffer.alloc(1);
        await bus.i2cRead(addr, 1, buf);
        found = true;
        break;
      } catch { /* not here */ }
    }
    await bus.close();
    return found;
  } catch {
    return false;
  }
}

/**
 * Create and initialize a driver — one-liner for most callers.
 */
export async function openATECC608B(opts = {}) {
  const driver = new ATECC608BDriver(opts);
  await driver.init();
  return driver;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function toBytes(input, expectedLen = null, label = 'input') {
  let bytes;
  if (input instanceof Uint8Array) bytes = input;
  else if (Buffer.isBuffer?.(input))  bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
  else if (typeof input === 'string') bytes = hexToBytes(input);
  else throw new ATECC608BError(`${label}: expected Uint8Array, Buffer, or hex string`);

  if (expectedLen !== null && bytes.length !== expectedLen) {
    throw new ATECC608BError(`${label}: expected ${expectedLen} bytes, got ${bytes.length}`);
  }
  return bytes;
}

function bytesToHex(bytes) {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  if (hex.length % 2 !== 0) throw new ATECC608BError('Odd-length hex string');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
