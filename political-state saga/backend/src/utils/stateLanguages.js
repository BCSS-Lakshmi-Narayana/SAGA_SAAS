// Default monitoring languages for a new tenant, from its state.
//
// Used only at onboarding, when the operator has not picked languages: English
// plus the state's principal language, limited to the scripts the analysis
// pipeline can detect (tenantLanguageService.detectScriptLanguage). Editable
// afterwards in Super Admin → Config. A state not listed gets English only.
const STATE_LANGUAGE = {
  'andhra pradesh': 'te', telangana: 'te', karnataka: 'kn', 'tamil nadu': 'ta',
  puducherry: 'ta', kerala: 'ml', maharashtra: 'mr', goa: 'mr', gujarat: 'gu',
  'west bengal': 'bn', tripura: 'bn', odisha: 'or', orissa: 'or', punjab: 'pa',
  'uttar pradesh': 'hi', bihar: 'hi', 'madhya pradesh': 'hi', rajasthan: 'hi',
  haryana: 'hi', chhattisgarh: 'hi', jharkhand: 'hi', uttarakhand: 'hi', uttarkhand: 'hi',
  'himachal pradesh': 'hi', delhi: 'hi', 'nct of delhi': 'hi', chandigarh: 'hi',
  'jammu and kashmir': 'ur', 'jammu kashmir': 'ur',
};

const normState = (s) => String(s || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

const defaultLanguagesForState = (state) => {
  const lang = STATE_LANGUAGE[normState(state)];
  return lang ? ['en', lang] : ['en'];
};

module.exports = { defaultLanguagesForState, STATE_LANGUAGE };
