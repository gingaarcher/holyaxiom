/**
 * ProofLens — Public Verification API
 *
 * REST API for third-party verification. Courts, media organizations,
 * and platforms can query proof status without needing a wallet.
 *
 * Run with: node backend/api-server.js
 * Port: 8080 (configurable via PORT env var)
 *
 * Endpoints:
 *   GET  /api/v1/verify/:hash        — Verify a proof hash
 *   GET  /api/v1/profile/:deviceId   — Get device reputation
 *   GET  /api/v1/stats               — Network stats
 *   GET  /api/v1/batch               — Batch verify (POST, up to 50 hashes)
 *   GET  /health                     — Health check
 *
 * Auth: None required for reads. Rate limited: 100 req/min per IP.
 */

const http    = require('http');
const https   = require('https');
const url     = require('url');
const crypto  = require('crypto');

// ─── Configuration ────────────────────────────────────────────────────────────

const CONFIG = {
  PORT:            process.env.PORT            || 8080,
  RATE_LIMIT:      parseInt(process.env.RATE_LIMIT || '100'),  // per minute per IP
  CONTRACT_ADDR:   process.env.CONTRACT_ADDRESS || '0x0000000000000000000000000000000000000000',
  RPC_URL:         process.env.RPC_URL          || 'https://mainnet.base.org',
  CHAIN_ID:        parseInt(process.env.CHAIN_ID || '8453'),
  CORS_ORIGINS:    (process.env.CORS_ORIGINS || '*').split(','),
  CACHE_TTL_MS:    60 * 1000,   // 1 minute
};

// ─── In-memory cache & rate limiting ─────────────────────────────────────────

const verifyCache   = new Map();   // hash → { data, expiresAt }
const profileCache  = new Map();   // deviceId → { data, expiresAt }
const rateLimitMap  = new Map();   // ip → { count, windowStart }

function checkRateLimit(ip) {
  const now    = Date.now();
  const window = 60 * 1000; // 1 minute
  const entry  = rateLimitMap.get(ip) || { count: 0, windowStart: now };

  if (now - entry.windowStart > window) {
    // Reset window
    rateLimitMap.set(ip, { count: 1, windowStart: now });
    return true;
  }

  entry.count++;
  rateLimitMap.set(ip, entry);
  return entry.count <= CONFIG.RATE_LIMIT;
}

function getCached(map, key) {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) { map.delete(key); return null; }
  return entry.data;
}

function setCache(map, key, data) {
  map.set(key, { data, expiresAt: Date.now() + CONFIG.CACHE_TTL_MS });
}

// ─── Blockchain interface (minimal JSON-RPC, no ethers dependency) ─────────────

async function rpcCall(method, params) {
  return new Promise((resolve, reject) => {
    const body  = JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 });
    const rpcUrl = new URL(CONFIG.RPC_URL);
    const opts  = {
      hostname: rpcUrl.hostname,
      port:     rpcUrl.port || (rpcUrl.protocol === 'https:' ? 443 : 80),
      path:     rpcUrl.pathname + rpcUrl.search,
      method:   'POST',
      headers:  { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    };

    const lib = rpcUrl.protocol === 'https:' ? https : http;
    const req = lib.request(opts, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json.error) reject(new Error(json.error.message));
          else resolve(json.result);
        } catch(e) { reject(e); }
      });
    });

    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ABI encode a call to verifyProof(bytes32)
function encodeVerifyCall(hash) {
  // Function selector: keccak256("verifyProof(bytes32)").slice(0,4)
  const selector = '0x3b3b57de';  // precomputed
  const cleaned  = hash.replace('0x','').padStart(64,'0');
  return selector + cleaned;
}

async function queryChain(proofHash) {
  try {
    const callData = encodeVerifyCall(proofHash);
    const result   = await rpcCall('eth_call', [{
      to:   CONFIG.CONTRACT_ADDR,
      data: callData,
    }, 'latest']);

    if (!result || result === '0x') return null;

    // Decode the Moment struct return
    // This is a simplified decoder — in production use ethers.js ABI decoder
    const hex    = result.replace('0x','');
    const words  = [];
    for (let i = 0; i < hex.length; i += 64) words.push(hex.slice(i, i+64));

    if (words.length < 8) return null;

    const exists       = parseInt(words[0], 16) !== 0;
    if (!exists) return null;

    const blockTs      = parseInt(words[1] || '0', 16);
    const submitter    = '0x' + words[2]?.slice(24);
    const category     = parseInt(words[3] || '0', 16);
    const status       = parseInt(words[4] || '0', 16);
    const reputation   = parseInt(words[5] || '0', 16);
    const chunkCount   = parseInt(words[6] || '0', 16);
    const sizeBytes    = parseInt(words[7] || '0', 16);

    const statusNames  = ['PRIVATE','RELEASED','CHALLENGED','INVALIDATED'];
    const categoryNames= ['PERSONAL','JOURNALISTIC','LEGAL','SCIENTIFIC','COMMERCIAL'];

    return {
      exists:    true,
      hash:      proofHash,
      timestamp: blockTs * 1000,
      date:      new Date(blockTs * 1000).toISOString(),
      submitter,
      category:  categoryNames[category] || 'UNKNOWN',
      status:    statusNames[status]     || 'UNKNOWN',
      reputation,
      chunkCount,
      sizeBytes,
      verifyUrl: `https://prooflens.io/verify/${proofHash}`,
      chain:     { id: CONFIG.CHAIN_ID, name: 'Base', rpc: CONFIG.RPC_URL },
    };
  } catch(e) {
    console.error('[Chain] Query failed:', e.message);
    return null;
  }
}

// ─── Route handlers ───────────────────────────────────────────────────────────

async function handleVerify(hash, res) {
  if (!hash || !/^0x[0-9a-fA-F]{64}$/.test(hash)) {
    return send(res, 400, { error: 'Invalid hash format. Expected 0x-prefixed 32-byte hex.' });
  }

  // Check cache
  const cached = getCached(verifyCache, hash);
  if (cached) return send(res, 200, { ...cached, cached: true });

  const proof = await queryChain(hash);
  if (!proof) {
    return send(res, 404, {
      error:  'Proof not found',
      hash,
      hint:   'Proof may be private (not yet released) or the hash is incorrect.',
    });
  }

  setCache(verifyCache, hash, proof);
  send(res, 200, proof);
}

async function handleProfile(deviceId, res) {
  if (!deviceId || deviceId.length < 6) {
    return send(res, 400, { error: 'Invalid device ID' });
  }

  const cached = getCached(profileCache, deviceId);
  if (cached) return send(res, 200, { ...cached, cached: true });

  // In a full implementation, query ProfileRegistry.sol
  // For now, return a structured placeholder that matches the contract schema
  const profile = {
    deviceId,
    reputation:    0,
    proofCount:    0,
    publishedCount:0,
    challengeCount:0,
    memberSince:   null,
    tier:          'UNREGISTERED',
    note:          'On-chain profile lookup requires ProfileRegistry deployment (Phase 2)',
    queryTime:     new Date().toISOString(),
  };

  setCache(profileCache, deviceId, profile);
  send(res, 200, profile);
}

async function handleStats(res) {
  // Query basic chain state
  let blockNumber = null;
  try {
    const hex  = await rpcCall('eth_blockNumber', []);
    blockNumber = parseInt(hex, 16);
  } catch(e) { /* non-fatal */ }

  send(res, 200, {
    network: {
      name:        'Base',
      chainId:     CONFIG.CHAIN_ID,
      blockNumber,
      rpc:         CONFIG.RPC_URL,
    },
    contract: {
      address:     CONFIG.CONTRACT_ADDR,
      deployed:    CONFIG.CONTRACT_ADDR !== '0x0000000000000000000000000000000000000000',
    },
    api: {
      version:     '1.0.0',
      rateLimit:   `${CONFIG.RATE_LIMIT} req/min`,
      cacheTTL:    `${CONFIG.CACHE_TTL_MS / 1000}s`,
    },
    queryTime: new Date().toISOString(),
  });
}

async function handleBatch(body, res) {
  let hashes;
  try { hashes = JSON.parse(body).hashes; } catch(e) {
    return send(res, 400, { error: 'Invalid JSON body. Expected { hashes: [...] }' });
  }

  if (!Array.isArray(hashes)) return send(res, 400, { error: '`hashes` must be an array' });
  if (hashes.length > 50)    return send(res, 400, { error: 'Max 50 hashes per batch' });

  const results = await Promise.all(
    hashes.map(async hash => {
      try { return await queryChain(hash) || { hash, exists: false }; }
      catch(e) { return { hash, error: e.message }; }
    })
  );

  send(res, 200, { results, queryTime: new Date().toISOString() });
}

// ─── Response helpers ─────────────────────────────────────────────────────────

function send(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type':                'application/json',
    'Access-Control-Allow-Origin': CONFIG.CORS_ORIGINS.join(','),
    'Access-Control-Allow-Headers':'Content-Type, Authorization',
    'X-ProofLens-API':             '1.0.0',
    'Cache-Control':               status === 200 ? `public, max-age=${CONFIG.CACHE_TTL_MS / 1000}` : 'no-store',
  });
  res.end(body);
}

function getIP(req) {
  return req.headers['x-forwarded-for']?.split(',')[0] ||
         req.socket.remoteAddress || 'unknown';
}

// ─── Main request router ──────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  const ip      = getIP(req);
  const parsed  = url.parse(req.url, true);
  const path    = parsed.pathname.replace(/\/$/, '');

  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin':  '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    return res.end();
  }

  // Rate limit
  if (!checkRateLimit(ip)) {
    return send(res, 429, { error: 'Rate limit exceeded', limit: `${CONFIG.RATE_LIMIT}/min`, retryAfter: 60 });
  }

  // Log
  console.log(`[${new Date().toISOString()}] ${req.method} ${path} — ${ip}`);

  // Health
  if (path === '/health') {
    return send(res, 200, { status: 'ok', uptime: process.uptime() });
  }

  // Stats
  if (path === '/api/v1/stats' && req.method === 'GET') {
    return handleStats(res);
  }

  // Verify
  const verifyMatch = path.match(/^\/api\/v1\/verify\/(.+)$/);
  if (verifyMatch && req.method === 'GET') {
    return handleVerify(verifyMatch[1], res);
  }

  // Profile
  const profileMatch = path.match(/^\/api\/v1\/profile\/(.+)$/);
  if (profileMatch && req.method === 'GET') {
    return handleProfile(profileMatch[1], res);
  }

  // Batch verify
  if (path === '/api/v1/batch' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 8192) req.destroy(); });
    req.on('end', () => handleBatch(body, res));
    return;
  }

  // 404
  send(res, 404, {
    error:     'Endpoint not found',
    endpoints: [
      'GET  /api/v1/verify/:hash',
      'GET  /api/v1/profile/:deviceId',
      'GET  /api/v1/stats',
      'POST /api/v1/batch',
      'GET  /health',
    ],
  });
});

// ─── Start ────────────────────────────────────────────────────────────────────

server.listen(CONFIG.PORT, () => {
  console.log(`\n  ProofLens Verification API`);
  console.log(`  ───────────────────────────────────────`);
  console.log(`  Port:     ${CONFIG.PORT}`);
  console.log(`  Chain:    Base (${CONFIG.CHAIN_ID})`);
  console.log(`  Contract: ${CONFIG.CONTRACT_ADDR}`);
  console.log(`  Rate:     ${CONFIG.RATE_LIMIT} req/min`);
  console.log(`\n  Endpoints:`);
  console.log(`    GET  http://localhost:${CONFIG.PORT}/api/v1/verify/:hash`);
  console.log(`    GET  http://localhost:${CONFIG.PORT}/api/v1/profile/:deviceId`);
  console.log(`    GET  http://localhost:${CONFIG.PORT}/api/v1/stats`);
  console.log(`    POST http://localhost:${CONFIG.PORT}/api/v1/batch`);
  console.log(`\n  Ready.\n`);
});

module.exports = { server, CONFIG };
