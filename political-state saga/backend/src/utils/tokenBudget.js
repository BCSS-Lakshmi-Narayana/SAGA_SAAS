/**
 * tokenBudget — keep a prompt inside the model's context window.
 *
 * WHY THIS EXISTS
 * ───────────────────────────────────────────────────────────────────
 * Ollama does NOT error when a prompt exceeds `num_ctx`. It silently drops the
 * OLDEST tokens — here the head of the prompt, which is where the category
 * list and the instructions live. The model then answers a question it was
 * never fully asked, and nothing in the logs says so.
 *
 * The shared Ollama host keeps its model resident at a fixed `num_ctx`, and the
 * analysis paths deliberately never set `num_ctx` themselves: asking for a
 * different one forces a model reload for every other team on that host. So the
 * resident context is the real budget and it has to be divided deliberately:
 *
 *   instructions + category definitions   ~2,650 tokens (grows with the mappings)
 *   reserved for the answer                  300 tokens  ← MAX_OUTPUT_TOKENS
 *   post text                                900 tokens  ← TEXT_TOKEN_BUDGET
 *
 * WHY NOT A CHARACTER CAP
 * ───────────────────────────────────────────────────────────────────
 * A character cap cannot do this job. Measured with `prompt_eval_count`, 2,000
 * characters of English is ~500 tokens, while the same length of Indic script
 * (Telugu, Devanagari, Kannada) approaches 2,000 — roughly 2 tokens per
 * character against English's 0.25. One cap is therefore either wasteful or
 * destructive depending on the script, which is why the estimator below charges
 * non-Latin characters at their real rate.
 *
 * In the normal path non-English text is pre-translated before classification,
 * so this matters most when that translation fails — exactly when a silent
 * truncation would be hardest to notice.
 */

/** Tokens of post text a classification prompt may spend. */
const TEXT_TOKEN_BUDGET = parseInt(process.env.CATEGORIZE_TEXT_TOKEN_BUDGET || '900', 10);

/**
 * Tokens reserved for the answer. 300 because the JSON these prompts ask for
 * measures 108–135 output tokens; a larger reservation is taken straight out of
 * the text budget for nothing.
 */
const MAX_OUTPUT_TOKENS = parseInt(process.env.CATEGORIZE_MAX_TOKENS || '300', 10);

/** Tokens of post text the political/stance prompt may spend. */
const SENTIMENT_TEXT_TOKEN_BUDGET = parseInt(
  process.env.SENTIMENT_TEXT_TOKEN_BUDGET || '900',
  10,
);

/**
 * Rough token count. Deliberately PESSIMISTIC — over-estimating costs a few
 * truncated characters, under-estimating costs the head of the prompt.
 *
 * The Latin block is U+0000–U+024F, which deliberately includes whitespace:
 * newlines and tabs are plentiful in article text, and charging them at the
 * non-Latin rate would over-truncate every long post for no reason.
 */
const estimateTokens = (s) => {
  const str = String(s == null ? '' : s);
  const nonLatin = (str.match(/[^\u0000-ɏ]/gu) || []).length;
  return Math.ceil(nonLatin * 2 + (str.length - nonLatin) / 3.5);
};

/**
 * Longest prefix of `text` that fits `budget` tokens, cut on a word boundary
 * when one is close enough to the limit to be worth preferring.
 */
const fitToTokenBudget = (text, budget) => {
  const str = String(text == null ? '' : text);
  const cap = Number(budget);
  if (!Number.isFinite(cap) || cap <= 0) return '';
  if (estimateTokens(str) <= cap) return str;

  // Binary search the longest prefix that fits. estimateTokens is monotonic in
  // length, so the predicate is well behaved.
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateTokens(str.slice(0, mid)) <= cap) lo = mid; else hi = mid - 1;
  }

  let cut = str.slice(0, lo);
  const lastSpace = cut.lastIndexOf(' ');
  // Only back up to a space when it costs less than a fifth of what we kept;
  // otherwise a long unspaced run (a URL, or any script that does not use
  // spaces) would be thrown away almost entirely.
  if (lastSpace > lo * 0.8) cut = cut.slice(0, lastSpace);
  // Slicing by code unit can land between the halves of a surrogate pair; drop
  // the orphaned lead rather than send a broken character to the model.
  return cut.replace(/[\uD800-\uDBFF]$/, '');
};

/**
 * Fit `text` and say whether anything was dropped, so the caller can log a
 * truncation instead of it passing unnoticed.
 *
 * @returns {{text: string, truncated: boolean, originalTokens: number, keptTokens: number, budget: number}}
 */
const fitWithReport = (text, budget) => {
  const str = String(text == null ? '' : text);
  const fitted = fitToTokenBudget(str, budget);
  return {
    text: fitted,
    truncated: fitted.length < str.length,
    originalTokens: estimateTokens(str),
    keptTokens: estimateTokens(fitted),
    budget: Number(budget),
  };
};

module.exports = {
  TEXT_TOKEN_BUDGET,
  MAX_OUTPUT_TOKENS,
  SENTIMENT_TEXT_TOKEN_BUDGET,
  estimateTokens,
  fitToTokenBudget,
  fitWithReport,
};
