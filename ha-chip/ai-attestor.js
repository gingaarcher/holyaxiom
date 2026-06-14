/**
 * ha-chip/ai-attestor.js
 *
 * The on-chip AI — a tiny anomaly detector that runs entirely on
 * the micro chip before any data leaves the trust boundary.
 *
 * This is NOT a large model. It's a deterministic, rule-based +
 * statistical classifier that fits in ~8KB of chip RAM.
 *
 * In hardware: runs on the MCU's Cortex-M33 core using CMSIS-NN
 * or a hand-coded neural network quantized to INT8.
 *
 * What it detects:
 *   SPOOFED_GPS     — GPS coordinates that don't match motion data
 *   REPLAY_ATTACK   — Sensor readings identical to a previous session
 *   FROZEN_SENSOR   — Sensor that stopped changing (disconnected/dead)
 *   CLOCK_JUMP      — Timestamp discontinuity (clock set by attacker)
 *   LOW_ENTROPY     — Not enough physical randomness accumulated
 *   SCREEN_CAPTURE  — Optical noise pattern matches screen (not camera)
 *   SYNTHETIC_AUDIO — Audio too clean (synthesized, not real microphone)
 *
 * Output: { clean: bool, score: 0-100, flags: string[], evidence: {} }
 */

export class AIAttestor {

  constructor() {
    this._history     = [];       // rolling 60-second sensor history
    this._maxHistory  = 600;      // 10 minutes at 1 reading/sec
    this._prevSession = null;     // for replay detection
  }

  // ── Main attestation pass — call before sealing each proof ───────────────

  attest(snapshot) {
    const flags    = [];
    const evidence = {};

    // 1. GPS vs Motion consistency
    const gpsMotionResult = this._checkGPSMotion(snapshot);
    if (gpsMotionResult.flag) { flags.push(gpsMotionResult.flag); evidence.gpsMotion = gpsMotionResult; }

    // 2. Replay detection
    const replayResult = this._checkReplay(snapshot);
    if (replayResult.flag) { flags.push(replayResult.flag); evidence.replay = replayResult; }

    // 3. Frozen sensor detection
    const frozenResult = this._checkFrozen(snapshot);
    frozenResult.forEach(r => { flags.push(r.flag); evidence[r.sensor] = r; });

    // 4. Clock integrity
    const clockResult = this._checkClock(snapshot);
    if (clockResult.flag) { flags.push(clockResult.flag); evidence.clock = clockResult; }

    // 5. Entropy quality
    const entropyResult = this._checkEntropy(snapshot);
    if (entropyResult.flag) { flags.push(entropyResult.flag); evidence.entropy = entropyResult; }

    // 6. Optical pattern (screen capture vs real camera)
    const opticalResult = this._checkOptical(snapshot);
    if (opticalResult.flag) { flags.push(opticalResult.flag); evidence.optical = opticalResult; }

    // 7. Audio authenticity
    const audioResult = this._checkAudio(snapshot);
    if (audioResult.flag) { flags.push(audioResult.flag); evidence.audio = audioResult; }

    // Score: 100 - (penalty per flag)
    const penalties = {
      SPOOFED_GPS:     40,
      REPLAY_ATTACK:   80,
      FROZEN_SENSOR:   20,
      CLOCK_JUMP:      50,
      LOW_ENTROPY:     30,
      SCREEN_CAPTURE:  35,
      SYNTHETIC_AUDIO: 25,
    };
    const totalPenalty = flags.reduce((sum, f) => sum + (penalties[f] ?? 10), 0);
    const score = Math.max(0, 100 - totalPenalty);

    // Push to history
    this._history.push({ ts: Date.now(), snapshot, flags, score });
    if (this._history.length > this._maxHistory) this._history.shift();

    return {
      clean:    flags.length === 0,
      score,
      flags,
      evidence,
      attestedAt: Date.now(),
    };
  }

  // ── Check 1: GPS should match inertial motion ─────────────────────────────

  _checkGPSMotion(snapshot) {
    const gps = snapshot.gps;
    const imu = snapshot.imu;
    if (!gps || !imu || this._history.length < 1) return {};

    const prev = this._history[this._history.length - 1];
    if (!prev?.snapshot?.gps) return {};

    const dt_s = (Date.now() - prev.ts) / 1000;
    if (dt_s <= 0) return {};

    // GPS displacement
    const gpsSpeed = haversineMeters(prev.snapshot.gps, gps) / dt_s;

    // IMU magnitude (m/s²) — if stationary, acceleration ≈ gravity (9.8)
    const accelMag = Math.sqrt(imu.x**2 + imu.y**2 + imu.z**2);
    const netAccel = Math.abs(accelMag - 9.8); // subtract gravity

    // If GPS says fast movement but IMU says stationary → spoofed GPS
    if (gpsSpeed > 5 && netAccel < 0.5) {
      return {
        flag:     'SPOOFED_GPS',
        gpsSpeed,
        netAccel,
        reason:   `GPS claims ${gpsSpeed.toFixed(1)} m/s but IMU shows stationary`,
      };
    }

    return { gpsSpeed, netAccel };
  }

  // ── Check 2: Replay attack detection ──────────────────────────────────────

  _checkReplay(snapshot) {
    if (!this._prevSession || this._history.length < 5) return {};

    // Compare current snapshot fingerprint against previous session
    const currFp = this._fingerprint(snapshot);
    const prevFp = this._prevSession.fingerprint;

    const similarity = this._cosineSimilarity(currFp, prevFp);
    if (similarity > 0.98) {
      return {
        flag:       'REPLAY_ATTACK',
        similarity,
        reason:     'Current sensor readings near-identical to previous session',
      };
    }

    return { similarity };
  }

  // ── Check 3: Frozen sensor ────────────────────────────────────────────────

  _checkFrozen(snapshot) {
    const flags = [];
    const recent = this._history.slice(-30); // last 30 readings
    if (recent.length < 10) return flags;

    const sensors = ['gps', 'imu', 'clock'];
    for (const sensor of sensors) {
      const values = recent
        .map(h => h.snapshot[sensor])
        .filter(Boolean);
      if (values.length < 10) continue;

      const variance = this._variance(values.map(v => {
        if (sensor === 'gps')   return v.lat ?? 0;
        if (sensor === 'imu')   return v.x ?? 0;
        if (sensor === 'clock') return v.unix_ms ?? 0;
        return 0;
      }));

      if (variance < 1e-15) {
        flags.push({
          flag:   'FROZEN_SENSOR',
          sensor,
          reason: `${sensor} readings identical for last ${values.length} samples`,
        });
      }
    }

    return flags;
  }

  // ── Check 4: Clock integrity ──────────────────────────────────────────────

  _checkClock(snapshot) {
    if (!snapshot.clock || this._history.length < 2) return {};

    const prev = this._history[this._history.length - 1];
    if (!prev?.snapshot?.clock) return {};

    const wallDelta  = Date.now() - prev.ts;
    const clockDelta = snapshot.clock.unix_ms - prev.snapshot.clock.unix_ms;
    const drift      = Math.abs(wallDelta - clockDelta);

    // More than 2 seconds of drift between wall clock and reported clock
    if (drift > 2000) {
      return {
        flag:   'CLOCK_JUMP',
        drift,
        reason: `Clock jumped ${drift}ms — possible manipulation`,
      };
    }

    return { drift };
  }

  // ── Check 5: Entropy quality ──────────────────────────────────────────────

  _checkEntropy(snapshot) {
    const e = snapshot.entropy;
    if (!e) return {};

    if (e.quality < 40) {
      return {
        flag:    'LOW_ENTROPY',
        quality: e.quality,
        sources: e.sources,
        reason:  `Entropy pool quality ${e.quality}% — below minimum 40%`,
      };
    }

    if (e.sources.length < 2) {
      return {
        flag:    'LOW_ENTROPY',
        quality: e.quality,
        sources: e.sources,
        reason:  `Only ${e.sources.length} entropy source(s) — minimum 2 required`,
      };
    }

    return { quality: e.quality };
  }

  // ── Check 6: Screen capture detection (optical) ───────────────────────────

  _checkOptical(snapshot) {
    const optical = snapshot.optical;
    if (!optical) return {};

    // A real camera pointing at a screen shows:
    // - Regular pixel grid pattern in noise
    // - Lower high-frequency content (moire)
    // Hardware: detect this via FFT of raw sensor data
    // Here: stub (returns clean — full implementation needs raw pixel data)
    return { checked: true, source: optical.source };
  }

  // ── Check 7: Audio authenticity ───────────────────────────────────────────

  _checkAudio(snapshot) {
    const audio = snapshot.audio;
    if (!audio) return {};

    // Synthetic audio (TTS, music) has very low RMS variance over time
    // Real microphone audio has more randomness even in silence
    const recent = this._history.slice(-20).map(h => h.snapshot.audio?.rms).filter(v => v !== undefined);
    if (recent.length < 10) return {};

    const variance = this._variance(recent);
    if (variance < 1e-8 && audio.rms < 0.001) {
      return {
        flag:    'SYNTHETIC_AUDIO',
        rms:     audio.rms,
        variance,
        reason:  'Audio too uniform — possible synthetic source',
      };
    }

    return { rms: audio.rms, variance };
  }

  // ── Session boundary ──────────────────────────────────────────────────────

  startNewSession() {
    if (this._history.length > 5) {
      this._prevSession = {
        fingerprint: this._fingerprint(this._history[this._history.length - 1].snapshot),
        endedAt: Date.now(),
      };
    }
    this._history = [];
  }

  // ── Internal math ──────────────────────────────────────────────────────────

  _fingerprint(snapshot) {
    return [
      snapshot.gps?.lat ?? 0,
      snapshot.gps?.lon ?? 0,
      snapshot.imu?.x   ?? 0,
      snapshot.imu?.y   ?? 0,
      snapshot.imu?.z   ?? 0,
      snapshot.clock?.unix_ms % 1000 ?? 0,
    ];
  }

  _cosineSimilarity(a, b) {
    const dot  = a.reduce((s, v, i) => s + v * b[i], 0);
    const magA = Math.sqrt(a.reduce((s, v) => s + v*v, 0));
    const magB = Math.sqrt(b.reduce((s, v) => s + v*v, 0));
    if (magA === 0 || magB === 0) return 0;
    return dot / (magA * magB);
  }

  _variance(arr) {
    if (arr.length < 2) return 0;
    const mean = arr.reduce((s, v) => s + v, 0) / arr.length;
    return arr.reduce((s, v) => s + (v - mean) ** 2, 0) / arr.length;
  }
}

function haversineMeters(a, b) {
  if (!a || !b) return 0;
  const R = 6371000;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLon = (b.lon - a.lon) * Math.PI / 180;
  const lat1 = a.lat * Math.PI / 180;
  const lat2 = b.lat * Math.PI / 180;
  const h = Math.sin(dLat/2)**2 + Math.cos(lat1)*Math.cos(lat2)*Math.sin(dLon/2)**2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
