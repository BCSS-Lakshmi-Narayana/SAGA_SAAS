/**
 * PoliticalEntity — one tenant's political roster, as DATA.
 *
 * WHY THIS COLLECTION EXISTS
 * ──────────────────────────
 * In the Karnataka clone this was 1,277 lines of JavaScript across config/politicalData.js
 * and config/politicalEntities.js, imported at module scope. Starting a new clone meant
 * rewriting both files, re-deriving every alignment by hand, and redeploying — and the
 * clone's own header warns "⚠ ALIGNMENT IS STATE-SPECIFIC. Never copy an alignment table
 * between deployments."
 *
 * Here that whole universe is rows in a per-tenant collection, set at onboarding. The
 * stance matrix never changes; only this table does.
 *
 * ONE SHAPE FOR EVERYTHING
 * ────────────────────────
 * Leaders, parties, neutral institutions and government schemes all live here, separated by
 * `type`. They already shared a shape in the clone (`buildLeaderEntity` and the party /
 * institution / scheme blocks all produced the same object), so splitting them into four
 * collections would mean four alias indexes and four lookups per post.
 *
 *   person      — the CM, ministers, MLAs, MPs, opposition leaders
 *   party       — INC, BJP, JDS …
 *   institution — state police, Election Commission, High Court. `alignment: 'neutral'` so
 *                 attacking them is neither pro- nor anti-client.
 *   scheme      — flagship scheme names, so praising a scheme credits the ruling party
 *
 * THE FIELD THAT MATTERS MOST IS `aliases`
 * ────────────────────────────────────────
 * 143 entities carried 769 aliases in the clone. Native script is where the coverage is:
 * posts are written in Kannada / Telugu / Hindi and the extractor hands back English, so an
 * entity with no native-script alias is invisible to the Stage 2 pre-scan. Empty aliases
 * are not an error the pipeline reports — they are a leader nobody is monitoring.
 */
const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const tenantModel = require('./tenantModel');
const { PRIORITY } = require('../config/rosterPriority');

const handleSchema = new mongoose.Schema({
  platform: { type: String, enum: ['x', 'instagram', 'facebook', 'youtube', 'telegram', 'other'], default: 'x' },
  handle: { type: String, required: true },
  /**
   * Verification state. The clone's roster header is the rule to keep:
   * "Empty is better than guessed — a wrong handle silently mis-attributes every post
   * from it." An unverified handle is therefore stored as `unverified`, never dropped
   * silently and never promoted by default.
   */
  status: { type: String, enum: ['verified', 'unverified', 'disputed', 'inactive'], default: 'unverified' },
  /** How it was verified: a blue tick, an official site, a press release. Free text. */
  evidence: { type: String, default: '' },
}, { _id: false });

const politicalEntitySchema = new mongoose.Schema({
  id: { type: String, default: uuidv4, unique: true },

  tenant_id: { type: String, required: true, index: true },

  /**
   * Stable slug used by the engine and by stance verdicts ('dk-shivakumar'). The alias index
   * and `resolveEntityKey` both key on this, and stored verdicts reference it, so changing a
   * key orphans history — rename `canonical` instead.
   */
  key: { type: String, required: true },

  /** Display name. Also indexed as an alias automatically — see aliasIndex.buildAliasIndex. */
  canonical: { type: String, required: true },

  type: { type: String, enum: ['person', 'party', 'institution', 'scheme'], default: 'person' },

  /**
   * Which camp, FROM THIS TENANT'S POINT OF VIEW. The single most consequential field in the
   * whole port: the stance matrix reads nothing else to decide pro vs anti.
   *
   * ⚠ Re-derive per tenant. Never copy from another tenant.
   */
  alignment: { type: String, enum: ['ally', 'opposition', 'neutral'], required: true },

  /** Dated, so a defection is an event rather than an overwrite (risk R24). */
  alignment_changed_at: { type: Date, default: null },
  alignment_previous: { type: String, enum: ['ally', 'opposition', 'neutral', null], default: null },

  priority: { type: Number, default: PRIORITY.OTHER },

  scope: { type: String, enum: ['state', 'national', 'district'], default: 'state' },

  /** Party CODE, lowercase ('inc', 'bjp'). Matched against ally/opposition_party_codes. */
  party: { type: String, default: null },

  /** For independents: the camp follows this, not `party` — see independent_ally_regex. */
  alliance: { type: String, default: null },

  role: { type: String, default: null },
  portfolios: [String],
  constituency: { type: String, default: null },
  district: { type: String, default: null },

  /* ── Per-seat operational profile (tracker T3.1) ─────────────────────────────
   * The clone keeps these in a separate MlaProfileSettings collection keyed by
   * constituency. They live here instead, and deliberately: that collection also
   * holds display_name, party, monitored_handles and custom_keywords, every one of
   * which this row already owns. Two documents holding one person's name, party
   * and handles is the drift RULE A exists to prevent — and the stance engine
   * reads THIS row, so a divergent copy would be the one nobody notices is wrong.
   *
   * Only the fields nothing else holds are added. Per-seat keywords are NOT here:
   * Keyword already carries `constituency` / `is_party_wide` / `owner_user_id`
   * (T5.4), and that is where a seat's keywords belong.
   *
   * None of these feed the stance pipeline. They are contact and routing details
   * for the people running the tenant, which is why a wrong value here cannot
   * change a verdict.
   */
  contact_email: { type: String, default: null, trim: true, lowercase: true },
  contact_phone: { type: String, default: null, trim: true },
  /** Free-form, admin-visible only. */
  notes: { type: String, default: '' },
  /** Grievance categories this seat's team wants surfaced first. */
  priority_categories: { type: [String], default: [] },
  /** Where this seat's escalations are forwarded — emails or User ids. */
  escalation_to: { type: [String], default: [] },

  /** Includes native script. The highest-leverage field in the collection. */
  aliases: [String],

  handles: [handleSchema],

  /**
   * TARGET UNIVERSE — who "is this for or against us?" is actually measured against.
   * In the clone these were two hardcoded constants (PRIMARY_TARGET_KEY = 'dk-shivakumar',
   * SECONDARY_TARGET_KEY = 'siddaramaiah'). Exactly one row per tenant may be primary; the
   * validation gate enforces that.
   */
  is_primary_target: { type: Boolean, default: false },
  is_secondary_target: { type: Boolean, default: false },

  /**
   * true = generated from election results rather than curated by a human (tracker D10).
   * These are the rows nobody has checked, so the roster UI must show them differently and
   * the validation gate holds them to a lower alias bar than curated leaders.
   */
  derived: { type: Boolean, default: false },

  /** How the row got here, for auditing an onboarding import. */
  source: { type: String, enum: ['template', 'csv_import', 'manual', 'election_results'], default: 'manual' },

  active: { type: Boolean, default: true },

  created_at: { type: Date, default: Date.now },
  updated_at: { type: Date, default: Date.now },
});

/**
 * One row per key per tenant. Scoped to tenant_id rather than global: two tenants in the
 * same state legitimately both carry 'dk-shivakumar', on opposite sides.
 */
politicalEntitySchema.index({ tenant_id: 1, key: 1 }, { unique: true });
// The engine's load query: every active row for a tenant, highest priority first.
politicalEntitySchema.index({ tenant_id: 1, active: 1, priority: -1 });
// Alias lookups and roster screens.
politicalEntitySchema.index({ tenant_id: 1, aliases: 1 });
politicalEntitySchema.index({ tenant_id: 1, alignment: 1, type: 1 });
// "Who is the target?" — asked on every engine build.
politicalEntitySchema.index({ tenant_id: 1, is_primary_target: 1 }, { sparse: true });
// Roster screens filter derived vs curated.
politicalEntitySchema.index({ tenant_id: 1, derived: 1, constituency: 1 });

politicalEntitySchema.pre('save', function stampUpdatedAt(next) {
  this.updated_at = new Date();
  // A camp change is the one edit that must leave a trail, because it silently rewrites the
  // meaning of every future verdict about this entity.
  if (this.isModified('alignment') && !this.isNew) {
    this.alignment_changed_at = new Date();
  }
  next();
});

/**
 * EXPORT IS THE PROXY, AND ONLY THE PROXY.
 *
 * Do not add `module.exports.ANYTHING = …` here. tenantModel returns a Proxy whose `set`
 * trap resolves the model against the tenant in AsyncLocalStorage, and this file is
 * required at startup with no tenant in scope — so in per-tenant mode the assignment
 * throws "[tenantModel] PoliticalEntity was used outside a tenant context" and takes the
 * whole boot down with it.
 *
 * PRIORITY lives in config/rosterPriority.js; the schema is reachable as
 * `PoliticalEntity.schema` (tenantModel special-cases that key without resolving a model).
 */
module.exports = tenantModel('PoliticalEntity', politicalEntitySchema);
