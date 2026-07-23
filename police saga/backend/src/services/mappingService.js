const fs = require('fs');
const path = require('path');
const PolicyMapping = require('../models/PolicyMapping');

/**
 * Deterministic Mapping Engine
 * Resolves legal sections and platform policies based on category.
 * Now dynamic: Fetches from MongoDB (cached).
 */
class MappingService {
    constructor() {
        // Tenant-scoped cache: tenant_id -> [category_mappings]. Each police tenant
        // owns its own set of policy/section mappings; nothing is shared across tenants.
        this.byTenant = new Map();
        this.isLoaded = false;
        this.loadFailed = false;          // true only when the DB was never reachable
        this.fallbackCategories = [];     // global file fallback, used ONLY if DB load fails entirely

        // Initial load
        this.loadMappings();

        // Refresh cache every 5 minutes (optional, can be triggered manually too)
        setInterval(() => this.loadMappings(), 5 * 60 * 1000);
    }

    async loadMappings() {
        try {
            const mappings = await PolicyMapping.find({ is_active: true });

            // Group by tenant_id into a per-tenant cache (no cross-tenant mixing).
            const map = new Map();
            for (const m of mappings) {
                const tid = m.tenant_id;
                if (!tid) continue; // skip un-tenanted rows — they'd leak across tenants
                if (!map.has(tid)) map.set(tid, []);
                map.get(tid).push({
                    category_id: m.category_id,
                    definition: m.definition,
                    severity_level: m.severity_level || 'Medium',
                    // Kept so analysis can apply a district's policies only to that
                    // district's content. Empty = tenant-wide policy.
                    districts: m.districts || [],
                    keywords: m.keywords || [],
                    country: 'IN', // Default
                    legal_sections: m.legal_sections,
                    platform_policies: m.platform_policies instanceof Map ?
                        Object.fromEntries(m.platform_policies) : (m.platform_policies || {}) // Handle Mongoose Map
                });
            }

            this.byTenant = map;
            this.isLoaded = true;
            this.loadFailed = false;
            console.log(`[MappingService] Loaded ${mappings.length} category mappings across ${map.size} tenant(s).`);
        } catch (error) {
            console.error('[MappingService] Error loading mapping data from DB:', error.message);
            // Fallback to file only if the DB was never reachable (startup resilience).
            // Keep the previous per-tenant cache if a periodic refresh fails.
            if (!this.isLoaded) {
                this.loadFailed = true;
                this.loadFallbackFile();
            }
        }
    }

    async waitForLoad() {
        if (this.isLoaded) return;
        return new Promise((resolve) => {
            const check = setInterval(() => {
                if (this.isLoaded) {
                    clearInterval(check);
                    resolve();
                }
            }, 100);
        });
    }

    loadFallbackFile() {
        try {
            const dataPath = path.join(__dirname, '../config/mapping_data.json');
            const rawData = fs.readFileSync(dataPath, 'utf8');
            const parsed = JSON.parse(rawData);
            this.fallbackCategories = parsed.category_mappings || [];
            console.log(`[MappingService] Loaded ${this.fallbackCategories.length} fallback categories from file (DB unavailable).`);
            this.isLoaded = true;
        } catch (e) { console.error("Fallback load failed", e.message); }
    }

    /**
     * Return the category mappings for ONE tenant. The global file fallback is only
     * used when the DB was never reachable (startup), never to borrow another tenant's
     * config.
     * @param {string} tenantId
     * @returns {Array} category_mappings for that tenant ([] if none)
     */
    /**
     * @param {string} tenantId
     * @param {string[]} [districts] - when provided, restricts to policies that apply
     *   to those districts: a policy with NO districts is tenant-wide and always
     *   applies; one WITH districts only applies to those. Omit (default) to get
     *   every policy in the tenant — keeps existing callers behaving as before.
     */
    getTenantCategories(tenantId, districts = null) {
        let list = null;
        if (tenantId && this.byTenant.has(tenantId)) list = this.byTenant.get(tenantId);
        else if (this.loadFailed) list = this.fallbackCategories; // DB-down startup resilience only
        else {
            if (!tenantId) console.warn('[MappingService] getTenantCategories called without tenantId — returning empty (no cross-tenant fallback).');
            return [];
        }

        const wanted = Array.isArray(districts) ? districts.filter(Boolean) : null;
        if (!wanted || wanted.length === 0) return list;

        return list.filter((m) => {
            const md = Array.isArray(m.districts) ? m.districts.filter(Boolean) : [];
            if (md.length === 0) return true; // tenant-wide policy
            return md.some((d) => wanted.includes(d));
        });
    }

    // Method to force refresh (e.g., after Admin API update). Reloads every tenant.
    async forceRefresh() {
        console.log("[MappingService] Force refreshing mappings...");
        await this.loadMappings();
    }

    /**
     * Resolve legal and policy violations for a given category, scoped to a tenant.
     * @param {string} category - The detected category (e.g., "Hate_Speech")
     * @param {string} text - The input text to extract keywords from.
     * @param {string} platform - The source platform (e.g., "x", "youtube")
     * @param {string} country - The target country (default: "IN")
     * @param {string} tenantId - The tenant whose mappings to use (REQUIRED for isolation)
     * @returns {object} { legal_sections: [], platform_policies: [], triggered_keywords: [] }
     */
    resolveMapping(category, text, platform = 'x', country = 'IN', tenantId = null, districts = null) {
        const platformKey = platform.toLowerCase();

        // Find mapping for category and country WITHIN this tenant's mappings only,
        // further restricted to the content's district(s) when provided.
        const categories = this.getTenantCategories(tenantId, districts);
        const mapping = categories.find(
            m => m.category_id === category && m.country === country
        );

        const result = {
            legal_sections: [],
            platform_policies: [],
            triggered_keywords: []
        };

        if (mapping) {
            result.legal_sections = (mapping.legal_sections || []).map(s => ({
                act: country === 'IN' ? 'BNS 2023' : 'International Law',
                section: s.code,
                description: s.title
            }));

            // Handle both Map object and plain object in case of different load states
            const policiesMap = mapping.platform_policies;
            const policies = policiesMap[platformKey] || [];

            result.platform_policies = policies.map(p => ({
                policy_id: p.id,
                policy_name: p.name,
                platform: platformKey
            }));
        } else {
            console.warn(`[MappingService] No mapping found for category: ${category} (tenant: ${tenantId || 'none'}, country: ${country})`);
        }

        // Always extract keywords for explainability, regardless of mapping
        result.triggered_keywords = this.extractKeywords(text);

        return result;
    }

    extractKeywords(text) {
        if (!text) return [];
        const text_norm = text.toLowerCase();
        const keywords_found = new Set();

        const KR_MAP = {
            "violence": ["kill", "murder", "attack", "wipe out", "revolt", "overthrow", "weapons", "terrorism", "extremist", "bomb", "explode", "sovereignty", "integrity", "చంపేస్తా", "దాడి", "मारो", "बम"],
            "sexual": ["rape", "sex", "modesty", "nudity", "porn", "బలాత్కారం", "బలాత్కరించు", "बलात्कार"],
            "hate": ["scum", "drive them out", "dehumanizing", "hateful conduct", "promoting enmity", "తరిమేస్తాం", "నికృష్ట", "కుక్కలు", "भगाओ", "नीच"],
            "harassment": ["idiot", "stupid", "moron", "useless", "shut up", "అవినీతి", "దొంగ", "बेवकूफ", "चोर"],
            "religious": ["religion", "god", "mulla", "temple", "mosque", "church", "prophet", "idol", "blasphemy", "దేవుడు", "గుడి", "మసీదు", "చర్చి", "धर्म", "भगवान", "मंदिर"],
            "communal": ["hindu", "muslim", "christian", "dalit", "brahmin", "caste", "minority", "majority", "కులం", "హిందూ", "ముస్లిం", "जाతి", "हिंदू", "मुस्लिम"],
            "privacy": ["address", "phone number", "aadhaar", "ssn", "passport", "చిరునామా", "ఫోన్ నంబర్", "आधार", "पता"],
            "civic": ["election", "vote", "voter card", "evm", "rigging", "misinformation", "ఓటు", "ఎన్నికలు", "चुनाव", "वोट"]
        };

        for (const cat in KR_MAP) {
            for (const kw of KR_MAP[cat]) {
                if (text_norm.includes(kw.toLowerCase())) {
                    keywords_found.add(kw);
                }
            }
        }
        return Array.from(keywords_found).sort();
    }
}

module.exports = new MappingService();
