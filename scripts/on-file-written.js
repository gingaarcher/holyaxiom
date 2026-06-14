#!/usr/bin/env node
/**
 * HolyAxiom — Claude Code PostToolUse hook
 *
 * Called after every Write or Edit tool use.
 * Updates BUILDING.md with the latest file written so John can watch
 * progress in real time as Claude Code builds the project.
 */

import fs   from 'fs';
import path from 'path';

const ROOT       = '/Users/jc/Documents/ProofLens';
const BUILD_LOG  = path.join(ROOT, 'BUILDING.md');
const filePath   = process.argv[2] ?? '';

if (!filePath || !filePath.startsWith(ROOT)) process.exit(0);

const rel  = filePath.replace(ROOT + '/', '');
const ts   = new Date().toISOString().replace('T', ' ').slice(0, 19);
const size = (() => {
  try { return Math.round(fs.statSync(filePath).size / 1024 * 10) / 10 + 'kb'; }
  catch { return '?kb'; }
})();

// Categorise the file
const category =
  rel.startsWith('stele/')            ? '🔤 Stele Language' :
  rel.startsWith('ha-chip/')          ? '🔒 ha-chip' :
  rel.startsWith('holyaxiom-core/')   ? '⚙️  Core Library' :
  rel.startsWith('holyaxiom-app/')    ? '🌐 Website' :
  rel.startsWith('contracts/')        ? '📜 Contracts' :
  rel.startsWith('agent-network/')    ? '🤖 Agents' :
  rel.startsWith('.claude/')          ? '⚡ Claude Code' :
  rel.startsWith('scripts/')          ? '🛠  Scripts' :
  '📁 Other';

const entry = `| ${ts} | ${category} | \`${rel}\` | ${size} |`;

// Read or create BUILDING.md
let content = '';
try { content = fs.readFileSync(BUILD_LOG, 'utf8'); }
catch {
  content = `# HolyAxiom — Live Build Log\n\nWatch Claude Code build the project in real time.\n\n| Time | Category | File | Size |\n|------|----------|------|------|\n`;
}

// Add entry after the header row (keep last 100 entries)
const lines  = content.split('\n');
const hdrIdx = lines.findIndex(l => l.startsWith('|---'));
if (hdrIdx !== -1) {
  lines.splice(hdrIdx + 1, 0, entry);
  // Keep at most 100 data rows
  const dataRows = lines.filter((l, i) => l.startsWith('|') && i > hdrIdx);
  if (dataRows.length > 100) {
    const excess = dataRows.length - 100;
    let removed = 0, i = hdrIdx + 1;
    while (removed < excess && i < lines.length) {
      if (lines[i].startsWith('|')) { lines.splice(i, 1); removed++; }
      else i++;
    }
  }
}

fs.writeFileSync(BUILD_LOG, lines.join('\n'));
