const mongoose = require('mongoose');

// Reference data for the Tenant Onboarding form: India states/UTs and their
// districts, used to drive the State select + District multi-select pickers.
// Lives in the pre-seeded `states_districts` collection in the main Super Admin DB.
const statesDistrictsSchema = new mongoose.Schema(
  {
    _id: { type: String },
    stateName: { type: String, required: true },
    districts: { type: [{ code: String, name: String, _id: false }], default: [] },
  },
  { collection: 'states_districts', strict: false }
);

module.exports = mongoose.model('StatesDistricts', statesDistrictsSchema);
