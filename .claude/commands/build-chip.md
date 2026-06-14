Integrate the ha-chip trust boundary with the rest of HolyAxiom.

The ha-chip module lives in `/Users/jc/Documents/ProofLens/ha-chip/`.
It enforces the core security invariant: **raw sensor data never reaches the app CPU**.

**What's already built:**
- `ha-chip/entropy-pool.js` — 256-byte XOR rolling pool, forward-secret extraction (SHA-256 re-key)
- `ha-chip/sensor-bus.js` — 5 entropy streams: GPS, IMU, audio ADC, optical PRNU, system clock
- `ha-chip/ai-attestor.js` — 7 anomaly detectors (SPOOFED_GPS, REPLAY_ATTACK, CLOCK_JUMP, LOW_ENTROPY, SCREEN_CAPTURE, FROZEN_SENSOR, SYNTHETIC_AUDIO)
- `ha-chip/proof-sealer.js` — ECDSA P-256, non-extractable key in IndexedDB, `verify()` static method
- `ha-chip/chip.js` — `HolyAxiomChip.boot(sessionId)`, `captureBundle(mediaHash)`, `upgradeToHardware('atecc608b')`
- `ha-chip/tests/chip-sim.test.js` — 13 tests, all passing
- `holyaxiom-core/src/hardware.js` — `ChipProvider` wraps chip.js for the core library

**Architecture:**
```
SensorBus → EntropyPool → AIAttestor → ProofSealer → sealed bundle
                                                          ↓
                                              HolyAxiomSession (chip-session.js)
                                                          ↓
                                              MomentChain → ProofPackage
                                                          ↓
                                              Stele DSL (proof-to-stele.js)
                                                          ↓
                                              Solidity → Base blockchain
```

**Your task:** Read existing files, then implement ONE of these:

1. **`holyaxiom-core/src/chip-session.js`** — `HolyAxiomSession` subclass using ha-chip:
   ```js
   class ChipSession extends HolyAxiomSession {
     async start(sessionId) { /* boot chip, then start camera/mic */ }
     async _buildMoment(mediaChunk) { /* call chip.captureBundle() instead of software moment */ }
   }
   ```
   Must be a drop-in replacement — same API as HolyAxiomSession.

2. **`ha-chip/atecc608b-driver.js`** — Real ATECC608B hardware driver:
   - I²C communication via Node.js `i2c-bus` package
   - `init()` — configure slot 0 for P-256 key (ECC_KEY_CONFIG)
   - `sign(hash32)` — produce 64-byte ECDSA signature
   - `getPublicKey()` — read public key from slot 0
   - `getRandom(bytes)` — read from ATECC608B's TRNG
   - Falls back to software if i2c-bus unavailable (for browser/no-hardware environments)

3. **`ha-chip/tests/chip-hardware.test.js`** — Integration test for real ATECC608B:
   - Detects if hardware is present (i2c device scan)
   - If present: tests real signing, public key retrieval, random generation
   - If absent: skips with "HARDWARE NOT CONNECTED — plug in ATECC608B"
   - Compares software vs hardware signatures (should verify with same public key format)

4. **`holyaxiom-app/js/chip-status.js`** — Browser UI component showing chip status:
   - Polls `chip.getStatus()` every 2 seconds
   - Displays: entropy quality bar, active sensors list, anomaly flags, attestation score
   - Shows L0/L1/L2 badge based on detected hardware
   - Exposes `ChipStatusWidget(containerEl)` — drop into any page

Write the complete file. No placeholders. Valid ES module.
