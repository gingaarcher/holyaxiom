/**
 * ha-chip/sensor-bus.js
 *
 * Chip-level sensor bus — intercepts ALL physical signals
 * before they reach the main application CPU.
 *
 * In hardware: this is a dedicated MCU (e.g. STM32H7 or Nordic nRF9160)
 * sitting between the sensor array and the application processor.
 * Sensors wire DIRECTLY to the MCU's GPIO/UART/SPI/I2C pins.
 * The application CPU only receives signed proof bundles — never raw data.
 *
 * Simulation mode (software): polls browser APIs on a tight loop,
 * injects noise to simulate quantization and thermal drift.
 *
 * Hardware pin map (target PCB):
 *   PA0  → CSAC PPS signal (1 pulse/second, atomic reference)
 *   UART1 → GPS (u-blox ZED-F9K NMEA + UBX binary)
 *   SPI1  → ATECC608B (ECDSA signing engine)
 *   I2C1  → IMU (ICM-42688-P accelerometer/gyroscope)
 *   ADC1  → Microphone (direct ADC, not USB audio)
 *   GPIO  → Optical sensor / camera trigger
 */

import { EntropyPool, ChipError } from './entropy-pool.js';

const IS_BROWSER = typeof navigator !== 'undefined';

export class SensorBus {

  constructor(pool) {
    this._pool     = pool;        // EntropyPool to feed
    this._running  = false;
    this._timers   = [];
    this._readings = {
      gps:    null,
      imu:    null,
      clock:  null,
      audio:  null,
      optical: null,
    };
    this._callbacks = new Map();  // event → [fn]
  }

  // ── Start all sensor feeds ────────────────────────────────────────────────

  async start() {
    if (this._running) return;
    this._running = true;

    // Start all buses in parallel
    await Promise.allSettled([
      this._startClock(),
      this._startGPS(),
      this._startIMU(),
      this._startAudio(),
      this._startOptical(),
    ]);

    this._emit('ready', { sources: this._pool.sourceList });
  }

  stop() {
    this._running = false;
    this._timers.forEach(t => clearInterval(t));
    this._timers = [];
    this._emit('stopped', {});
  }

  // ── Clock bus (CSAC PPS / system fallback) ────────────────────────────────

  async _startClock() {
    // Hardware: CSAC PPS → GPIO interrupt → capture CPU cycle counter
    // Here: performance.now() with simulated sub-ms jitter

    const poll = () => {
      if (!this._running) return;

      const now      = performance.now();
      const unix_ms  = Date.now();

      // Simulate CSAC jitter: ±50ns (software: ±0.05ms)
      const jitterNs = Math.floor(Math.random() * 100 - 50) * 1000;
      const subMs    = (now % 1) * 1e6; // sub-millisecond in nanoseconds

      // Feed raw timing bytes into entropy pool
      const bytes = new Uint8Array(8);
      new DataView(bytes.buffer).setBigInt64(0, BigInt(unix_ms * 1e6 + jitterNs), false);
      this._pool.ingest(bytes, 'clock-pps');
      this._pool.ingestTiming(Math.abs(jitterNs) + Math.floor(subMs), 'clock-jitter');

      this._readings.clock = {
        unix_ms,
        source:         'system-clock',  // → 'csac' when hardware present
        uncertainty_ms: 1,               // → 0.000001 when CSAC present
        atomic:         false,           // → true when CSAC present
        jitterNs,
      };

      this._emit('clock', this._readings.clock);
    };

    this._timers.push(setInterval(poll, 100)); // 10Hz clock feed
    poll();
  }

  // ── GPS bus (u-blox ZED-F9K UART) ────────────────────────────────────────

  async _startGPS() {
    if (!IS_BROWSER) return this._simulateGPS();

    // Request geolocation permission
    if (!navigator.geolocation) return;

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (!this._running) return;

        const { latitude, longitude, altitude, accuracy, altitudeAccuracy } = pos.coords;

        // Feed GPS entropy: sub-meter coordinate noise = physical randomness
        const latBytes = new Uint8Array(8);
        const lonBytes = new Uint8Array(8);
        new DataView(latBytes.buffer).setFloat64(0, latitude,  false);
        new DataView(lonBytes.buffer).setFloat64(0, longitude, false);
        this._pool.ingest(latBytes, 'gps-lat');
        this._pool.ingest(lonBytes, 'gps-lon');

        // Sub-ms GPS timing jitter (physical: ~100ns)
        const timingMs = pos.timestamp % 1; // fractional ms
        this._pool.ingestTiming(Math.floor(timingMs * 1e6), 'gps-timing');

        this._readings.gps = {
          lat: latitude, lon: longitude,
          alt: altitude ?? 0,
          accuracy_m: accuracy,
          altAccuracy_m: altitudeAccuracy,
          source: 'gps-api',   // → 'ubx-f9k' when hardware UART
          timestamp: pos.timestamp,
        };
        this._emit('gps', this._readings.gps);
      },
      () => this._simulateGPS(),
      { enableHighAccuracy: true, maximumAge: 0 }
    );

    this._timers.push({ ref: watchId, clear: () => navigator.geolocation.clearWatch(watchId) });
  }

  _simulateGPS() {
    // Simulation: static location with realistic noise
    const baseLat = 37.7749, baseLon = -122.4194;
    const poll = () => {
      if (!this._running) return;
      const noise = () => (Math.random() - 0.5) * 0.0001;
      this._readings.gps = {
        lat: baseLat + noise(), lon: baseLon + noise(),
        alt: 15, accuracy_m: 3 + Math.random() * 2,
        source: 'simulated',
      };
      const latBytes = new Uint8Array(8);
      new DataView(latBytes.buffer).setFloat64(0, this._readings.gps.lat, false);
      this._pool.ingest(latBytes, 'gps-sim');
      this._emit('gps', this._readings.gps);
    };
    this._timers.push(setInterval(poll, 1000));
    poll();
  }

  // ── IMU bus (ICM-42688-P via SPI) ────────────────────────────────────────

  async _startIMU() {
    if (!IS_BROWSER || !window.DeviceMotionEvent) return this._simulateIMU();

    // Request permission on iOS
    if (typeof DeviceMotionEvent.requestPermission === 'function') {
      try { await DeviceMotionEvent.requestPermission(); } catch { return this._simulateIMU(); }
    }

    const handler = (e) => {
      if (!this._running) return;
      const { x, y, z } = e.acceleration ?? e.accelerationIncludingGravity ?? { x:0, y:0, z:0 };
      const gx = e.rotationRate?.alpha ?? 0;
      const gy = e.rotationRate?.beta  ?? 0;
      const gz = e.rotationRate?.gamma ?? 0;

      // LSBs of 16-bit sensor registers carry thermal noise → entropy
      const raw = new Uint8Array(12);
      const dv  = new DataView(raw.buffer);
      dv.setInt16(0,  Math.round((x  ?? 0) * 1000), false);
      dv.setInt16(2,  Math.round((y  ?? 0) * 1000), false);
      dv.setInt16(4,  Math.round((z  ?? 0) * 1000), false);
      dv.setInt16(6,  Math.round(gx * 1000), false);
      dv.setInt16(8,  Math.round(gy * 1000), false);
      dv.setInt16(10, Math.round(gz * 1000), false);
      this._pool.ingest(raw, 'imu-accel');

      this._readings.imu = { x: x??0, y: y??0, z: z??0, gx, gy, gz, source: 'device-motion' };
      this._emit('imu', this._readings.imu);
    };

    window.addEventListener('devicemotion', handler);
    this._timers.push({ ref: null, clear: () => window.removeEventListener('devicemotion', handler) });
  }

  _simulateIMU() {
    const poll = () => {
      if (!this._running) return;
      const r = () => (Math.random() - 0.5) * 0.2;
      this._readings.imu = { x: r(), y: r(), z: 9.8 + r()*0.01, gx: r()*0.1, gy: r()*0.1, gz: r()*0.1, source: 'simulated' };
      const bytes = new Uint8Array(4);
      crypto.getRandomValues(bytes); // thermal noise simulation
      this._pool.ingest(bytes, 'imu-sim');
      this._emit('imu', this._readings.imu);
    };
    this._timers.push(setInterval(poll, 50)); // 20Hz
    poll();
  }

  // ── Audio bus (direct ADC → thermal noise) ────────────────────────────────

  async _startAudio() {
    if (!IS_BROWSER || !navigator.mediaDevices) return;
    try {
      const stream  = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      const ctx     = new AudioContext();
      const source  = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);

      const buf = new Float32Array(analyser.fftSize);
      const poll = () => {
        if (!this._running) { ctx.close(); stream.getTracks().forEach(t => t.stop()); return; }
        analyser.getFloatTimeDomainData(buf);

        // Convert first 16 samples to bytes — thermal noise in LSBs
        const bytes = new Uint8Array(16);
        for (let i = 0; i < 16; i++) {
          bytes[i] = Math.floor((buf[i] + 1) * 127.5) & 0xFF;
        }
        this._pool.ingest(bytes, 'audio-adc');
        this._readings.audio = { rms: Math.sqrt(buf.reduce((s,v) => s + v*v, 0) / buf.length), source: 'audio-adc' };
        this._emit('audio', this._readings.audio);
      };

      this._timers.push(setInterval(poll, 200)); // 5Hz audio samples
    } catch { /* mic not available — skip */ }
  }

  // ── Optical bus (camera sensor noise / PRNU) ──────────────────────────────

  async _startOptical() {
    // PRNU (Photo Response Non-Uniformity): every camera sensor has a unique
    // fixed-pattern noise fingerprint. Extracting LSBs gives hardware entropy.
    // Hardware: direct camera → chip pipeline (no OS involvement)
    // Here: canvas pixel noise extraction

    if (!IS_BROWSER || !navigator.mediaDevices) return;

    try {
      const stream  = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      const video   = document.createElement('video');
      video.srcObject = stream;
      video.muted   = true;
      await video.play();

      const canvas  = document.createElement('canvas');
      canvas.width  = 16; canvas.height = 16;
      const ctx     = canvas.getContext('2d');

      const poll = () => {
        if (!this._running) { stream.getTracks().forEach(t => t.stop()); return; }
        ctx.drawImage(video, 0, 0, 16, 16);
        const pixels = ctx.getImageData(0, 0, 16, 16).data; // RGBA

        // Extract LSBs — these are the PRNU noise floor
        const bytes = new Uint8Array(32);
        for (let i = 0; i < 32; i++) {
          bytes[i] = pixels[i * 4] & 0x03; // 2 LSBs of red channel
        }
        this._pool.ingest(bytes, 'optical-prnu');
        this._readings.optical = { source: 'camera-prnu', quality: 'active' };
        this._emit('optical', this._readings.optical);
      };

      this._timers.push(setInterval(poll, 500)); // 2Hz optical
    } catch { /* camera not available */ }
  }

  // ── Event system ──────────────────────────────────────────────────────────

  on(event, fn) {
    if (!this._callbacks.has(event)) this._callbacks.set(event, []);
    this._callbacks.get(event).push(fn);
    return this;
  }

  _emit(event, data) {
    this._callbacks.get(event)?.forEach(fn => fn(data));
  }

  // ── Snapshot of all current readings ──────────────────────────────────────

  snapshot() {
    return {
      clock:   this._readings.clock,
      gps:     this._readings.gps,
      imu:     this._readings.imu,
      audio:   this._readings.audio,
      optical: this._readings.optical,
      entropy: this._pool.status(),
    };
  }
}
