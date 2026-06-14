/**
 * Stele Language Playground — JavaScript
 *
 * Wires up the editor, tabs, Run button, and example loader.
 * Imports the Stele pipeline from ../../stele/index.js
 */

import { stele, format, validate } from '../../stele/index.js';

// ── Example programs ──────────────────────────────────────────────────────────

const EXAMPLES = {

  minimal: `// Minimal L0 proof — software only, no hardware required
proof Session("minimal-demo") {
  at Time(1716422400000 ± 5000ms) from Clock("system-clock")
}`,

  'l1-chip': `// L1 proof — chip attested with hardware key
proof Session("chip-demo") {
  requires L1

  at Time(1716422400000 ± 200ms) from Clock("system-clock")

  at Place(37.774900°N, 122.419400°W ± 25m) from GPS("gps-api")

  captures Video(hash: "a3f8d2c1e9b076542f8d1c3e2a9b4567d8f0e1c2a3b4d5e6f7089abc1def2345")
    signed Device("ha-chip-abc1")

  attested Score(82) by Chip("ha-chip-v1") level L1
}`,

  'l2-atomic': `// L2 proof — CSAC atomic clock (sub-millisecond)
proof Session("atomic-demo") {
  requires L2

  // CSAC = Chip Scale Atomic Clock — ±10ms precision
  at Time(1716422400000 ± 10ms) from CSAC("csac-01")

  at Place(37.774900°N, 122.419400°W ± 5m) from GPS("rtk-gps")

  captures Video(hash: "b4e9f1d2c8a0754321fe8d2b4c6a9087e1d3f5a7b9c0d2e4f6089abc1def2345")
    signed Device("ha-chip-l2-dev1")

  attested Score(95) by Chip("optiga-tpm-01") level L2
}`,

  full: `// Full proof — all claim types, L1 hardware
// HolyAxiom v1 — demonstrating every statement type

proof Session("full-proof-demo") {
  // Declare minimum hardware requirement
  requires L1

  // Temporal claim: when this moment occurred
  at Time(1716422400000 ± 200ms) from Clock("system-clock")

  // Spatial claim: where this moment occurred
  at Place(37.774900°N, 122.419400°W ± 50m) from GPS("gps-api")

  // Media claim: what was recorded and by which device
  captures Video(hash: "a3f8d2c1e9b076542f8d1c3e2a9b4567d8f0e1c2a3b4d5e6f7089abc1def2345")
    signed Device("ha-chip-abc1")

  // AI attestation: trust score from anomaly detection layer
  attested Score(87) by Chip("ha-chip-v1") level L1
}`,
};

// ── Demo ProofPackage (for Interpret tab) ─────────────────────────────────────

const DEMO_PACKAGE = {
  sessionId:     'full-proof-demo',
  momentCount:   60,
  recordingHash: 'a3f8d2c1e9b076542f8d1c3e2a9b4567d8f0e1c2a3b4d5e6f7089abc1def2345',
  deviceKey:     'ha-chip-abc1-0123456789abcdef',
  chain: {
    moments: Array.from({ length: 60 }, (_, i) => ({
      id:          `moment-${i}`,
      timestamp:   1716422400000 + i * 1000,
      timeSource:  'system-clock',
      trustScore:  80 + Math.floor(Math.random() * 15),
      location: {
        lat:        37.7749 + (Math.random() - 0.5) * 0.0001,
        lon:       -122.4194 + (Math.random() - 0.5) * 0.0001,
        accuracy_m: 20 + Math.random() * 15,
        source:    'gps-api',
      },
      signature: {
        keyId:         'ha-chip-abc1',
        publicKeyHex:  'ha-chip-abc10123456789abcdef',
      },
    })),
  },
};

// ── DOM refs ──────────────────────────────────────────────────────────────────

const editor     = document.getElementById('stele-editor');
const btnRun     = document.getElementById('btn-run');
const btnFormat  = document.getElementById('btn-format');
const btnExample = document.getElementById('btn-example');
const btnCopy    = document.getElementById('btn-copy-output');
const tabs       = document.querySelectorAll('.tab');
const panels     = document.querySelectorAll('.output-panel');

// ── Tab switching ─────────────────────────────────────────────────────────────

tabs.forEach(tab => {
  tab.addEventListener('click', () => {
    tabs.forEach(t  => t.classList.remove('active'));
    panels.forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(`tab-${tab.dataset.tab}`)?.classList.add('active');
  });
});

// ── Run ───────────────────────────────────────────────────────────────────────

function run() {
  const source = editor.value.trim();
  if (!source) return;

  btnRun.textContent = '⏳ Running…';
  btnRun.disabled = true;

  setTimeout(() => {
    try {
      const result = stele.run(source, DEMO_PACKAGE);
      renderTypecheck(result);
      renderInterpret(result);
      renderSolidity(source, result);
      renderAST(source);
      renderValidation(source);
    } catch (err) {
      renderError(err);
    }
    btnRun.textContent = '▶ Run';
    btnRun.disabled = false;
  }, 30); // small delay so UI updates
}

btnRun.addEventListener('click', run);

// Ctrl/Cmd + Enter to run
editor.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); }
});

// ── Render helpers ────────────────────────────────────────────────────────────

function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

function renderTypecheck(result) {
  const panel = document.getElementById('tab-typecheck');
  panel.innerHTML = '';

  const level = result.inferredLevel ?? 'L0';
  const levelColors = { L0: '#6b7689', L1: '#3fb950', L2: '#4f8ef7', L3: '#b97cf9' };

  // Level badge
  const header = el('div', 'result-block');
  header.innerHTML = `
    <div class="result-label">Inferred Level</div>
    <div style="font-size:28px; font-weight:800; color:${levelColors[level] ?? '#fff'}; font-family:var(--mono);">${level}</div>
  `;
  panel.appendChild(header);

  // Type errors
  if (result.typeErrors?.length) {
    const errBlock = el('div', 'result-block');
    errBlock.innerHTML = `<div class="result-label">Type Errors</div>`;
    result.typeErrors.forEach(e => {
      errBlock.innerHTML += `<div class="result-err">✗ ${escHtml(e)}</div>`;
    });
    panel.appendChild(errBlock);
  } else {
    const ok = el('div', 'result-block');
    ok.innerHTML = `<div class="result-label">Status</div><div class="result-ok">✓ Typechecked — no errors</div>`;
    panel.appendChild(ok);
  }

  // Warnings
  if (result.typeWarnings?.length) {
    const warnBlock = el('div', 'result-block');
    warnBlock.innerHTML = `<div class="result-label">Warnings</div>`;
    result.typeWarnings.forEach(w => {
      warnBlock.innerHTML += `<div class="result-warn">⚠ ${escHtml(w)}</div>`;
    });
    panel.appendChild(warnBlock);
  }
}

function renderInterpret(result) {
  const panel = document.getElementById('tab-interpret');
  panel.innerHTML = '';

  // Overall score
  const score    = result.score ?? 0;
  const fillCls  = score >= 70 ? 'score-fill--high' : score >= 40 ? 'score-fill--mid' : 'score-fill--low';
  const scoreDiv = el('div', 'result-block');
  scoreDiv.innerHTML = `
    <div class="result-label">Proof Score</div>
    <div style="font-size:28px;font-weight:800;color:#fff;font-family:var(--mono);">${score}<span style="font-size:16px;color:var(--text-muted)">/100</span></div>
    <div class="score-bar"><div class="score-fill ${fillCls}" style="width:${score}%"></div></div>
    <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">Using demo ProofPackage (60 moments)</div>
  `;
  panel.appendChild(scoreDiv);

  // Claims list
  const claimsDiv = el('div', 'result-block');
  claimsDiv.innerHTML = `<div class="result-label">Claims</div>`;
  const list = el('div', 'claim-list');
  const allResults = [...(result.passed ?? []), ...(result.failed ?? [])];
  allResults.forEach(r => {
    const item = el('div', `claim-item claim-item--${r.passed ? 'pass' : 'fail'}`);
    item.innerHTML = `
      <div class="claim-icon">${r.passed ? '✅' : '❌'}</div>
      <div>
        <div class="claim-msg">${escHtml(r.message ?? '')}</div>
        <div class="claim-name">${escHtml(r.claim ?? '')}</div>
      </div>
    `;
    list.appendChild(item);
  });
  claimsDiv.appendChild(list);
  panel.appendChild(claimsDiv);
}

function renderSolidity(source, result) {
  const panel = document.getElementById('tab-solidity');
  panel.innerHTML = '';

  if (result.typeErrors?.length) {
    panel.innerHTML = '<div class="result-err">Fix type errors before compiling to Solidity.</div>';
    return;
  }

  try {
    const { compile, parse, typecheck } = stele;
    const decls      = parse(source);
    const typeResult = typecheck(decls);
    const solidity   = compile(decls, typeResult);

    const block = el('div', 'result-block');
    block.innerHTML = `
      <div class="result-label">Generated Solidity</div>
      <pre class="result-code">${escHtml(solidity)}</pre>
    `;
    panel.appendChild(block);
  } catch (err) {
    panel.innerHTML = `<div class="result-err">Compile error: ${escHtml(err.message)}</div>`;
  }
}

function renderAST(source) {
  const panel = document.getElementById('tab-ast');
  panel.innerHTML = '';
  try {
    const decls = stele.parse(source);
    const block  = el('div', 'result-block');
    block.innerHTML = `
      <div class="result-label">AST (JSON)</div>
      <pre class="result-code">${escHtml(JSON.stringify(decls, null, 2))}</pre>
    `;
    panel.appendChild(block);
  } catch (err) {
    panel.innerHTML = `<div class="result-err">Parse error: ${escHtml(err.message)}</div>`;
  }
}

function renderValidation(source) {
  const panel = document.getElementById('tab-validate');
  if (!panel) return;
  panel.innerHTML = '';

  let validResult = null;
  try {
    const decls      = stele.parse(source);
    const typeResult = stele.typecheck(decls);
    validResult = validate(decls, typeResult);
  } catch (err) {
    panel.innerHTML = `<div class="result-err">Parse error: ${escHtml(err.message)}</div>`;
    return;
  }

  if (validResult.issues.length === 0) {
    const ok = el('div', 'result-block');
    ok.innerHTML = `<div class="result-label">Validation</div><div class="result-ok">✓ No cross-statement issues found</div>`;
    panel.appendChild(ok);
    return;
  }

  const errBlock  = el('div', 'result-block');
  errBlock.innerHTML = `<div class="result-label">Issues (${validResult.issues.length})</div>`;

  for (const issue of validResult.issues) {
    const cls = issue.isError() ? 'result-err' : 'result-warn';
    const pfx = issue.isError() ? '✗' : '⚠';
    errBlock.innerHTML += `
      <div class="${cls}" style="margin-bottom:4px">
        <code style="font-size:9px;opacity:0.6">${escHtml(issue.code)}</code> ${pfx} ${escHtml(issue.message)}
      </div>`;
  }
  panel.appendChild(errBlock);
}

function renderError(err) {
  ['tab-typecheck','tab-interpret','tab-solidity','tab-ast','tab-validate'].forEach(id => {
    const p = document.getElementById(id);
    if (p) p.innerHTML = `<div class="result-err">Error: ${escHtml(err.message)}</div>`;
  });
}

// ── Format (AST-based canonical formatter) ───────────────────────────────────

btnFormat?.addEventListener('click', () => {
  const source = editor.value.trim();
  if (!source) return;
  try {
    const decls    = stele.parse(source);
    const canonical = format(decls);
    if (canonical !== editor.value) {
      editor.value = canonical;
    }
  } catch (err) {
    // Fall back to indentation-only if parse fails
    const lines = source.split('\n');
    let depth   = 0;
    editor.value = lines.map(line => {
      const t = line.trim();
      if (!t) return '';
      if (t.startsWith('}')) depth = Math.max(0, depth - 1);
      const out = '  '.repeat(depth) + t;
      if (t.endsWith('{')) depth++;
      return out;
    }).join('\n');
  }
});

// ── Examples ──────────────────────────────────────────────────────────────────

btnExample?.addEventListener('click', () => {
  editor.value = EXAMPLES.full;
});

document.querySelectorAll('.example-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.example;
    if (EXAMPLES[key]) {
      editor.value = EXAMPLES[key];
      editor.focus();
      // Switch to editor panel on mobile
    }
  });
});

// ── Copy output ───────────────────────────────────────────────────────────────

btnCopy?.addEventListener('click', () => {
  const activePanel = document.querySelector('.output-panel.active');
  if (!activePanel) return;
  const text = activePanel.innerText;
  navigator.clipboard.writeText(text).then(() => {
    btnCopy.textContent = 'Copied!';
    setTimeout(() => { btnCopy.textContent = 'Copy'; }, 1500);
  });
});

// ── Auto-run on load with default example ────────────────────────────────────

window.addEventListener('load', () => {
  if (editor.value.trim()) run();
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;');
}
