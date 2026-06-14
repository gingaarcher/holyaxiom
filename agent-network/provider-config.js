/**
 * ProofLens / HolyAxiom — Multi-Provider AI Configuration
 *
 * Routes agent tasks to different AI providers based on:
 *   - Cost (free tiers first)
 *   - Speed (Groq is fastest)
 *   - Context window (Gemini for long docs)
 *   - Quality (Anthropic for final synthesis)
 *   - Search (Perplexity for real-time web research)
 *
 * Free tier limits (per day):
 *   Groq:        14,400 requests  (60/min)  — llama-3.3-70b
 *   Gemini:       1,500 requests  (15/min)  — gemini-1.5-flash
 *   Together.ai:  ~200 requests   ($5 credit, ~$0.0002/req on small models)
 *   HuggingFace:  unlimited       (slow, rate limited)
 *   Anthropic:    based on plan   — reserve for synthesis + briefs
 */

const PROVIDERS = {

  // ─── Groq — fastest free tier, great for research tasks ──────────────────
  groq: {
    name:     'Groq',
    baseUrl:  'https://api.groq.com/openai/v1/chat/completions',
    apiKey:   process.env.GROQ_API_KEY,
    models: {
      fast:    'llama-3.3-70b-versatile',    // Best free model
      small:   'llama-3.1-8b-instant',       // Ultra fast, for simple tasks
      vision:  'llama-3.2-90b-vision-preview',
    },
    rateLimit:  { rpm: 30, rpd: 14400 },
    maxTokens:  8192,
    costPer1k:  0,     // Free tier
    strengths:  ['speed', 'research', 'code', 'analysis'],
    getKey: () => 'https://console.groq.com/keys',
  },

  // ─── Google Gemini — 1M context window, great for long docs ──────────────
  gemini: {
    name:     'Gemini',
    baseUrl:  'https://generativelanguage.googleapis.com/v1beta/models',
    apiKey:   process.env.GEMINI_API_KEY,
    models: {
      fast:   'gemini-1.5-flash',      // Free: 1500/day
      pro:    'gemini-1.5-pro',        // Free: 50/day
      flash8: 'gemini-1.5-flash-8b',   // Free: 4000/day (small)
    },
    rateLimit:  { rpm: 15, rpd: 1500 },
    maxTokens:  8192,
    contextWindow: 1_000_000,
    costPer1k:  0,   // Free tier
    strengths:  ['long-context', 'synthesis', 'patents', 'documents'],
    getKey: () => 'https://aistudio.google.com/app/apikey',
  },

  // ─── Together.ai — open source models, cheap ────────────────────────────
  together: {
    name:    'Together.ai',
    baseUrl: 'https://api.together.xyz/v1/chat/completions',
    apiKey:  process.env.TOGETHER_API_KEY,
    models: {
      fast:    'meta-llama/Llama-3.3-70B-Instruct-Turbo',
      code:    'deepseek-ai/DeepSeek-V3',      // Best open-source code model
      small:   'meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo',
      search:  'mistralai/Mixtral-8x7B-Instruct-v0.1',
    },
    rateLimit:  { rpm: 60, rpd: 1000 },
    maxTokens:  8192,
    costPer1k:  0.0008,  // ~$0.0008/1k tokens
    strengths:  ['code', 'research', 'speed', 'variety'],
    getKey: () => 'https://api.together.ai/',
  },

  // ─── Mistral — European, good for patents/legal text ────────────────────
  mistral: {
    name:    'Mistral',
    baseUrl: 'https://api.mistral.ai/v1/chat/completions',
    apiKey:  process.env.MISTRAL_API_KEY,
    models: {
      fast:   'mistral-small-latest',
      pro:    'mistral-large-latest',
      code:   'codestral-latest',      // specialized code model
    },
    rateLimit:  { rpm: 5, rpd: 500 },
    maxTokens:  8192,
    costPer1k:  0.001,   // Small model
    strengths:  ['legal', 'patents', 'european-law', 'code'],
    getKey: () => 'https://console.mistral.ai/api-keys/',
  },

  // ─── Anthropic — reserve for high-stakes synthesis ───────────────────────
  anthropic: {
    name:    'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1/messages',
    apiKey:  process.env.ANTHROPIC_API_KEY,
    models: {
      fast:    'claude-haiku-4-5',      // Cheapest, still great
      pro:     'claude-sonnet-4-5',     // Research agents
      best:    'claude-opus-4-5',       // Final synthesis only
    },
    rateLimit:  { rpm: 50, rpd: 1000 },  // depends on tier
    maxTokens:  8192,
    costPer1k:  0.003,
    strengths:  ['synthesis', 'reasoning', 'strategy', 'daily-brief'],
    getKey: () => 'https://console.anthropic.com/settings/api-keys',
  },
};

// ─── Agent → Provider routing table ──────────────────────────────────────────
//
// Maps each agent type to the best free-tier provider for its task.
// Priority: free first, quality second.

const AGENT_ROUTING = {
  'research-quantum':     { provider: 'groq',      model: 'fast',  reason: 'Fast research iteration, free tier' },
  'research-crypto':      { provider: 'groq',      model: 'fast',  reason: 'Technical depth at speed' },
  'research-hardware':    { provider: 'gemini',    model: 'fast',  reason: 'Long patent docs, large context' },
  'research-language':    { provider: 'together',  model: 'code',  reason: 'DeepSeek best for PL theory + code' },
  'research-optical':     { provider: 'groq',      model: 'fast',  reason: 'Fast, good physics reasoning' },
  'research-distributed': { provider: 'groq',      model: 'fast',  reason: 'Fast technical research' },
  'research-patent':      { provider: 'gemini',    model: 'fast',  reason: 'Long document context for prior art' },
  'research-market':      { provider: 'groq',      model: 'fast',  reason: 'Fast market analysis' },
  'pattern-synthesis':    { provider: 'gemini',    model: 'pro',   reason: '1M context to read all research' },
  'engineering':          { provider: 'together',  model: 'code',  reason: 'DeepSeek for technical specs' },
  'code-builder':         { provider: 'together',  model: 'code',  reason: 'DeepSeek V3 is best open-source coder' },
  'daily-brief':          { provider: 'anthropic', model: 'pro',   reason: 'Quality synthesis for John' },
  'manager':              { provider: 'anthropic', model: 'best',  reason: 'Strategic direction requires best model' },
};

module.exports = { PROVIDERS, AGENT_ROUTING };
