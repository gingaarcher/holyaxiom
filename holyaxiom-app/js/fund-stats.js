// fund-stats.js — live treasury stats for fund.html, read from Base mainnet.
//
// Primary source: Blockscout's public API (no key, CORS-enabled) for incoming
// ETH transactions and USDC transfers → total raised + unique backers.
// Fallback: plain JSON-RPC balance reads, so "raised" still shows something
// real if Blockscout is down (backer count is then unknown).

(function (root) {
  const BLOCKSCOUT = 'https://base.blockscout.com/api/v2';
  const BASE_RPC   = 'https://mainnet.base.org';
  const USDC_BASE  = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
  const MAX_PAGES  = 20;   // 50 items/page → plenty for a community round

  const lc = (s) => (s || '').toLowerCase();
  const hashOf = (x) => lc(typeof x === 'string' ? x : x && x.hash);

  async function getJSON(fetchFn, url) {
    const res = await fetchFn(url, { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`${res.status} from ${url}`);
    return res.json();
  }

  // Follow Blockscout's next_page_params cursor.
  async function getAllPages(fetchFn, url) {
    const items = [];
    let next = null;
    for (let i = 0; i < MAX_PAGES; i++) {
      const qs = next ? (url.includes('?') ? '&' : '?') + new URLSearchParams(next) : '';
      const page = await getJSON(fetchFn, url + qs);
      items.push(...(page.items || []));
      next = page.next_page_params;
      if (!next) break;
    }
    return items;
  }

  async function fromBlockscout(treasury, fetchFn) {
    const t = lc(treasury);
    const [addr, txs, transfers] = await Promise.all([
      getJSON(fetchFn, `${BLOCKSCOUT}/addresses/${treasury}`),
      getAllPages(fetchFn, `${BLOCKSCOUT}/addresses/${treasury}/transactions?filter=to`),
      getAllPages(fetchFn, `${BLOCKSCOUT}/addresses/${treasury}/token-transfers?type=ERC-20&filter=to&token=${USDC_BASE}`),
    ]);

    const ethPrice = Number(addr.exchange_rate) || null;
    const backers  = new Set();
    let ethIn = 0, usdcIn = 0;

    for (const tx of txs) {
      if (hashOf(tx.to) !== t) continue;
      if (tx.status && tx.status !== 'ok') continue;
      const wei = Number(tx.value || 0);
      if (wei <= 0) continue;
      ethIn += wei / 1e18;
      backers.add(hashOf(tx.from));
    }
    for (const tr of transfers) {
      if (hashOf(tr.to) !== t) continue;
      const token = tr.token || {};
      if (lc(token.address || token.address_hash) !== USDC_BASE) continue;
      const decimals = Number((tr.total && tr.total.decimals) || token.decimals || 6);
      const amt = Number((tr.total && tr.total.value) || 0) / 10 ** decimals;
      if (amt <= 0) continue;
      usdcIn += amt;
      backers.add(hashOf(tr.from));
    }

    return {
      source: 'blockscout',
      ethIn, usdcIn, ethPrice,
      raisedUsd: usdcIn + (ethPrice ? ethIn * ethPrice : 0),
      backers: backers.size,
    };
  }

  async function rpc(fetchFn, method, params) {
    const res = await fetchFn(BASE_RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const body = await res.json();
    if (body.error) throw new Error(body.error.message);
    return body.result;
  }

  // Current balances only — understates "raised" if the Safe has spent funds.
  async function fromRpc(treasury, fetchFn) {
    const [ethHex, usdcHex] = await Promise.all([
      rpc(fetchFn, 'eth_getBalance', [treasury, 'latest']),
      rpc(fetchFn, 'eth_call', [{ to: USDC_BASE, data: '0x70a08231' + treasury.slice(2).toLowerCase().padStart(64, '0') }, 'latest']),
    ]);
    const ethIn  = Number(BigInt(ethHex)) / 1e18;
    const usdcIn = Number(BigInt(usdcHex)) / 1e6;
    const ethPrice = await getEthPrice(fetchFn).catch(() => null);
    return {
      source: 'rpc',
      ethIn, usdcIn, ethPrice,
      raisedUsd: usdcIn + (ethPrice ? ethIn * ethPrice : 0),
      backers: null,
    };
  }

  async function getEthPrice(fetchFn) {
    const body = await getJSON(fetchFn, 'https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd');
    const p = Number(body && body.ethereum && body.ethereum.usd);
    if (!p) throw new Error('no ETH price');
    return p;
  }

  async function loadTreasuryStats(treasury, fetchFn) {
    fetchFn = fetchFn || root.fetch.bind(root);
    try {
      return await fromBlockscout(treasury, fetchFn);
    } catch (e) {
      console.warn('Blockscout stats failed, falling back to RPC:', e);
      return fromRpc(treasury, fetchFn);
    }
  }

  const api = { loadTreasuryStats, getEthPrice };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FundStats = api;
})(typeof window !== 'undefined' ? window : globalThis);
