# Agent Network — Free API Key Setup

Get these keys once. Agents run forever on free tiers.

---

## 1. Groq — FASTEST, Completely Free
**14,400 requests/day. No credit card. Best for research agents.**

1. Go to: https://console.groq.com/keys
2. Sign up with Google (instant)
3. Click "Create API Key"
4. Copy key → starts with `gsk_`

```bash
export GROQ_API_KEY="gsk_..."
```

---

## 2. Google Gemini — 1 Million Token Context, Free
**1,500 requests/day. No credit card for Flash model. Best for long documents.**

1. Go to: https://aistudio.google.com/app/apikey
2. Sign in with Google account
3. Click "Create API Key"
4. Copy key → starts with `AIza`

```bash
export GEMINI_API_KEY="AIza..."
```

---

## 3. Together.ai — Best Open-Source Code Models, $5 Free Credit
**DeepSeek V3 is here — best open-source coder. $5 = ~6,000 research calls.**

1. Go to: https://api.together.ai/
2. Sign up with Google
3. Go to Settings → API Keys → Create
4. Copy key → starts with `together_`
5. Free $5 credit auto-applied

```bash
export TOGETHER_API_KEY="together_..."
```

---

## 4. Mistral — European AI, Good for Legal/Patent Text
**Free tier: 500 requests/day on small model.**

1. Go to: https://console.mistral.ai/api-keys/
2. Sign up (email or Google)
3. Create API key
4. Copy key → starts with `...`

```bash
export MISTRAL_API_KEY="..."
```

---

## 5. Perplexity — Real-Time Web Search for Agents
**Only paid one (~$5/month) but gives agents LIVE internet access.**
Lets patent agents search USPTO live, hardware agents check prices, market agents read news.

1. Go to: https://www.perplexity.ai/settings/api
2. Add payment method ($5/mo plan)
3. Generate API key
4. Copy key → starts with `pplx-`

```bash
export PERPLEXITY_API_KEY="pplx-..."
```

---

## 6. Anthropic — Reserve for Daily Brief + Manager Only
**Already have this. Don't burn it on research — save it for synthesis.**

```bash
export ANTHROPIC_API_KEY="sk-ant-..."
```

---

## Activate All Keys at Once

Add to `~/.zprofile` (permanent):

```bash
# HolyAxiom Agent Network — AI Provider Keys
export GROQ_API_KEY="gsk_..."
export GEMINI_API_KEY="AIza..."
export TOGETHER_API_KEY="together_..."
export MISTRAL_API_KEY="..."
export PERPLEXITY_API_KEY="pplx-..."
export ANTHROPIC_API_KEY="sk-ant-api03-qdec..."
```

Then run:
```bash
source ~/.zprofile
```

---

## Verify Everything Is Working

```bash
cd /Users/jc/Documents/ProofLens
node agent-network/run-agents.js --check
```

Expected output:
```
✓ groq         [FREE]
✓ gemini       [FREE]
✓ together     [FREE]
✓ mistral      [FREE]
✓ perplexity
✓ anthropic
```

---

## Run the Full Agent Network

```bash
# All 10 research agents + engineering + code + daily brief
node agent-network/run-agents.js

# Specific agents only
node agent-network/run-agents.js --agents=hardware,language,patent

# Daily brief only (reads today's completed outputs)
node agent-network/run-agents.js --brief
```

---

## What Each Provider Handles

| Agent | Provider | Why |
|-------|----------|-----|
| Quantum physics | Groq (free) | Fast technical research |
| Cryptography | Groq (free) | Fast technical research |
| Hardware security | Gemini (free) | Long patent/datasheet docs |
| Language theory | Together/DeepSeek (free) | Best open-source for PL theory |
| Optical sensing | Groq (free) | Fast physics reasoning |
| Distributed systems | Groq (free) | Fast technical research |
| Patent/IP | Gemini (free) | Long document context |
| Market research | Groq (free) | Fast analysis |
| Engineering specs | Together/DeepSeek (free) | Best open-source for tech specs |
| Code builder | Together/DeepSeek (free) | Best open-source coder |
| Daily brief | Anthropic (paid) | Quality synthesis for John |
| Manager | Anthropic (paid) | Strategic direction |

**Daily Anthropic usage: 2 calls/day (brief + manager)**
**Everything else: free**

---

## Cost Breakdown

| Provider | Monthly Cost | Calls/Day | Notes |
|----------|-------------|-----------|-------|
| Groq | $0 | 14,400 | Free forever |
| Gemini | $0 | 1,500 | Free forever |
| Together | ~$2 | unlimited | DeepSeek at $0.0003/1k tokens |
| Mistral | $0 | 500 | Free tier |
| Perplexity | $5 | 300 | Web search capability |
| Anthropic | ~$3 | 2 brief calls | Brief + manager only |
| **Total** | **~$10/mo** | **16,000+** | |

---

## About "Quad Console"

Claude Code itself can spawn sub-agents using the `Agent` tool — this is already
wired into the Claude Code harness you're running. For large parallel tasks, Claude
Code can run multiple agents simultaneously in separate worktrees.

For even more parallelism, the Anthropic Console (console.anthropic.com) has a
Workbench for manual prompt testing, but the real token space is in the API plan.
The multi-provider system above effectively gives you 10x more AI capacity by
distributing load across free providers.
