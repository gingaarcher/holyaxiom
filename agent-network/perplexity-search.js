/**
 * ProofLens / HolyAxiom — Perplexity Web Search Integration
 *
 * Gives research agents access to real-time web search.
 * Perplexity's API returns AI answers WITH citations from the live web.
 *
 * Use cases:
 *   - Patent prior art searches (live USPTO / Google Patents)
 *   - Latest hardware pricing and availability
 *   - Recent legal cases involving digital evidence
 *   - Current competitor landscape
 *   - Breaking news in relevant domains
 *
 * Pricing: ~$5/month for 5 req/min on sonar-pro (way cheaper than GPT-4 browsing)
 * API key: https://www.perplexity.ai/settings/api
 *
 * Usage:
 *   const { search } = require('./perplexity-search');
 *   const result = await search('HolyAxiom prior art cryptographic timestamping');
 */

const https = require('https');

const PERPLEXITY_KEY = process.env.PERPLEXITY_API_KEY;

/**
 * Search the live web via Perplexity Sonar.
 * Returns { answer, citations, raw }
 */
async function search(query, opts = {}) {
  if (!PERPLEXITY_KEY) {
    throw new Error('Set PERPLEXITY_API_KEY — get it at https://www.perplexity.ai/settings/api');
  }

  const model = opts.model || 'sonar-pro';   // sonar = fast, sonar-pro = deeper

  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model,
      messages: [
        {
          role: 'system',
          content: opts.system || `You are a precise research assistant.
Provide accurate, cited information. Focus on technical depth and specificity.
Always include source URLs in your response.`,
        },
        { role: 'user', content: query },
      ],
      max_tokens:          opts.maxTokens || 2048,
      temperature:         opts.temperature || 0.2,
      return_citations:    true,
      return_related_questions: false,
      search_recency_filter: opts.recency || 'month',  // 'hour'|'day'|'week'|'month'|'year'
    });

    const req = https.request({
      hostname: 'api.perplexity.ai',
      path:     '/chat/completions',
      method:   'POST',
      headers: {
        'Content-Type':   'application/json',
        'Authorization':  `Bearer ${PERPLEXITY_KEY}`,
        'Content-Length': Buffer.byteLength(body),
      },
    }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json.error) return reject(new Error(`Perplexity: ${json.error.message}`));

          const answer    = json.choices?.[0]?.message?.content || '';
          const citations = json.citations || [];

          resolve({ answer, citations, raw: json });
        } catch(e) { reject(e); }
      });
    });

    req.on('error', reject);
    req.setTimeout(30000, () => { req.destroy(); reject(new Error('Perplexity timeout')); });
    req.write(body);
    req.end();
  });
}

/**
 * Research-specific search helpers
 */
const research = {

  // Patent prior art search
  async priorArt(invention) {
    return search(
      `Patent prior art search: "${invention}". Find existing patents, academic papers, and commercial products that overlap. Include patent numbers and filing dates.`,
      { recency: 'year', model: 'sonar-pro' }
    );
  },

  // Hardware pricing lookup
  async hardwarePricing(partNumber) {
    return search(
      `Current pricing and availability for ${partNumber}. Include Digi-Key, Mouser, and direct vendor pricing. Include any supply chain constraints.`,
      { recency: 'week', model: 'sonar' }
    );
  },

  // Legal case research
  async legalCases(topic) {
    return search(
      `Recent legal cases (2022-2024) involving ${topic}. Include case names, courts, outcomes, and relevance to digital evidence standards.`,
      { recency: 'year', model: 'sonar-pro' }
    );
  },

  // Competitor intelligence
  async competitors(market) {
    return search(
      `Current companies and products in the ${market} market. Include funding status, technology stack, pricing, and market position. Focus on the last 12 months.`,
      { recency: 'month', model: 'sonar-pro' }
    );
  },

  // Academic papers
  async papers(topic) {
    return search(
      `Recent academic papers (2022-2025) on ${topic}. Include arXiv, IEEE, ACM sources. Summarize key findings relevant to cryptographic proof systems.`,
      { recency: 'year', model: 'sonar-pro' }
    );
  },
};

/**
 * Web-search augmented agent call
 * First searches, then uses the result to augment the agent's context
 */
async function searchAugmentedAgent(searchQuery, agentPrompt, aiClient, agentType) {
  let searchContext = '';

  try {
    console.log(`    🔍 Searching: "${searchQuery.slice(0, 60)}..."`);
    const { answer, citations } = await search(searchQuery);
    const citationList = citations.slice(0, 5).map((c, i) => `[${i+1}] ${c}`).join('\n');
    searchContext = `\n\n## Live Web Research Results\n${answer}\n\n### Sources\n${citationList}\n\n---\n\n`;
  } catch(e) {
    console.warn(`    ⚠ Search failed (${e.message}), running without web context`);
  }

  return aiClient.completeForAgent(agentType, agentPrompt.system, searchContext + agentPrompt.user);
}

module.exports = { search, research, searchAugmentedAgent };
