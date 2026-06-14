/**
 * HolyAxiom App — Main UI Controller
 *
 * Wires the HolyAxiom core to the DOM.
 * Everything runs in the browser — no server required for recording.
 */

import HolyAxiom, {
  HolyAxiomSession,
  verifier,
  getHardware,
} from '../../holyaxiom-core/index.js';

import stele from '../../stele/index.js';
import blockchain, { Category } from './blockchain.js';
import { ChipStatusWidget } from './chip-status.js';

// ── State ─────────────────────────────────────────────────────────────────────

let session     = null;   // active HolyAxiomSession
let lastProof   = null;   // last completed ProofPackage
let hardware    = null;   // hardware capabilities
let chipWidget  = null;   // ChipStatusWidget instance

// ── Boot ──────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  await initHardware();
  initTabs();
  bindControls();
  initBlockchain();
  initChipWidget();
  refreshVault();
  startSensorLoop();
});

async function initHardware() {
  try {
    hardware = await getHardware();
    const caps = await hardware.getCapabilities();
    renderHardwareBadge(caps);
  } catch(e) {
    toast('Hardware init failed: ' + e.message, 'error');
  }
}

function initChipWidget() {
  const el = document.getElementById('chip-status-panel');
  if (!el) return;
  chipWidget = new ChipStatusWidget(el);
  // Chip instance will be attached in startRecording() once a session boots
}

// ── Recording ─────────────────────────────────────────────────────────────────

async function startRecording() {
  if (session) return;

  const btn = $('record-btn');
  btn.disabled = true;

  try {
    session = new HolyAxiomSession({
      onMoment: (moment) => onNewMoment(moment),
      onError:  (msg)    => toast(msg, 'error'),
    });

    const { stream } = await session.start();

    // Attach stream to viewfinder
    const vf = $('viewfinder');
    vf.srcObject = stream;
    vf.play();

    // Update UI state
    $('viewfinder-wrap').classList.add('recording');
    $('hud-status-text').textContent = 'RECORDING';
    $('rec-dot').style.display = 'block';
    btn.textContent = '⏹ Stop';
    btn.classList.add('is-recording');
    btn.disabled = false;
    btn.onclick = stopRecording;

    $('stop-btn').disabled = false;
    $('stop-btn').onclick  = stopRecording;

    // Attach chip widget if session has a chip
    if (chipWidget && session._chip) chipWidget.attach(session._chip);

    toast('Recording started', 'success');
  } catch(e) {
    session = null;
    btn.disabled = false;
    toast('Could not start recording: ' + e.message, 'error');
  }
}

async function stopRecording() {
  if (!session) return;

  const btn = $('record-btn');
  btn.disabled = true;
  toast('Finalizing proof chain…', 'info');

  try {
    if (chipWidget) chipWidget.detach();

    const proof = await session.stop();
    lastProof   = proof;
    session     = null;

    // Reset viewfinder
    const vf = $('viewfinder');
    vf.srcObject = null;
    $('viewfinder-wrap').classList.remove('recording');
    $('viewfinder-wrap').classList.add('verified');
    $('hud-status-text').textContent = 'PROOF SEALED';
    $('rec-dot').style.display = 'none';

    // Reset button
    btn.textContent = '⏺ Record';
    btn.classList.remove('is-recording');
    btn.disabled = false;
    btn.onclick = startRecording;
    $('stop-btn').disabled = true;

    // Save locally
    proof.saveLocal();
    await renderProofPanel(proof);
    refreshVault();

    toast(`✓ ${proof.momentCount} moments chained — proof sealed`, 'success');
  } catch(e) {
    toast('Stop failed: ' + e.message, 'error');
    btn.disabled = false;
  }
}

// ── Live moment rendering ─────────────────────────────────────────────────────

function onNewMoment(moment) {
  // Update chain HUD
  $('chain-hash').textContent = moment.hash.slice(0, 32) + '…';
  $('chain-count').textContent = `#${moment.seq}`;

  // Update stats
  setStatValue('stat-moments', moment.seq + 1);
  setStatValue('stat-trust',   moment.trustScore, moment.trustScore >= 70 ? 'green' : moment.trustScore >= 40 ? 'gold' : 'red');
  setStatValue('stat-duration', ((Date.now() - session.startedAt) / 1000).toFixed(0) + 's');

  // Update GPS stat
  if (moment.location) {
    const acc = moment.location.accuracy_m;
    const grade = acc < 5 ? 'A+' : acc < 15 ? 'A' : acc < 50 ? 'B' : acc < 100 ? 'C' : 'D';
    setStatValue('stat-gps', grade, acc < 50 ? 'green' : acc < 100 ? 'gold' : 'red');
  }

  // Add to chain log
  addChainEntry(moment);

  // Trust meter
  updateTrustMeter(moment.trustScore, moment.trustLabel);
}

function addChainEntry(moment) {
  const log = $('chain-log');
  const entry = document.createElement('div');
  entry.className = 'chain-entry latest';
  setTimeout(() => entry.classList.remove('latest'), 1000);

  const trustColor = moment.trustScore >= 70 ? '#10b981' : moment.trustScore >= 40 ? '#f59e0b' : '#ef4444';

  entry.innerHTML = `
    <span class="ce-seq">${moment.seq}</span>
    <span class="ce-hash">${moment.hash.slice(0, 16)}…</span>
    <span class="ce-time">${new Date(moment.timestamp).toISOString().slice(11,19)}</span>
    <span class="ce-trust" style="background:${trustColor}20;color:${trustColor}">${moment.trustLabel}</span>
  `;

  // Prepend (newest at top)
  log.prepend(entry);

  // Keep log short in DOM
  while (log.children.length > 50) log.removeChild(log.lastChild);
}

// ── Verification ──────────────────────────────────────────────────────────────

async function verifyLastProof() {
  if (!lastProof) return toast('No proof to verify', 'error');
  const btn = $('verify-btn');
  btn.disabled = true;
  btn.textContent = 'Verifying…';

  const result = await verifier.verifyChain(lastProof.chain);
  renderVerifyResult(result);

  btn.disabled = false;
  btn.textContent = '🔍 Verify Proof';
}

function renderVerifyResult(result) {
  const panel = $('verify-result');
  const s     = result.summary;

  const checks = [
    { key: 'cryptographic', label: '🔐 Hash chain + signatures', result: result.cryptographic },
    { key: 'physical',      label: '📍 Physical plausibility',   result: result.physical },
    { key: 'temporal',      label: '⏱ Temporal consistency',     result: result.temporal },
  ];

  panel.innerHTML = `
    <div class="trust-meter" style="margin-bottom:16px">
      <div class="trust-bar-wrap">
        <div class="trust-bar-fill" style="width:${s.trustScore}%;background:${trustColor(s.trustScore)}"></div>
      </div>
      <span class="trust-label-badge trust-${s.trustLabel}">${s.trustLabel}</span>
      <span style="font-family:var(--mono);font-size:12px;color:var(--text-muted)">${s.trustScore}/100</span>
    </div>

    ${checks.map(c => `
      <div class="sensor-row">
        <span class="sensor-icon">${c.result?.passed ? '✅' : '❌'}</span>
        <span class="sensor-name">${c.label}</span>
        <span class="sensor-val" style="color:var(--text-muted);font-size:11px">
          ${c.result?.errors?.length ? c.result.errors[0] : 'Passed'}
        </span>
      </div>
    `).join('')}

    <div style="margin-top:16px;padding-top:16px;border-top:1px solid var(--border)">
      <div class="stat-label">Chain Duration</div>
      <div style="font-family:var(--mono);color:var(--text)">${s.duration_s}s / ${s.momentCount} moments</div>
    </div>
  `;

  panel.style.display = 'block';
}

function trustColor(score) {
  if (score >= 80) return '#10b981';
  if (score >= 60) return '#3b82f6';
  if (score >= 40) return '#f59e0b';
  return '#ef4444';
}

// ── Blockchain ────────────────────────────────────────────────────────────────

function initBlockchain() {
  blockchain.addEventListener('connected', (e) => {
    renderWalletBadge(e.detail);
    toast(`Wallet connected: ${e.detail.address.slice(0,6)}…${e.detail.address.slice(-4)}`, 'success');
  });
  blockchain.addEventListener('disconnected', () => {
    renderWalletBadge(null);
  });
  blockchain.addEventListener('accountChanged', (e) => {
    renderWalletBadge(e.detail);
  });
  blockchain.addEventListener('chainChanged', (e) => {
    const warn = !blockchain.isOnBase();
    toast(warn ? `Switched to ${e.detail.network?.name ?? 'unknown network'} — switch to Base` : `Connected to ${e.detail.network?.name}`, warn ? 'error' : 'info');
    renderWalletBadge({ address: blockchain.address, chainId: e.detail.chainId, network: e.detail.network });
  });
  blockchain.addEventListener('proofSubmitted', (e) => {
    const { txHash, explorerUrl, fee } = e.detail;
    toast(`Proof anchored on-chain! Fee: ${fee} ETH`, 'success');
    renderChainResult(e.detail);
  });
}

async function connectWallet() {
  const btn = $('wallet-btn');
  if (!btn) return;
  btn.disabled = true;
  btn.textContent = 'Connecting…';
  try {
    await blockchain.connect();
    if (!blockchain.isOnBase()) {
      const switchBtn = confirm('Switch wallet to Base Sepolia testnet?');
      if (switchBtn) await blockchain.switchToBase(true);
    }
  } catch (e) {
    toast('Wallet: ' + e.message, 'error');
  }
  btn.disabled = false;
  renderWalletBadge(blockchain.connected ? { address: blockchain.address, chainId: blockchain.chainId } : null);
}

function renderWalletBadge(info) {
  const btn = $('wallet-btn');
  if (!btn) return;
  if (!info || !info.address) {
    btn.textContent = '🔗 Connect Wallet';
    btn.classList.remove('wallet-connected');
    return;
  }
  const net  = blockchain._networkInfo();
  const addr = info.address;
  btn.textContent = `${addr.slice(0,6)}…${addr.slice(-4)} · ${net.name}`;
  btn.classList.add('wallet-connected');
  btn.disabled = false;
}

async function submitToChain() {
  if (!lastProof) return toast('No proof to submit', 'error');
  const btn = $('submit-btn');
  btn.disabled = true;

  // Show payload immediately
  const payload = lastProof.blockchainPayload();
  $('submit-payload').textContent = JSON.stringify(payload, null, 2);
  $('submit-panel').style.display = 'block';

  if (!blockchain.connected) {
    btn.textContent = '🔗 Connect Wallet to Submit';
    btn.disabled = false;
    btn.onclick = async () => {
      await connectWallet();
      if (blockchain.connected) {
        btn.textContent = '⛓ Submit to Chain';
        btn.onclick = submitToChain;
      }
    };
    toast('Connect your wallet to anchor this proof on Base', 'info');
    return;
  }

  if (!blockchain.isOnBase()) {
    toast('Switch wallet to Base to submit on-chain', 'error');
    btn.disabled = false;
    btn.textContent = '⛓ Submit to Chain';
    return;
  }

  btn.textContent = '⏳ Signing…';

  try {
    const result = await blockchain.submitProof(lastProof, {
      category: Category.PERSONAL,
      withGeo:  true,
      onStatus: (msg) => { btn.textContent = `⏳ ${msg}`; },
    });
    renderChainResult(result);
    toast(`✓ Proof anchored — tx: ${result.txHash.slice(0,10)}…`, 'success');
  } catch (e) {
    if (e.code === 4001 || e.message?.includes('user rejected')) {
      toast('Transaction rejected by user', 'error');
    } else if (e.message?.includes('not deployed')) {
      toast('Contract not deployed yet — run: npm run deploy', 'error');
      $('submit-payload').textContent += '\n\n// Contract not deployed yet.\n// Run: npm run deploy';
    } else {
      toast('Submit failed: ' + e.message, 'error');
    }
  }

  btn.disabled = false;
  btn.textContent = '⛓ Submit to Chain';
}

function renderChainResult(result) {
  const panel = $('submit-panel');
  const net   = blockchain._networkInfo();

  // Show tx details
  const txEl = document.createElement('div');
  txEl.style.cssText = 'margin-top:12px;padding-top:12px;border-top:1px solid var(--border)';
  txEl.innerHTML = `
    <div class="card-title" style="margin-bottom:8px;color:var(--green)">✓ Anchored on ${net.name ?? 'Base'}</div>
    <div class="sensor-row">
      <span class="sensor-icon">⛓</span>
      <span class="sensor-name">Block</span>
      <span class="sensor-val" style="font-family:var(--mono);font-size:11px">${result.blockNumber ?? '—'}</span>
    </div>
    <div class="sensor-row">
      <span class="sensor-icon">💸</span>
      <span class="sensor-name">Fee Paid</span>
      <span class="sensor-val" style="font-family:var(--mono);font-size:11px">${result.fee ?? '0.001'} ETH</span>
    </div>
    ${result.explorerUrl ? `
    <div class="sensor-row">
      <span class="sensor-icon">🔗</span>
      <a href="${result.explorerUrl}" target="_blank" rel="noopener"
         style="flex:1;color:var(--blue);font-size:12px;word-break:break-all">${result.txHash}</a>
    </div>` : ''}
    <div style="display:flex;gap:8px;margin-top:12px">
      <button class="btn btn-gold" onclick="releaseProof()" style="font-size:12px;padding:8px 14px">🔓 Release</button>
      <button class="btn btn-ghost" onclick="mintNFT()" style="font-size:12px;padding:8px 14px">🖼 Mint NFT</button>
    </div>
  `;
  panel.appendChild(txEl);

  // Save tx hash to proof
  if (lastProof) {
    const stored = localStorage.getItem(`ha-proof-${lastProof.sessionId}`);
    if (stored) {
      const data = JSON.parse(stored);
      data.txHash  = result.txHash;
      data.onChain = true;
      localStorage.setItem(`ha-proof-${lastProof.sessionId}`, JSON.stringify(data));
    }
  }
}

window.releaseProof = async () => {
  if (!lastProof?.chainRoot) return toast('No proof to release', 'error');
  try {
    await blockchain.releaseProof(lastProof.chainRoot);
    toast('Proof released — now publicly visible on-chain', 'success');
  } catch (e) {
    toast('Release failed: ' + e.message, 'error');
  }
};

window.mintNFT = async () => {
  if (!lastProof?.chainRoot) return toast('No proof to mint', 'error');
  try {
    const result = await blockchain.mintNFT(lastProof.chainRoot);
    toast('NFT minted!', 'success');
    window.open(result.explorerUrl, '_blank');
  } catch (e) {
    toast('Mint failed: ' + e.message, 'error');
  }
};

async function exportProof() {
  if (!lastProof) return toast('No proof to export', 'error');
  const json = lastProof.exportJSON();
  const blob = new Blob([json], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = `holyaxiom-proof-${lastProof.sessionId.slice(0,8)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  toast('Proof exported', 'success');
}

// ── Proof panel render ────────────────────────────────────────────────────────

async function renderProofPanel(proof) {
  setTab('proof');
  $('proof-session-id').textContent   = proof.sessionId;
  $('proof-chain-root').textContent   = proof.chainRoot ?? '—';
  $('proof-moments').textContent      = proof.momentCount;
  $('proof-duration').textContent     = proof.durationSec + 's';
  $('proof-device-key').textContent   = (proof.deviceKey ?? '').slice(0, 40) + '…';
  $('proof-panel').style.display      = 'block';
  $('no-proof-msg').style.display     = 'none';

  // Generate Stele source from the proof
  try {
    const steleSource = stele.fromProof(proof);
    renderSteleOutput(steleSource, proof);
  } catch (e) {
    console.warn('Stele generation failed:', e.message);
  }
}

function renderSteleOutput(source, proof) {
  // Find or create Stele section
  let section = $('stele-output-section');
  if (!section) {
    const panel = $('proof-panel');
    section = document.createElement('div');
    section.id = 'stele-output-section';
    section.style.cssText = 'margin-top:20px;border-top:1px solid var(--border);padding-top:16px';
    panel.insertBefore(section, panel.querySelector('#verify-result')?.parentElement ?? panel.lastElementChild);
  }

  // Run typecheck on the source
  let typeResult = null;
  let typeStatus = '';
  try {
    const decls  = stele.parse(source);
    typeResult   = stele.typecheck(decls);
    typeStatus = typeResult.valid
      ? `<span style="color:var(--green)">✓ Valid — ${typeResult.inferredLevel}</span>`
      : `<span style="color:var(--red)">✗ ${typeResult.errors[0]?.message ?? 'Type error'}</span>`;
  } catch { typeStatus = '<span style="color:var(--red)">Parse error</span>'; }

  section.innerHTML = `
    <div class="card-title" style="margin-bottom:10px">
      Stele Proof Language
      <span style="float:right;font-size:11px;font-weight:400">${typeStatus}</span>
    </div>
    <pre id="stele-source-pre" style="
      font-family:var(--mono);font-size:11px;line-height:1.6;
      background:var(--surface2);border:1px solid var(--border);
      border-radius:var(--radius);padding:14px;overflow-x:auto;
      color:var(--text);white-space:pre;margin-bottom:12px;
    ">${escapeHtml(source)}</pre>
    <div style="display:flex;gap:10px;flex-wrap:wrap">
      <button id="compile-btn" class="btn btn-ghost" style="font-size:12px;padding:8px 14px">
        ⬡ Compile → Solidity
      </button>
      <button id="copy-stele-btn" class="btn btn-ghost" style="font-size:12px;padding:8px 14px">
        📋 Copy Stele
      </button>
    </div>
    <div id="solidity-output" style="display:none;margin-top:12px">
      <div class="card-title" style="margin-bottom:8px">Solidity Verifier</div>
      <pre id="solidity-pre" style="
        font-family:var(--mono);font-size:10px;line-height:1.5;
        background:var(--surface2);border:1px solid var(--border);
        border-radius:var(--radius);padding:14px;overflow-x:auto;
        color:var(--text-dim);white-space:pre;max-height:320px;overflow-y:auto;
      "></pre>
    </div>
  `;

  // Wire compile button
  $('compile-btn').onclick = async () => {
    const btn = $('compile-btn');
    btn.disabled = true;
    btn.textContent = 'Compiling…';
    try {
      const { proofToSolidity } = await import('../../stele/src/proof-to-stele.js');
      const solidity = await proofToSolidity(proof);
      $('solidity-pre').textContent = solidity;
      $('solidity-output').style.display = 'block';
      toast('Compiled to Solidity', 'success');
    } catch (e) {
      toast('Compile failed: ' + e.message, 'error');
    }
    btn.disabled = false;
    btn.textContent = '⬡ Compile → Solidity';
  };

  // Wire copy button
  $('copy-stele-btn').onclick = () => {
    navigator.clipboard?.writeText(source).then(() => toast('Copied to clipboard', 'success'));
  };
}

function escapeHtml(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

// ── Vault ─────────────────────────────────────────────────────────────────────

function refreshVault() {
  const index = JSON.parse(localStorage.getItem('ha-proof-index') ?? '[]');
  const list  = $('vault-list');
  if (!list) return;

  if (index.length === 0) {
    list.innerHTML = '<div style="color:var(--text-muted);font-size:13px;padding:20px 0">No proofs yet. Record something.</div>';
    return;
  }

  list.innerHTML = index.slice(0, 20).map(entry => `
    <div class="chain-entry" style="cursor:pointer" onclick="loadProof('${entry.sessionId}')">
      <span class="ce-seq">📋</span>
      <span class="ce-hash">${entry.chainRoot?.slice(0,16) ?? '—'}…</span>
      <span class="ce-time">${new Date(entry.createdAt).toLocaleString()}</span>
      <span class="ce-trust" style="background:var(--blue-glow);color:var(--blue)">LOCAL</span>
    </div>
  `).join('');
}

window.loadProof = (sessionId) => {
  const stored = localStorage.getItem(`ha-proof-${sessionId}`);
  if (!stored) return toast('Proof not found', 'error');
  const data = JSON.parse(stored);
  toast(`Loaded proof ${sessionId.slice(0,8)}…`, 'info');
  $('proof-chain-root').textContent = data.chainRoot;
};

// ── Sensor live loop ──────────────────────────────────────────────────────────

async function startSensorLoop() {
  if (!hardware) return;
  setInterval(async () => {
    if (!session) return; // only update while recording
    try {
      const [time, loc, motion] = await Promise.all([
        hardware.getTimestamp(),
        hardware.getLocation(),
        hardware.getAcceleration(),
      ]);
      renderSensors(time, loc, motion);
    } catch {}
  }, 2000);
}

function renderSensors(time, loc, motion) {
  const sensorsEl = $('sensors');
  if (!sensorsEl) return;

  const acc   = loc?.accuracy_m ?? 9999;
  const grade = acc < 5 ? 'A' : acc < 15 ? 'A' : acc < 50 ? 'B' : acc < 100 ? 'C' : 'D';

  sensorsEl.innerHTML = `
    <div class="sensor-row">
      <span class="sensor-icon">⏱</span>
      <span class="sensor-name">Clock</span>
      <span class="sensor-val">${new Date(time.unix_ms).toISOString()} ±${time.uncertainty_ms}ms</span>
      <span class="sensor-grade ${time.atomic ? 'A' : 'B'}">${time.source}</span>
    </div>
    <div class="sensor-row">
      <span class="sensor-icon">📍</span>
      <span class="sensor-name">GPS</span>
      <span class="sensor-val">${loc.lat.toFixed(6)}, ${loc.lon.toFixed(6)} ±${acc.toFixed(0)}m</span>
      <span class="sensor-grade ${grade}">${grade}</span>
    </div>
    <div class="sensor-row">
      <span class="sensor-icon">📐</span>
      <span class="sensor-name">Motion</span>
      <span class="sensor-val">x:${motion.x.toFixed(2)} y:${motion.y.toFixed(2)} z:${motion.z.toFixed(2)} m/s²</span>
      <span class="sensor-grade A">${motion.source}</span>
    </div>
  `;
}

// ── Hardware badge ────────────────────────────────────────────────────────────

function renderHardwareBadge(caps) {
  const el = $('hw-badge');
  if (!el) return;
  const labels = { 0: '🔷 Software (L0)', 1: '🔐 ATECC608B (L1)', 2: '⚛️ CSAC (L2)', 3: '🛡 Sovereign (L3)' };
  el.className = `hw-badge level-${caps.level}`;
  el.textContent = labels[caps.level] ?? `L${caps.level}`;
  el.title = caps.capabilities?.join(', ') ?? '';
}

function updateTrustMeter(score, label) {
  const fill = $('trust-fill');
  const badge = $('trust-badge');
  if (!fill || !badge) return;
  fill.style.width = score + '%';
  fill.style.background = trustColor(score);
  badge.className = `trust-label-badge trust-${label}`;
  badge.textContent = label;
}

// ── Tabs ──────────────────────────────────────────────────────────────────────

function initTabs() {
  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => setTab(tab.dataset.tab));
  });
}

function setTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === `tab-${name}`));
}

// ── Controls ──────────────────────────────────────────────────────────────────

function bindControls() {
  $('record-btn').onclick  = startRecording;
  $('stop-btn').onclick    = stopRecording;
  $('verify-btn').onclick  = verifyLastProof;
  $('submit-btn').onclick  = submitToChain;
  $('export-btn').onclick  = exportProof;
  $('wallet-btn')?.addEventListener('click', connectWallet);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function $(id)  { return document.getElementById(id); }

function setStatValue(id, value, color) {
  const el = $(id);
  if (!el) return;
  el.textContent = value;
  if (color) el.className = `stat-value ${color}`;
}

function toast(msg, type = 'info') {
  const stack = document.querySelector('.toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${type === 'success' ? '✓' : type === 'error' ? '✗' : 'ℹ'}</span> ${msg}`;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}
