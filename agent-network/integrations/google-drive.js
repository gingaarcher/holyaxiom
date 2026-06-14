/**
 * ProofLens / HolyAxiom — Google Drive Integration
 *
 * Writes the daily brief to a Google Doc automatically.
 * Uses Google Drive API v3 with OAuth2.
 *
 * Setup (one-time):
 *   1. Go to console.cloud.google.com
 *   2. Create project → Enable Drive API
 *   3. Create OAuth2 credentials → Download as credentials.json
 *   4. Run: node integrations/google-drive.js --auth
 *   5. Follow the browser link, paste the code back
 *
 * After auth, token.json is saved and Drive writes work automatically.
 *
 * Usage:
 *   const drive = require('./google-drive');
 *   await drive.writeDailyBrief(markdownContent, '2026-05-22');
 */

const https    = require('https');
const fs       = require('fs');
const path     = require('path');
const readline = require('readline');

const TOKEN_PATH       = path.join(__dirname, 'google-token.json');
const CREDENTIALS_PATH = path.join(__dirname, 'google-credentials.json');
const FOLDER_NAME      = 'HolyAxiom Daily Briefs';

// ─── OAuth2 ──────────────────────────────────────────────────────────────────

function loadCredentials() {
  if (!fs.existsSync(CREDENTIALS_PATH)) {
    throw new Error(
      `No Google credentials found at ${CREDENTIALS_PATH}\n` +
      `Get them at: https://console.cloud.google.com/apis/credentials\n` +
      `Enable Drive API, create OAuth2 Desktop credentials, download JSON.`
    );
  }
  return JSON.parse(fs.readFileSync(CREDENTIALS_PATH));
}

function loadToken() {
  if (!fs.existsSync(TOKEN_PATH)) return null;
  return JSON.parse(fs.readFileSync(TOKEN_PATH));
}

function saveToken(token) {
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(token, null, 2));
}

async function getAuthUrl(credentials) {
  const { client_id, client_secret, redirect_uris } = credentials.installed || credentials.web;
  const redirect = redirect_uris[0];
  const params = new URLSearchParams({
    client_id,
    redirect_uri:  redirect,
    response_type: 'code',
    scope:         'https://www.googleapis.com/auth/drive.file',
    access_type:   'offline',
    prompt:        'consent',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

async function exchangeCode(credentials, code) {
  const { client_id, client_secret, redirect_uris } = credentials.installed || credentials.web;
  const body = new URLSearchParams({
    code,
    client_id,
    client_secret,
    redirect_uri:  redirect_uris[0],
    grant_type:    'authorization_code',
  }).toString();

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'oauth2.googleapis.com',
      path:     '/token',
      method:   'POST',
      headers:  { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        const json = JSON.parse(data);
        if (json.error) reject(new Error(json.error_description || json.error));
        else resolve(json);
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function refreshToken(credentials, token) {
  const { client_id, client_secret } = credentials.installed || credentials.web;
  const body = new URLSearchParams({
    client_id,
    client_secret,
    refresh_token: token.refresh_token,
    grant_type:    'refresh_token',
  }).toString();

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'oauth2.googleapis.com',
      path:     '/token',
      method:   'POST',
      headers:  { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        const json = JSON.parse(data);
        if (json.error) reject(new Error(json.error_description));
        else resolve({ ...token, access_token: json.access_token });
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function getAccessToken() {
  const credentials = loadCredentials();
  let token = loadToken();

  if (!token) {
    throw new Error('Not authenticated. Run: node integrations/google-drive.js --auth');
  }

  // Check if token is expired (expires_in is in seconds from issue time)
  const issuedAt  = token.issued_at || 0;
  const expiresAt = issuedAt + (token.expires_in || 3600) * 1000;
  if (Date.now() > expiresAt - 60000) {
    token = await refreshToken(credentials, token);
    token.issued_at = Date.now();
    saveToken(token);
  }

  return token.access_token;
}

// ─── Drive API calls ──────────────────────────────────────────────────────────

function driveRequest(method, path, accessToken, body = null, contentType = 'application/json') {
  return new Promise((resolve, reject) => {
    const bodyStr = body ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const headers = {
      'Authorization': `Bearer ${accessToken}`,
    };
    if (bodyStr) {
      headers['Content-Type']   = contentType;
      headers['Content-Length'] = Buffer.byteLength(bodyStr);
    }

    const req = https.request({
      hostname: 'www.googleapis.com',
      path,
      method,
      headers,
    }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json.error) reject(new Error(json.error.message));
          else resolve(json);
        } catch(e) { resolve(data); }
      });
    });

    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function findOrCreateFolder(accessToken, folderName) {
  // Search for existing folder
  const query = encodeURIComponent(`name='${folderName}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const search = await driveRequest('GET', `/drive/v3/files?q=${query}&fields=files(id,name)`, accessToken);

  if (search.files && search.files.length > 0) {
    return search.files[0].id;
  }

  // Create folder
  const folder = await driveRequest('POST', '/drive/v3/files', accessToken, {
    name:     folderName,
    mimeType: 'application/vnd.google-apps.folder',
  });

  return folder.id;
}

async function createGoogleDoc(accessToken, folderId, title, markdownContent) {
  // Create the file as a Google Doc via multipart upload
  const boundary = 'boundary_prooflens_' + Date.now();

  const metadata = JSON.stringify({
    name:     title,
    mimeType: 'application/vnd.google-apps.document',
    parents:  [folderId],
  });

  // Convert markdown to plain text with basic formatting hints
  const body = markdownContent
    .replace(/^# (.+)$/gm,   '$1\n' + '='.repeat(50))
    .replace(/^## (.+)$/gm,  '\n$1\n' + '-'.repeat(30))
    .replace(/^### (.+)$/gm, '\n$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^- /gm, '• ');

  const multipart =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: text/plain; charset=UTF-8\r\n\r\n` +
    `${body}\r\n` +
    `--${boundary}--`;

  return new Promise((resolve, reject) => {
    const bodyBuf = Buffer.from(multipart, 'utf8');
    const req = https.request({
      hostname: 'www.googleapis.com',
      path:     '/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink',
      method:   'POST',
      headers:  {
        'Authorization':  `Bearer ${accessToken}`,
        'Content-Type':   `multipart/related; boundary=${boundary}`,
        'Content-Length': bodyBuf.length,
      },
    }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json.error) reject(new Error(json.error.message));
          else resolve(json);
        } catch(e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.write(bodyBuf);
    req.end();
  });
}

// ─── Main export ──────────────────────────────────────────────────────────────

async function writeDailyBrief(markdownContent, date) {
  const accessToken = await getAccessToken();
  const folderId    = await findOrCreateFolder(accessToken, FOLDER_NAME);
  const title       = `HolyAxiom Daily Brief — ${date}`;
  const doc         = await createGoogleDoc(accessToken, folderId, title, markdownContent);

  console.log(`  ✓ Brief written to Google Drive: ${doc.webViewLink}`);
  return doc;
}

async function listBriefs() {
  const accessToken = await getAccessToken();
  const folderId    = await findOrCreateFolder(accessToken, FOLDER_NAME);
  const query       = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
  const result      = await driveRequest('GET',
    `/drive/v3/files?q=${query}&orderBy=createdTime desc&fields=files(id,name,webViewLink,createdTime)`,
    accessToken
  );
  return result.files || [];
}

// ─── Auth CLI ─────────────────────────────────────────────────────────────────

async function runAuth() {
  const credentials = loadCredentials();
  const url         = await getAuthUrl(credentials);

  console.log('\n  Google Drive Auth\n  ' + '─'.repeat(50));
  console.log('  Open this URL in your browser:\n');
  console.log('  ' + url);
  console.log('\n  After approving, paste the code here:');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const code = await new Promise(res => rl.question('  Code: ', res));
  rl.close();

  const token = await exchangeCode(credentials, code.trim());
  token.issued_at = Date.now();
  saveToken(token);

  console.log('\n  ✓ Auth complete — token saved to', TOKEN_PATH);
  console.log('  Daily briefs will now auto-upload to Google Drive.\n');
}

// ─── CLI ──────────────────────────────────────────────────────────────────────

if (require.main === module) {
  if (process.argv.includes('--auth')) {
    runAuth().catch(e => { console.error('Auth failed:', e.message); process.exit(1); });
  } else if (process.argv.includes('--list')) {
    listBriefs().then(files => {
      console.log('\n  HolyAxiom Daily Briefs in Drive:\n');
      files.forEach(f => console.log(`  • ${f.name}\n    ${f.webViewLink}`));
    }).catch(e => console.error(e.message));
  } else {
    // Test write
    const today = new Date().toISOString().slice(0, 10);
    const test  = `# Test Brief — ${today}\n\nThis is a test write from the agent network.`;
    writeDailyBrief(test, today).catch(e => console.error(e.message));
  }
}

module.exports = { writeDailyBrief, listBriefs };
