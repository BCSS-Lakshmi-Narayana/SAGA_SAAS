const StatesDistricts = require('../models/StatesDistricts');
const Influencer = require('../models/Influencer');

/**
 * Location suggestions for the influencer Location autocomplete — shared by the
 * super-admin roster form and the creator portal profile form so both panels
 * offer exactly the same list.
 *
 * Built from every "District, State" pair plus the bare state names in the
 * pre-seeded states_districts reference collection, merged with any location
 * already saved on an influencer (so values typed before this list existed stay
 * selectable rather than looking invalid).
 */
const listLocationSuggestions = async () => {
  const [states, saved] = await Promise.all([
    StatesDistricts.find({}).sort({ stateName: 1 }).lean(),
    Influencer.distinct('location'),
  ]);

  const locations = new Set();
  states.forEach((s) => {
    if (!s.stateName) return;
    locations.add(s.stateName);
    (s.districts || []).forEach((d) => {
      if (d?.name) locations.add(`${d.name}, ${s.stateName}`);
    });
  });
  saved.forEach((l) => {
    if (l && String(l).trim()) locations.add(String(l).trim());
  });

  return [...locations].sort((a, b) => a.localeCompare(b));
};

module.exports = { listLocationSuggestions };
