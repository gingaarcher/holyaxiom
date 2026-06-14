/**
 * holyaxiom-app/js/chip-status.js
 *
 * ChipStatusWidget — browser UI component showing chip health in real-time.
 *
 * Usage:
 *   import { ChipStatusWidget } from './chip-status.js';
 *
 *   const widget = new ChipStatusWidget(document.getElementById('chip-panel'));
 *   widget.attach(chip);   // chip is a HolyAxiomChip instance
 *   // widget polls chip.status() every 2s automatically
 *   widget.detach();       // stop polling
 *
 * Or just drop it anywhere with auto-detect:
 *   ChipStatusWidget.autoMount();  // finds [data-chip-status] elements in DOM
 */

// ── Styles (injected once) ────────────────────────────────────────────────────

const STYLES = `
.ha-chip-widget {
  font-family: 'JetBrains Mono', 'Fira Code', monospace;
  background: #0d1117;
  border: 1px solid #1e2a38;
  border-radius: 8px;
  padding: 14px 16px;
  color: #c9d1d9;
  font-size: 12px;
  line-height: 1.6;
  min-width: 260px;
  position: relative;
}
.ha-chip-widget .chip-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.ha-chip-widget .chip-title {
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #8b949e;
}
.ha-chip-widget .chip-level {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: bold;
  letter-spacing: 0.05em;
}
.ha-chip-widget .chip-level.L0 { background: #21262d; color: #8b949e; border: 1px solid #30363d; }
.ha-chip-widget .chip-level.L1 { background: #0d2139; color: #58a6ff; border: 1px solid #1f6feb; }
.ha-chip-widget .chip-level.L2 { background: #0d2a1e; color: #3fb950; border: 1px solid #238636; }
.ha-chip-widget .chip-level.L3 { background: #2a1a00; color: #e3b341; border: 1px solid #9e6a03; }
.ha-chip-widget .chip-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 4px 0;
  gap: 8px;
}
.ha-chip-widget .chip-label {
  color: #8b949e;
  flex-shrink: 0;
}
.ha-chip-widget .chip-value {
  color: #e6edf3;
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ha-chip-widget .chip-bar-wrap {
  flex: 1;
  height: 4px;
  background: #21262d;
  border-radius: 2px;
  overflow: hidden;
  min-width: 40px;
}
.ha-chip-widget .chip-bar {
  height: 100%;
  border-radius: 2px;
  transition: width 0.4s ease, background 0.4s ease;
}
.ha-chip-widget .chip-bar.high  { background: #3fb950; }
.ha-chip-widget .chip-bar.med  { background: #d29922; }
.ha-chip-widget .chip-bar.low  { background: #f85149; }
.ha-chip-widget .chip-sensors {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 8px;
}
.ha-chip-widget .chip-sensor {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 3px;
  border: 1px solid #30363d;
  color: #8b949e;
}
.ha-chip-widget .chip-sensor.active {
  color: #3fb950;
  border-color: #238636;
  background: rgba(63, 185, 80, 0.08);
}
.ha-chip-widget .chip-flags {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.ha-chip-widget .chip-flag {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 3px;
  background: rgba(248, 81, 73, 0.12);
  border: 1px solid rgba(248, 81, 73, 0.4);
  color: #f85149;
}
.ha-chip-widget .chip-divider {
  border: none;
  border-top: 1px solid #21262d;
  margin: 8px 0;
}
.ha-chip-widget .chip-offline {
  color: #6e7681;
  text-align: center;
  padding: 8px 0;
  font-style: italic;
}
.ha-chip-widget .chip-pulse {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  display: inline-block;
  margin-right: 4px;
}
.ha-chip-widget .chip-pulse.on {
  background: #3fb950;
  box-shadow: 0 0 4px #3fb950;
  animation: pulse 2s ease infinite;
}
.ha-chip-widget .chip-pulse.off { background: #6e7681; }
@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}
`;

let stylesInjected = false;
function injectStyles() {
  if (stylesInjected) return;
  stylesInjected = true;
  const style = document.createElement('style');
  style.textContent = STYLES;
  document.head.appendChild(style);
}

// ── ChipStatusWidget ──────────────────────────────────────────────────────────

export class ChipStatusWidget {

  /**
   * @param {HTMLElement} container - DOM element to render into
   * @param {object}      opts
   * @param {number}      [opts.pollMs=2000] - status poll interval
   */
  constructor(container, opts = {}) {
    injectStyles();
    this._container = container;
    this._pollMs    = opts.pollMs ?? 2000;
    this._chip      = null;
    this._timer     = null;
    this._lastStatus = null;
    this._render({ offline: true });
  }

  /** Attach a chip instance and begin polling. */
  attach(chip) {
    this.detach();
    this._chip  = chip;
    this._poll();
    this._timer = setInterval(() => this._poll(), this._pollMs);
    return this;
  }

  /** Stop polling. */
  detach() {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
    this._chip = null;
    return this;
  }

  /** Force a refresh without waiting for the next poll tick. */
  async refresh() {
    if (this._chip) await this._poll();
  }

  // ── Auto-mount (convenience) ──────────────────────────────────────────────

  static autoMount(chip = null) {
    const containers = document.querySelectorAll('[data-chip-status]');
    const widgets = [];
    for (const el of containers) {
      const w = new ChipStatusWidget(el);
      if (chip) w.attach(chip);
      widgets.push(w);
    }
    return widgets;
  }

  // ── Internal ──────────────────────────────────────────────────────────────

  async _poll() {
    if (!this._chip) return;
    try {
      const status = this._chip.status();
      this._lastStatus = status;
      this._render(status);
    } catch(e) {
      this._render({ offline: true, error: e.message });
    }
  }

  _render(status) {
    if (status.offline) {
      this._container.innerHTML = `
        <div class="ha-chip-widget">
          <div class="chip-offline">
            <span class="chip-pulse off"></span>
            ${status.error ? `Chip error: ${esc(status.error)}` : 'Chip offline — not attached'}
          </div>
        </div>`;
      return;
    }

    const level   = inferLevel(status);
    const entropy = status.entropy ?? {};
    const sensors = status.sensors ?? {};
    const entPct  = Math.round((entropy.quality ?? 0));
    const entCls  = entPct >= 70 ? 'high' : entPct >= 40 ? 'med' : 'low';

    const anomalyFlags = (sensors.anomalyFlags ?? []).filter(Boolean);
    const sensorList   = buildSensorList(sensors);
    const uptime       = status.uptime_s ? `${status.uptime_s}s` : '—';
    const seals        = status.sealCount ?? 0;
    const keyId        = status.signerKeyId ? status.signerKeyId.slice(-12) : '—';
    const hwMode       = status.hardwareMode ? 'ATECC608B' : 'Software';

    this._container.innerHTML = `
      <div class="ha-chip-widget">
        <div class="chip-header">
          <span class="chip-title">
            <span class="chip-pulse ${status.running ? 'on' : 'off'}"></span>
            ha-chip
          </span>
          <span class="chip-level ${level}">${level}</span>
        </div>

        <div class="chip-row">
          <span class="chip-label">Entropy</span>
          <div class="chip-bar-wrap">
            <div class="chip-bar ${entCls}" style="width:${entPct}%"></div>
          </div>
          <span class="chip-value" style="min-width:32px">${entPct}%</span>
        </div>

        <div class="chip-row">
          <span class="chip-label">Seals</span>
          <span class="chip-value">${seals.toLocaleString()}</span>
        </div>

        <div class="chip-row">
          <span class="chip-label">Uptime</span>
          <span class="chip-value">${uptime}</span>
        </div>

        <div class="chip-row">
          <span class="chip-label">Key</span>
          <span class="chip-value" title="${status.signerKeyId ?? ''}">…${keyId}</span>
        </div>

        <div class="chip-row">
          <span class="chip-label">Mode</span>
          <span class="chip-value">${hwMode}</span>
        </div>

        <hr class="chip-divider">

        <div class="chip-sensors">
          ${sensorList.map(s => `<span class="chip-sensor ${s.active ? 'active' : ''}">${s.name}</span>`).join('')}
        </div>

        ${anomalyFlags.length > 0 ? `
          <div class="chip-flags">
            ${anomalyFlags.map(f => `<span class="chip-flag">⚠ ${esc(f)}</span>`).join('')}
          </div>` : ''}
      </div>`;
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function inferLevel(status) {
  if (!status.running) return 'L0';

  const hw      = status.hardwareMode;
  const entropy = status.entropy?.quality ?? 0;
  const sensors = status.sensors ?? {};

  // Hardware ATECC608B present → L1 minimum
  if (hw) {
    const atomicClock = sensors.clock?.atomic === true;
    const rtkGps      = sensors.gps?.accuracy_m < 5;
    if (atomicClock && rtkGps) return 'L3';
    if (atomicClock || rtkGps) return 'L2';
    return 'L1';
  }

  // Software only
  if (entropy >= 70) return 'L0';
  return 'L0';
}

function buildSensorList(sensors) {
  return [
    { name: 'GPS',   active: !!sensors.gps   && sensors.gps.source   !== 'unavailable' },
    { name: 'IMU',   active: !!sensors.imu   && sensors.imu.source   !== 'unavailable' },
    { name: 'Audio', active: !!sensors.audio && sensors.audio.source !== 'unavailable' },
    { name: 'PRNU',  active: !!sensors.optical && sensors.optical.source !== 'unavailable' },
    { name: 'Clock', active: !!sensors.clock },
    { name: 'TRNG',  active: (sensors.entropy?.quality ?? 0) > 0 },
  ];
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
