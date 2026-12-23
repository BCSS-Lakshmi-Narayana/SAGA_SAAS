/**
 * analysisTranslation.js — what the analysis LLM passes read.
 *
 * The 7B model reads Indian-language text poorly: a Telugu headline praising the
 * client's leader came back `unrelated`, a scam story about the client `neutral`.
 * Given the same text in English it reads it correctly. So text written in one of
 * THIS TENANT'S own monitored languages (state_config.monitoring_languages, owned by
 * Super Admin) is translated to English before the LLM passes, with the same free
 * translation service the Translate buttons use — no extra AI key.
 *
 * Tenant-driven, nothing hardcoded:
 *   - the language list is the tenant's (tenantLanguageService);
 *   - a script the tenant does not monitor is left as it is;
 *   - English / Latin-script text is never sent.
 *
 * Off unless ANALYSIS_TRANSLATE_ENABLED=true. Any failure (timeout, cooldown, empty
 * answer) returns the original text: translation can improve a verdict, never block one.
 */
const translationService = require('./translationService');
const { resolveTenantLanguages, detectScriptLanguage, UNKNOWN_CODE } = require('./tenantLanguageService');

const MAX_CHARS = Number(process.env.ANALYSIS_TRANSLATE_MAX_CHARS || 4000);

const enabled = () => String(process.env.ANALYSIS_TRANSLATE_ENABLED || '').toLowerCase() === 'true';

/**
 * @returns {Promise<{ text: string, translated: boolean, language: string }>}
 *   `text` is what the LLM passes should read; `language` the detected source code.
 */
const prepareAnalysisText = async (text, tenantId, deps = {}) => {
  const original = String(text || '');
  const none = { text: original, translated: false, language: '' };
  if (!enabled() || !tenantId || !original.trim()) return none;

  const languages = deps.resolveTenantLanguages || resolveTenantLanguages;
  const translate = deps.translate || ((t, to, from) => translationService.translate(t, to, from));

  let codes;
  try {
    ({ codes } = await languages(tenantId));
  } catch (_) {
    return none;
  }
  const language = detectScriptLanguage(original, codes || []);
  // '' = no Indic/Arabic script (English or romanised); UNKNOWN = a script this
  // tenant does not monitor. Neither is translated.
  if (!language || language === UNKNOWN_CODE || language === 'en') return { ...none, language };

  try {
    const source = original.slice(0, MAX_CHARS);
    const english = await translate(source, 'en', 'auto');
    if (!english || !String(english).trim()) return { ...none, language };
    // Google Translate sometimes answers with a fragment (a headline ending in
    // ".. - Publisher" came back as only "- Publisher"). A reply under a quarter of
    // the source length is a fragment, not a translation: read the original instead.
    if (String(english).trim().length < source.trim().length * 0.25) return { ...none, language };
    return { text: String(english), translated: true, language };
  } catch (_) {
    return { ...none, language };
  }
};

module.exports = { prepareAnalysisText, enabled };
