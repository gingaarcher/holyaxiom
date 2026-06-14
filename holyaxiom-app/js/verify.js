/**
 * HolyAxiom — Verify Page
 *
 * Full pipeline verification: cryptographic chain + Stele claim evaluation.
 * Loads a ProofPackage from file-drop, localStorage, or chain-root lookup.
 */

import { verifier, MomentChain } from '../../holyaxiom-core/index.js';
import stele                     from '../../stele/index.js';

// ── Boot ──────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
  initDropZone();
  initFileInput();
  initRootLookup();
  tryLoadFromState();
});

function tryLoadFromState() {
  // If navigated from app.js with a proof in sessionStorage
  const raw = sessionStorage.getItem('ha-verify-proof');
  if (raw) {
    sessionStorage.removeItem('ha-verify-proof');
    try { verifyProofData(JSON.parse(raw)); } catch {}
  }
}

// ── File / drop zone ──────────────────────────────────────────────────────────

function initDropZone() {
  const zone = document.getElementById('drop-zone');
  if (!zone) return;

  zone.addEventListener('dragover', e => {
    e.preventDefault();
    zone.style.borderColor = 'var(--blue)';
  });
  zone.addEventListener('dragleave', () => {
    zone.style.borderColor = 'var(--border)';
  });
  zone.addEventListener('drop', async e => {
    e.preventDefault();
    zone.style.borderColor = 'var(--border)';
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  });
  zone.addEventListener('click', () => {
    document.getElementById('file-input')?.click();
  });
}

function initFileInput() {
  const inp = document.getElementById('file-input');
  if (inp) inp.addEventListener('change', () => handleFile(inp.files[0]));
}

async function handleFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    await verifyProofData(data);
  } catch (e) {
    toast('Invalid proof file: ' + e.message, 'error');
  }
}

// ── Root / session lookup ─────────────────────────────────────────────────────

function initRootLookup() {
  const btn = document.getElementById('verify-root-btn');
  if (btn) btn.addEventListener('click', verifyByRoot);
}

function verifyByRoot() {
  const root = (document.getElementById('chain-root-input')?.value ?? '').trim();
  if (!root) { toast('Enter a chain root or session ID', 'error'); return; }

  const index = JSON.parse(localStorage.getItem('ha-proof-index') ?? '[]');
  const entry = index.find(e => e.chainRoot === root || e.sessionId === root);
  if (!entry) {
    toast('Not found in local vault. Import the proof JSON file.', 'error');
    return;
  }

  const stored = localStorage.getItem(`ha-proof-${entry.sessionId}`);
  if (!stored) { toast('Proof data missing from vault', 'error'); return; }

  try { verifyProofData(JSON.parse(stored)); }
  catch (e) { toast('Load error: ' + e.message, 'error'); }
}

// ── Core verification pipeline ────────────────────────────────────────────────

async function verifyProofData(data) {
  const resultCard = document.getElementById('result-card');
  const resultEl   = document.getElementById('result-content');
  if (!resultCard || !resultEl) return;

  resultEl.innerHTML = `
    <div style="text-align:center;padding:32px 0;color:var(--text-muted)">
      <div style="font-size:32px;margin-bottom:8px">⏳</div>
      <div style="font-size:14px">Verifying proof…</div>
    </div>`;
  resultCard.style.display = 'block';

  try {
    // 1. Reconstruct chain
    const chain = data.chain instanceof Object && data.chain.moments
      ? data.chain
      : MomentChain.fromJSON(data.chainJSON ?? data.chain);

    // 2. Cryptographic verification
    const cryptoResult = await verifier.verifyChain(chain);

    // 3. Generate Stele source from proof
    const steleSource = stele.fromProof({ ...data, chain });

    // 4. Run full Stele pipeline
    const steleResult = stele.run(steleSource, { ...data, chain });

    // 5. Render everything
    renderFullResult(cryptoResult, steleResult, steleSource, data);

  } catch (e) {
    resultEl.innerHTML = `
      <div style="padding:20px;text-align:center">
        <div style="font-size:32px;margin-bottom:12px">❌</div>
        <div style="color:var(--red);font-size:14px;font-weight:600">Verification failed</div>
        <div style="color:var(--text-muted);font-size:12px;margin-top:8px;font-family:var(--mono)">${escapeHtml(e.message)}</div>
      </div>`;
  }
}

function renderFullResult(crypto, steleResult, steleSource, data) {
  const s      = crypto.summary ?? {};
  const valid  = crypto.summary?.passed && (steleResult?.valid !== false);
  const score  = s.trustScore ?? 0;
  const color  = score >= 80 ? '#10b981' : score >= 60 ? '#3b82f6' : score >= 40 ? '#f59e0b' : '#ef4444';
  const label  = s.trustLabel ?? (score >= 80 ? 'STRONG' : score >= 60 ? 'MODERATE' : 'WEAK');

  const resultEl = document.getElementById('result-content');

  // ── Main verdict ──
  resultEl.innerHTML = `
    <div style="text-align:center;padding:24px 0 20px">
      <div style="font-size:52px;margin-bottom:10px">${valid ? '✅' : '❌'}</div>
      <div style="font-size:24px;font-weight:700;color:${color}">${label}</div>
      <div style="color:var(--text-muted);font-size:13px;margin-top:6px">${score}/100 trust score</div>
    </div>

    <div class="trust-meter" style="margin-bottom:20px">
      <div class="trust-bar-wrap">
        <div class="trust-bar-fill" style="width:${score}%;background:${color};transition:width 0.8s ease"></div>
      </div>
    </div>

    <!-- Crypto checks -->
    <div class="card-title" style="margin-bottom:8px">Cryptographic Verification</div>
    ${renderCheckRow('🔐 Hash chain integrity',   crypto.cryptographic?.passed)}
    ${renderCheckRow('📍 Physical plausibility', crypto.physical?.passed)}
    ${renderCheckRow('⏱ Temporal consistency',   crypto.temporal?.passed)}

    <!-- Stats -->
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:16px">
      <div class="stat-cell">
        <div class="stat-label">Duration</div>
        <div class="stat-value">${s.duration_s ?? '—'}s</div>
      </div>
      <div class="stat-cell">
        <div class="stat-label">Moments</div>
        <div class="stat-value blue">${s.momentCount ?? (data.momentCount ?? '—')}</div>
      </div>
    </div>

    <!-- GPS info -->
    ${crypto.physical?.stats?.gpsGrade ? `
      <div class="sensor-row" style="margin-top:12px">
        <span class="sensor-icon">📍</span>
        <span style="flex:1;font-size:13px">GPS accuracy</span>
        <span class="sensor-grade ${crypto.physical.stats.gpsGrade?.slice(0,1)}">${crypto.physical.stats.gpsGrade} (±${(crypto.physical.stats.avgGpsAccuracy_m ?? 0).toFixed(0)}m avg)</span>
      </div>
    ` : ''}

    <!-- Time range -->
    ${crypto.temporal?.stats?.startISO ? `
      <div style="margin-top:12px;font-family:var(--mono);font-size:11px;color:var(--text-muted)">
        ${crypto.temporal.stats.startISO} → ${crypto.temporal.stats.endISO}
      </div>
    ` : ''}
  `;

  // ── Stele section ──
  renderSteleSection(steleResult, steleSource);

  // ── Details section ──
  renderDetailsSection(data);
}

function renderCheckRow(label, passed) {
  const ok    = passed === true;
  const icon  = ok ? '✅' : '❌';
  const color = ok ? 'var(--green)' : 'var(--red)';
  return `
    <div class="sensor-row">
      <span class="sensor-icon">${icon}</span>
      <span style="flex:1;font-size:13px">${label}</span>
      <span style="font-size:11px;color:${color}">${ok ? 'Passed' : 'Failed'}</span>
    </div>`;
}

function renderSteleSection(steleResult, steleSource) {
  const section = document.getElementById('stele-card');
  if (!section) return;

  section.style.display = 'block';
  const el = document.getElementById('stele-content');
  if (!el) return;

  const valid   = steleResult?.valid !== false;
  const level   = steleResult?.inferredLevel ?? 'L0';
  const color   = valid ? 'var(--green)' : 'var(--red)';
  const passed  = steleResult?.passed ?? [];
  const failed  = steleResult?.failed ?? [];
  const typeErr = steleResult?.typeErrors ?? [];

  el.innerHTML = `
    <!-- Level badge -->
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px">
      <div style="
        background:var(--surface2);border:1px solid var(--border);
        border-radius:var(--radius);padding:8px 16px;
        font-family:var(--mono);font-size:13px;font-weight:600;color:${color}
      ">${valid ? '✓' : '✗'} Level ${level}</div>
      <div style="color:var(--text-muted);font-size:12px">
        ${passed.length} claims passed, ${failed.length} failed${typeErr.length ? `, ${typeErr.length} type error${typeErr.length > 1 ? 's' : ''}` : ''}
      </div>
    </div>

    <!-- Claim results -->
    ${typeErr.length > 0 ? `
      <div style="margin-bottom:12px">
        <div class="card-title" style="margin-bottom:6px;color:var(--red)">Type Errors</div>
        ${typeErr.map(e => `
          <div style="font-family:var(--mono);font-size:11px;color:var(--red);background:rgba(239,68,68,0.08);border-radius:4px;padding:6px 10px;margin-bottom:4px">
            ✗ ${escapeHtml(e)}
          </div>`).join('')}
      </div>
    ` : ''}

    ${passed.length + failed.length > 0 ? `
      <div style="margin-bottom:12px">
        <div class="card-title" style="margin-bottom:6px">Claim Results</div>
        ${[...passed.map(r => ({ ...r, ok: true })), ...failed.map(r => ({ ...r, ok: false }))]
          .map(r => `
            <div style="display:flex;align-items:flex-start;gap:8px;margin-bottom:6px;
                        font-family:var(--mono);font-size:11px;padding:6px 10px;
                        background:${r.ok ? 'rgba(16,185,129,0.06)' : 'rgba(239,68,68,0.06)'};
                        border-radius:4px;border-left:2px solid ${r.ok ? 'var(--green)' : 'var(--red)'}">
              <span style="color:${r.ok ? 'var(--green)' : 'var(--red)'};flex-shrink:0">${r.ok ? '✓' : '✗'}</span>
              <span style="color:var(--text-dim)">${escapeHtml(r.message ?? r.claim ?? '')}</span>
            </div>`).join('')}
      </div>
    ` : ''}

    <!-- Stele source -->
    <div class="card-title" style="margin-bottom:6px">Generated Stele Program</div>
    <pre style="
      font-family:var(--mono);font-size:10.5px;line-height:1.6;
      background:var(--surface2);border:1px solid var(--border);
      border-radius:var(--radius);padding:14px;overflow-x:auto;
      color:var(--text);white-space:pre;margin-bottom:10px;
    ">${escapeHtml(steleSource)}</pre>

    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button id="verify-compile-btn" class="btn btn-ghost" style="font-size:12px;padding:8px 14px">
        ⬡ Compile → Solidity
      </button>
      <button onclick="navigator.clipboard?.writeText(${JSON.stringify(steleSource)}).then(()=>toast('Copied','success'))"
              class="btn btn-ghost" style="font-size:12px;padding:8px 14px">
        📋 Copy Stele
      </button>
    </div>

    <div id="verify-solidity-out" style="display:none;margin-top:12px">
      <div class="card-title" style="margin-bottom:6px">Solidity Verifier</div>
      <pre id="verify-solidity-pre" style="
        font-family:var(--mono);font-size:10px;line-height:1.5;
        background:var(--surface2);border:1px solid var(--border);
        border-radius:var(--radius);padding:14px;overflow-x:auto;
        color:var(--text-dim);white-space:pre;max-height:300px;overflow-y:auto;
      "></pre>
    </div>
  `;

  // Compile button
  document.getElementById('verify-compile-btn')?.addEventListener('click', async function () {
    this.disabled = true;
    this.textContent = 'Compiling…';
    try {
      const decls      = stele.parse(steleSource);
      const typeResult = stele.typecheck(decls);
      const solidity   = stele.compile(decls, typeResult);
      document.getElementById('verify-solidity-pre').textContent = solidity;
      document.getElementById('verify-solidity-out').style.display = 'block';
      toast('Compiled to Solidity', 'success');
    } catch (e) {
      toast('Compile failed: ' + e.message, 'error');
    }
    this.disabled    = false;
    this.textContent = '⬡ Compile → Solidity';
  });
}

function renderDetailsSection(data) {
  const card = document.getElementById('details-card');
  const el   = document.getElementById('details-content');
  if (!card || !el) return;

  card.style.display = 'block';
  el.innerHTML = `
    <div class="sensor-row">
      <span class="sensor-icon">🔑</span>
      <span class="sensor-name">Session ID</span>
      <span style="font-family:var(--mono);font-size:11px;color:var(--blue);word-break:break-all;flex:1;text-align:right">${data.sessionId ?? '—'}</span>
    </div>
    <div class="sensor-row">
      <span class="sensor-icon">⛓</span>
      <span class="sensor-name">Chain Root</span>
      <span style="font-family:var(--mono);font-size:11px;color:var(--gold);word-break:break-all;flex:1;text-align:right">${data.chainRoot ?? '—'}</span>
    </div>
    <div class="sensor-row">
      <span class="sensor-icon">📁</span>
      <span class="sensor-name">Recording Hash</span>
      <span style="font-family:var(--mono);font-size:11px;word-break:break-all;color:var(--text-dim);flex:1;text-align:right">${data.recordingHash ?? '—'}</span>
    </div>
    <div class="sensor-row">
      <span class="sensor-icon">🔒</span>
      <span class="sensor-name">Device Key</span>
      <span style="font-family:var(--mono);font-size:11px;color:var(--text-dim);flex:1;text-align:right">${(data.deviceKey ?? '').slice(0, 24)}${data.deviceKey?.length > 24 ? '…' : ''}</span>
    </div>
    <div class="sensor-row">
      <span class="sensor-icon">🕐</span>
      <span class="sensor-name">Recorded</span>
      <span style="font-family:var(--mono);font-size:11px;color:var(--text-dim);flex:1;text-align:right">${data.startedAt ? new Date(data.startedAt).toLocaleString() : '—'}</span>
    </div>
  `;
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function escapeHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

export function toast(msg, type = 'info') {
  const stack = document.querySelector('.toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${type === 'success' ? '✓' : type === 'error' ? '✗' : 'ℹ'}</span> ${msg}`;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

// Expose for inline onclick handlers
window.toast = toast;
