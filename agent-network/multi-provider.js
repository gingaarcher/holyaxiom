/**
 * ProofLens / HolyAxiom — Multi-Provider AI Client
 *
 * Unified interface that routes to any AI provider.
 * Handles rate limiting, retries, fallback, and cost tracking.
 *
 * Usage:
 *   const client = new MultiProviderClient();
 *   const result = await client.complete('groq', 'fast', systemPrompt, userMsg);
 *   const result = await client.completeForAgent('research-hardware', systemPrompt, userMsg);
 */

const https   = require('https');
const { PROVIDERS, AGENT_ROUTING } = require('./provider-config');

class MultiProviderClient {

  constructor() {
    this.callCounts = {};  // provider → count (for daily limit tracking)
    this.costs      = {};  // provider → estimated $
  }

  // ─── Route by agent type ───────────────────────────────────────────────────

  async completeForAgent(agentType, systemPrompt, userMessage) {
    const route = AGENT_ROUTING[agentType];
    if (!route) throw new Error(`Unknown agent type: ${agentType}`);

    // Try primary provider
    try {
      return await this.complete(route.provider, route.model, systemPrompt, userMessage);
    } catch(e) {
      console.warn(`[MultiProvider] ${route.provider} failed (${e.message}), trying fallback...`);

      // Fallback chain: groq → gemini → anthropic
      const fallbacks = ['groq', 'gemini', 'anthropic'].filter(p => p !== route.provider);
      for (const fallback of fallbacks) {
        try {
          return await this.complete(fallback, 'fast', systemPrompt, userMessage);
        } catch(e2) {
          console.warn(`[MultiProvider] ${fallback} also failed: ${e2.message}`);
        }
      }
      throw new Error(`All providers failed for agent: ${agentType}`);
    }
  }

  // ─── Direct provider call ──────────────────────────────────────────────────

  async complete(providerName, modelKey, systemPrompt, userMessage, opts = {}) {
    const provider = PROVIDERS[providerName];
    if (!provider) throw new Error(`Unknown provider: ${providerName}`);
    if (!provider.apiKey) throw new Error(`${provider.name}: No API key (set ${this._envKeyName(providerName)})`);

    const model = provider.models[modelKey] || provider.models.fast;

    // Track usage
    this.callCounts[providerName] = (this.callCounts[providerName] || 0) + 1;

    if (providerName === 'anthropic') {
      return this._callAnthropic(provider, model, systemPrompt, userMessage, opts);
    } else if (providerName === 'gemini') {
      return this._callGemini(provider, model, systemPrompt, userMessage, opts);
    } else {
      // OpenAI-compatible: Groq, Together, Mistral
      return this._callOpenAICompat(provider, model, systemPrompt, userMessage, opts);
    }
  }

  // ─── OpenAI-compatible API (Groq, Together, Mistral) ──────────────────────

  _callOpenAICompat(provider, model, system, user, opts) {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify({
        model,
        max_tokens: opts.maxTokens || provider.maxTokens || 4096,
        messages: [
          { role: 'system', content: system },
          { role: 'user',   content: user   },
        ],
        temperature: opts.temperature || 0.7,
      });

      const url = new URL(provider.baseUrl);
      const req = https.request({
        hostname: url.hostname,
        path:     url.pathname,
        method:   'POST',
        headers: {
          'Content-Type':   'application/json',
          'Authorization':  `Bearer ${provider.apiKey}`,
          'Content-Length': Buffer.byteLength(body),
        },
      }, res => {
        let data = '';
        res.on('data', c => { data += c; });
        res.on('end', () => {
          try {
            const json = JSON.parse(data);
            if (json.error) return reject(new Error(`${provider.name}: ${json.error.message || JSON.stringify(json.error)}`));
            const text = json.choices?.[0]?.message?.content || '';
            this._trackCost(provider.name || provider.baseUrl, provider.costPer1k, json.usage?.total_tokens || 0);
            resolve(text);
          } catch(e) { reject(e); }
        });
      });

      req.on('error', reject);
      req.setTimeout(120000, () => { req.destroy(); reject(new Error('Timeout')); });
      req.write(body);
      req.end();
    });
  }

  // ─── Anthropic API ────────────────────────────────────────────────────────

  _callAnthropic(provider, model, system, user, opts) {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify({
        model,
        max_tokens: opts.maxTokens || 4096,
        system,
        messages: [{ role: 'user', content: user }],
      });

      const req = https.request({
        hostname: 'api.anthropic.com',
        path:     '/v1/messages',
        method:   'POST',
        headers: {
          'Content-Type':      'application/json',
          'x-api-key':         provider.apiKey,
          'anthropic-version': '2023-06-01',
          'Content-Length':    Buffer.byteLength(body),
        },
      }, res => {
        let data = '';
        res.on('data', c => { data += c; });
        res.on('end', () => {
          try {
            const json = JSON.parse(data);
            if (json.error) return reject(new Error(`Anthropic: ${json.error.message}`));
            resolve(json.content?.[0]?.text || '');
          } catch(e) { reject(e); }
        });
      });

      req.on('error', reject);
      req.setTimeout(120000, () => { req.destroy(); reject(new Error('Timeout')); });
      req.write(body);
      req.end();
    });
  }

  // ─── Google Gemini API ────────────────────────────────────────────────────

  _callGemini(provider, model, system, user, opts) {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify({
        contents: [
          { role: 'user', parts: [{ text: `${system}\n\n---\n\n${user}` }] },
        ],
        generationConfig: {
          maxOutputTokens: opts.maxTokens || 4096,
          temperature:     opts.temperature || 0.7,
        },
      });

      const path = `/v1beta/models/${model}:generateContent?key=${provider.apiKey}`;

      const req = https.request({
        hostname: 'generativelanguage.googleapis.com',
        path,
        method:   'POST',
        headers: {
          'Content-Type':   'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      }, res => {
        let data = '';
        res.on('data', c => { data += c; });
        res.on('end', () => {
          try {
            const json = JSON.parse(data);
            if (json.error) return reject(new Error(`Gemini: ${json.error.message}`));
            const text = json.candidates?.[0]?.content?.parts?.[0]?.text || '';
            resolve(text);
          } catch(e) { reject(e); }
        });
      });

      req.on('error', reject);
      req.setTimeout(120000, () => { req.destroy(); reject(new Error('Timeout')); });
      req.write(body);
      req.end();
    });
  }

  // ─── Stats ────────────────────────────────────────────────────────────────

  _trackCost(provider, costPer1k, tokens) {
    this.costs[provider] = (this.costs[provider] || 0) + (tokens / 1000) * costPer1k;
  }

  _envKeyName(provider) {
    const map = {
      groq:      'GROQ_API_KEY',
      gemini:    'GEMINI_API_KEY',
      together:  'TOGETHER_API_KEY',
      mistral:   'MISTRAL_API_KEY',
      anthropic: 'ANTHROPIC_API_KEY',
    };
    return map[provider] || `${provider.toUpperCase()}_API_KEY`;
  }

  printStats() {
    console.log('\n  Provider Usage This Run:');
    for (const [p, count] of Object.entries(this.callCounts)) {
      const cost = (this.costs[p] || 0).toFixed(4);
      console.log(`    ${p}: ${count} calls, ~$${cost}`);
    }
  }

  // ─── Check which providers are configured ────────────────────────────────

  static checkProviders() {
    const status = {};
    for (const [name, cfg] of Object.entries(PROVIDERS)) {
      status[name] = {
        configured: !!cfg.apiKey,
        keyEnvVar:  `${name.toUpperCase()}_API_KEY`,
        getKey:     cfg.getKey(),
        free:       cfg.costPer1k === 0,
        models:     Object.values(cfg.models),
      };
    }
    return status;
  }
}

module.exports = { MultiProviderClient };
