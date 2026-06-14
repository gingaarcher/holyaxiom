#!/usr/bin/env node
/**
 * HolyAxiom — Design Agent
 *
 * Reads every raw agent output from the Obsidian vault and reformats it
 * into clean, color-coded, properly named Obsidian notes using:
 *   - YAML frontmatter (date, tags, type, status)
 *   - Obsidian callouts for color-coded sections
 *   - Emoji prefixes for visual scanning
 *   - Consistent naming conventions
 *   - A daily index note linking everything
 *
 * Obsidian callout color map:
 *   [!info]     → blue    (facts, data, findings)
 *   [!tip]      → green   (recommendations, wins)
 *   [!success]  → green   (breakthroughs, completed)
 *   [!warning]  → orange  (risks, caveats, gaps)
 *   [!danger]   → red     (critical issues, blockers)
 *   [!example]  → purple  (patent claims, code, specs)
 *   [!todo]     → blue    (action items)
 *   [!abstract] → grey    (summary, context)
 *   [!quote]    → grey    (citations, references)
 *
 * Usage:
 *   node agent-network/design-agent.js
 *   node agent-network/design-agent.js --date=2026-05-23
 *   node agent-network/design-agent.js --file=research/hardware-security/2026-05-23.md
 */

import fs from 'fs';
import path from 'path';
import https from 'https';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load .env
const dotenvPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(dotenvPath)) {
  fs.readFileSync(dotenvPath, 'utf8').split('\n').forEach(line => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return;
    const [k, ...v] = t.split('=');
    if (k && v.length && !process.env[k]) process.env[k] = v.join('=').trim();
  });
}

const VAULT      = '/Users/jc/Documents/ObsidianBrain/05-Memory/agent-outputs';
const DESIGNED   = '/Users/jc/Documents/ObsidianBrain/05-Memory/designed';
const INBOX      = '/Users/jc/Documents/ObsidianBrain/00-Inbox';
const LOG_DIR    = path.join(__dirname, 'logs');

// ── CLI args ──────────────────────────────────────────────────────────────────
const args     = process.argv.slice(2);
const DATE_ARG = args.find(a => a.startsWith('--date='))?.replace('--date=', '')
               || new Date().toISOString().slice(0, 10);
const FILE_ARG = args.find(a => a.startsWith('--file='))?.replace('--file=', '');

// ── Source → design metadata map ─────────────────────────────────────────────
const AGENT_META = {
  'research/hardware-security': {
    emoji: '🔩',
    title: 'Hardware Security',
    tags: ['hardware', 'security', 'bom', 'csac', 'hsm'],
    calloutTheme: 'info',
    folder: 'hardware',
  },
  'research/crypto': {
    emoji: '🔐',
    title: 'Cryptography',
    tags: ['crypto', 'zkp', 'ecdsa', 'hash-chain', 'blockchain'],
    calloutTheme: 'info',
    folder: 'crypto',
  },
  'research/patent': {
    emoji: '📜',
    title: 'Patent Research',
    tags: ['patent', 'prior-art', 'ip', 'claims'],
    calloutTheme: 'example',
    folder: 'patent',
  },
  'research/language-theory': {
    emoji: '🗣️',
    title: 'Language Theory — Stele',
    tags: ['stele', 'dsl', 'type-theory', 'formal-methods'],
    calloutTheme: 'abstract',
    folder: 'language',
  },
  'research/quantum': {
    emoji: '⚛️',
    title: 'Quantum Research',
    tags: ['quantum', 'qrng', 'pqc', 'nist', 'post-quantum'],
    calloutTheme: 'info',
    folder: 'quantum',
  },
  'research/optical': {
    emoji: '🔭',
    title: 'Optical Anchoring',
    tags: ['optical', 'solar', 'polarization', 'prnu', 'anchoring'],
    calloutTheme: 'info',
    folder: 'optical',
  },
  'research/market': {
    emoji: '📈',
    title: 'Market Intelligence',
    tags: ['market', 'tam', 'competitors', 'gtm', 'pricing'],
    calloutTheme: 'tip',
    folder: 'market',
  },
  'research/distributed': {
    emoji: '🕸️',
    title: 'Distributed Systems',
    tags: ['distributed', 'consensus', 'multi-witness', 'cross-chain'],
    calloutTheme: 'info',
    folder: 'distributed',
  },
  'engineering': {
    emoji: '⚙️',
    title: 'Engineering Spec',
    tags: ['engineering', 'architecture', 'spec', 'api', 'data-flow'],
    calloutTheme: 'example',
    folder: 'engineering',
  },
  'code': {
    emoji: '💻',
    title: 'Code Output',
    tags: ['code', 'implementation', 'javascript', 'solidity', 'rust'],
    calloutTheme: 'example',
    folder: 'code',
  },
  'patterns': {
    emoji: '🧠',
    title: 'Pattern Synthesis',
    tags: ['synthesis', 'patterns', 'strategy', 'cross-domain'],
    calloutTheme: 'abstract',
    folder: 'patterns',
  },
  'briefs': {
    emoji: '📋',
    title: 'Daily Brief',
    tags: ['brief', 'daily', 'summary', 'founder', 'priority'],
    calloutTheme: 'tip',
    folder: 'briefs',
  },
};

// ── Helpers ──────────────────────────────────────────────────────────────────

function log(msg) {
  const ts = new Date().toISOString();
  const line = `[${ts}] ${msg}`;
  console.log(line);
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFileSync(path.join(LOG_DIR, `design-${DATE_ARG}.log`), line + '\n');
}

function callClaude(system, user) {
  const body = JSON.stringify({
    model:      'claude-haiku-4-5',
    max_tokens: 4096,
    system,
    messages: [{ role: 'user', content: user }],
  });

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.anthropic.com',
      path:     '/v1/messages',
      method:   'POST',
      headers: {
        'Content-Type':      'application/json',
        'x-api-key':         process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'Content-Length':    Buffer.byteLength(body),
      },
    }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json.error) reject(new Error(`Claude: ${json.error.message}`));
          else resolve(json.content?.[0]?.text || '');
        } catch(e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(120000, () => { req.destroy(); reject(new Error('Timeout')); });
    req.write(body);
    req.end();
  });
}

// ── Build the design system prompt ───────────────────────────────────────────

function buildDesignPrompt(meta, rawContent, date) {
  return `You are the Design Agent for HolyAxiom/ProofLens. Your job is to reformat raw AI research output into beautiful, clean Obsidian markdown notes.

OBSIDIAN CALLOUT REFERENCE (use these for color coding):
> [!info] Title        → BLUE   — facts, data, findings, specs
> [!tip] Title         → GREEN  — recommendations, wins, best-paths
> [!success] Title     → GREEN  — breakthroughs, confirmed results
> [!warning] Title     → ORANGE — risks, caveats, limitations, gaps
> [!danger] Title      → RED    — critical issues, blockers, threats
> [!example] Title     → PURPLE — code, patent claims, specs, examples
> [!todo] Title        → BLUE   — action items, next steps
> [!abstract] Title    → GREY   — summary, background, context
> [!quote] Title       → GREY   — citations, references, sources

NAMING RULES:
- Use the emoji prefix: ${meta.emoji}
- File title format: "${meta.emoji} ${meta.title} — ${date}"
- Section headers use ## and ### only (no ####)
- Every major section gets a callout
- Tables stay as tables (they render beautifully in Obsidian)
- Code blocks stay as code blocks with language hint
- Part numbers, prices, and specs go in > [!info] callouts
- Risks go in > [!warning] callouts
- Action items go in > [!todo] callouts
- Patent claims go in > [!example] callouts
- Key recommendations go in > [!tip] callouts

FRONTMATTER FORMAT (YAML, always at top):
---
title: "${meta.emoji} ${meta.title} — ${date}"
date: ${date}
type: agent-output
agent: ${meta.title.toLowerCase().replace(/ /g, '-')}
tags: [${meta.tags.map(t => `holyaxiom, ${t}`).join(', ')}]
status: reviewed
---

OUTPUT RULES:
1. Start with the YAML frontmatter block
2. Then a single-line > [!abstract] Summary callout (2-3 sentences max)
3. Then the full reformatted content using callouts throughout
4. End with a > [!todo] Next Steps callout listing 2-3 concrete actions
5. Keep ALL technical content — don't remove data, just reformat it
6. Add emoji to every ## section header for visual scanning
7. Bold (**text**) all part numbers, prices, and key metrics
8. Do NOT add introductory filler text — go straight to frontmatter`;
}

// ── Design a single file ──────────────────────────────────────────────────────

async function designFile(sourceRelPath, date) {
  const sourcePath = path.join(VAULT, sourceRelPath, `${date}.md`);
  if (!fs.existsSync(sourcePath)) {
    log(`  ⚠ No file at ${sourcePath} — skipping`);
    return null;
  }

  const rawContent = fs.readFileSync(sourcePath, 'utf8');
  if (rawContent.trim().length < 100) {
    log(`  ⚠ File too short at ${sourcePath} — skipping`);
    return null;
  }

  const meta = AGENT_META[sourceRelPath];
  if (!meta) {
    log(`  ⚠ No metadata for ${sourceRelPath} — skipping`);
    return null;
  }

  log(`  → Designing ${meta.emoji} ${meta.title}...`);
  const start = Date.now();

  const systemPrompt = buildDesignPrompt(meta, rawContent, date);
  const userPrompt   = `Here is the raw research output to reformat:\n\n---\n\n${rawContent.slice(0, 8000)}\n\n---\n\nReformat this into a beautiful Obsidian note following all the rules above. Output ONLY the formatted markdown — no explanation, no preamble.`;

  let designed;
  try {
    designed = await callClaude(systemPrompt, userPrompt);
  } catch(e) {
    log(`  ✗ Design failed for ${meta.title}: ${e.message}`);
    return null;
  }

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);

  // Save to designed folder, mirroring source structure
  const outDir  = path.join(DESIGNED, meta.folder);
  const outFile = `${meta.emoji} ${meta.title} — ${date}.md`.replace(/[/\\?%*:|"<>]/g, '-');
  const outPath = path.join(outDir, outFile);

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outPath, designed);

  log(`  ✓ ${meta.emoji} ${meta.title} done in ${elapsed}s → ${outFile}`);
  return { meta, outPath, outFile, designed };
}

// ── Build the daily index note ────────────────────────────────────────────────

async function buildDailyIndex(date, results) {
  const successful = results.filter(r => r !== null);
  if (successful.length === 0) {
    log('  ⚠ No successful designs — skipping index');
    return;
  }

  log(`  → Building daily index for ${date}...`);

  // Count total tokens/bytes across all outputs
  const totalBytes = successful.reduce((sum, r) => sum + r.designed.length, 0);

  const links = successful.map(r =>
    `- [[${r.outFile.replace('.md', '')}|${r.meta.emoji} ${r.meta.title}]]`
  ).join('\n');

  // Build a quick summary of each note (first 200 chars of content after frontmatter)
  const previews = successful.map(r => {
    const content = r.designed.replace(/^---[\s\S]*?---\n/m, '').trim();
    const firstCallout = content.match(/>\s*\[!.*?\].*?\n([\s\S]*?)(?=\n>|\n##|$)/)?.[1]?.trim().slice(0, 180) || '';
    return `### ${r.meta.emoji} ${r.meta.title}\n${firstCallout ? `> ${firstCallout}` : '_No preview_'}`;
  }).join('\n\n');

  const indexContent = `---
title: "📅 HolyAxiom Daily Index — ${date}"
date: ${date}
type: daily-index
tags: [holyaxiom, daily-index, agent-network]
status: auto-generated
---

> [!abstract] Daily Research Index
> Full agent sweep completed for **${date}**. **${successful.length} agents** produced output totalling **${Math.round(totalBytes / 1024)}KB** of research. All notes below are color-coded and linked.

---

## 🗂️ Today's Research Notes

${links}

---

## 📋 Previews

${previews}

---

> [!todo] Founder Actions Today
> - Review the [[${successful.find(r => r.meta.folder === 'briefs')?.outFile.replace('.md','') || 'daily brief'}|📋 Daily Brief]] first
> - Check [[${successful.find(r => r.meta.folder === 'patterns')?.outFile.replace('.md','') || 'patterns'}|🧠 Pattern Synthesis]] for strategic insights
> - Action any items in > [!todo] callouts across the notes above
`;

  const indexPath = path.join(INBOX, `📅 HolyAxiom — ${date}.md`);
  fs.mkdirSync(INBOX, { recursive: true });
  fs.writeFileSync(indexPath, indexContent);
  log(`  ✓ Daily index saved → 00-Inbox/📅 HolyAxiom — ${date}.md`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('✗ ANTHROPIC_API_KEY not set.');
    process.exit(1);
  }

  const date = DATE_ARG;
  log(`\n${'▓'.repeat(60)}`);
  log(`Design Agent — formatting vault outputs for ${date}`);
  log(`${'▓'.repeat(60)}`);

  const allSources = Object.keys(AGENT_META);
  const targets = FILE_ARG
    ? [FILE_ARG]
    : allSources;

  // Run all designs in parallel (they're independent reads)
  const results = await Promise.all(
    targets.map(src => designFile(src, date))
  );

  const success = results.filter(Boolean).length;
  const failed  = results.length - success;

  log(`\n${'▓'.repeat(60)}`);
  log(`Design complete: ${success} formatted, ${failed} skipped/failed`);

  if (success > 0) {
    await buildDailyIndex(date, results);
  }

  log(`\nFormatted notes → /ObsidianBrain/05-Memory/designed/`);
  log(`Daily index    → /ObsidianBrain/00-Inbox/📅 HolyAxiom — ${date}.md`);
  log(`${'▓'.repeat(60)}\n`);
}

main().catch(e => {
  log(`FATAL: ${e.message}`);
  process.exit(1);
});
