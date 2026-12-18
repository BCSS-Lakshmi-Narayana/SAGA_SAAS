/**
 * Default content categories every tenant starts with: the definition the model
 * reads for each category, and its severity. Legal sections and platform policies
 * for the same ids are in mapping_data.json. Ported from the JSP app's
 * scripts/seed_policy_mappings.js; mappingService seeds a tenant from these the
 * first time it has none.
 */
const CATEGORY_META = {
  Communal_Violence: {
    definition: 'Promotes or supports physical violence, riots or destruction between religious or communal groups.',
    severity_level: 'High',
  },
  Hate_Speech: {
    definition: 'Insults, dehumanises or promotes hatred against a protected group (religion, caste, community, ethnicity, nationality, etc.) without a physical threat.',
    severity_level: 'High',
  },
  Hate_Speech_Threat: {
    definition: 'Hate speech with a direct or implied physical threat against a protected group.',
    severity_level: 'High',
  },
  Hate_Speech_Threat_Extremist: {
    definition: 'Hate or violent content supporting extremist, terrorist or organised violent ideology.',
    severity_level: 'High',
  },
  Harassment: {
    definition: 'Targeted hostile or intimidating behaviour against a specific person.',
    severity_level: 'Medium',
  },
  Abusive: {
    definition: 'Personal insults, profanity or degrading remarks about a person or people (including vulgar family or sexualised slurs in any language), without threats and without protected-group targeting.',
    severity_level: 'High',
  },
  Sexual_Harassment: {
    definition: 'Unwelcome sexual remarks or sexualised targeting.',
    severity_level: 'High',
  },
  Sexual_Violence: {
    definition: 'Threats or support of rape or sexual assault.',
    severity_level: 'High',
  },
  Sexual: {
    definition: 'Sexual references without targeting or coercion.',
    severity_level: 'Medium',
  },
  threat: {
    definition: 'Direct threat of physical harm against a person or group (not identity-based).',
    severity_level: 'High',
  },
  threat_incitement: {
    definition: 'Urging or mobilising others to commit violence.',
    severity_level: 'High',
  },
  Misinformation: {
    definition: 'False or misleading claims likely to cause public harm, panic or prejudice to national integration.',
    severity_level: 'Medium',
  },
  Communal_Content: {
    definition: 'Communal or religious references that are flagged for review but carry no specific legal section or platform policy by default.',
    severity_level: 'Low',
  },
  Normal: {
    definition: 'News, complaints, political messaging, slogans, lyrics, praise, opinions or neutral discussion without abuse, threats, hate, sexual targeting or misinformation.',
    severity_level: 'Low',
  },
};

module.exports = { CATEGORY_META };
