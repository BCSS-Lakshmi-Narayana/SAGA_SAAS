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
        // Policy mappings live in each tenant's own database, so one global cache
        // would serve whichever tenant happened to load first. The cache is keyed
        // by tenant instead, and `mappingData` below resolves to the entry for
        // whoever is in scope.
        this.byTenant = new Map();
        this.fallbackData = { category_mappings: [] };
        this.isLoaded = false;

        // File-based defaults only — no database read at require time, which
        // happens at boot with no tenant in scope.
        this.loadFallbackFile();

        // Drop the cache every 5 minutes; the next caller reloads its own
        // tenant's mappings lazily. Invalidating beats refreshing here: it needs
        // no tenant enumeration and no timer that can throw.
        // unref'd so a CLI script that requires this service can still exit.
        setInterval(() => this.byTenant.clear(), 5 * 60 * 1000).unref?.();
    }

    /** Cache key for the tenant in scope; background work with none shares one entry. */
    cacheKey() {
        const { getTenantId } = require('../config/tenantContext');
        return getTenantId() || '__default__';
    }

    /** The mappings for the tenant in scope. Kept as a property so existing
     *  callers (llmService reads `mappingService.mappingData`) work unchanged. */
    get mappingData() {
        return this.byTenant.get(this.cacheKey()) || this.fallbackData;
    }

    /** Load this tenant's mappings if they aren't cached yet. */
    async ensureLoaded() {
        if (!this.byTenant.has(this.cacheKey())) await this.loadMappings();
    }

    /**
     * A tenant that has never had categories gets the defaults written into its own
     * database: the 14 ids in mapping_data.json with the definition and severity the
     * model reads (config/policyCategoryMeta). Without this the tenant loaded an empty
     * list and every post was classified with zero categories. Runs only when the
     * tenant has no rows at all, so categories an admin switched off stay off.
     */
    async seedDefaultsIfEmpty() {
        const { getTenantId } = require('../config/tenantContext');
        const tenantId = getTenantId();
        if (!tenantId) return 0;
        if (await PolicyMapping.countDocuments({}) > 0) return 0;

        const { CATEGORY_META } = require('../config/policyCategoryMeta');
        const docs = (this.fallbackData.category_mappings || [])
            .filter((m) => CATEGORY_META[m.category_id])
            .map((m) => ({
                tenant_id: tenantId,
                category_id: m.category_id,
                definition: CATEGORY_META[m.category_id].definition,
                severity_level: CATEGORY_META[m.category_id].severity_level,
                legal_sections: m.legal_sections || [],
                platform_policies: m.platform_policies || {},
                is_active: true,
            }));
        for (const doc of docs) {
            await PolicyMapping.updateOne(
                { tenant_id: tenantId, category_id: doc.category_id },
                { $setOnInsert: doc },
                { upsert: true }
            );
        }
        console.log(`[MappingService] Seeded ${docs.length} default categories for tenant ${tenantId}.`);
        return docs.length;
    }

    async loadMappings() {
        const key = this.cacheKey();
        try {
            await this.seedDefaultsIfEmpty();
            const mappings = await PolicyMapping.find({ is_active: true });

            // Transform DB format back to service internal format
            this.byTenant.set(key, {
                category_mappings: mappings.map(m => ({
                    category_id: m.category_id,
                    definition: m.definition,
                    country: 'IN', // Default
                    legal_sections: m.legal_sections,
                    platform_policies: m.platform_policies instanceof Map ?
                        Object.fromEntries(m.platform_policies) : m.platform_policies // Handle Mongoose Map
                }))
            });

            this.isLoaded = true;
            console.log(`[MappingService] Loaded ${mappings.length} category mappings for ${key}.`);
        } catch (error) {
            console.error('[MappingService] Error loading mapping data from DB:', error.message);
            // Keep whatever this tenant had; if it had nothing, the file-based
            // defaults still answer through the mappingData getter.
        }
    }

    /** Kept for callers that await readiness before reading mappingData. */
    async waitForLoad() {
        await this.ensureLoaded();
    }

    loadFallbackFile() {
        try {
            const dataPath = path.join(__dirname, '../config/mapping_data.json');
            const rawData = fs.readFileSync(dataPath, 'utf8');
            this.fallbackData = JSON.parse(rawData);
            console.log(`[MappingService] Loaded fallback file data.`);
        } catch (e) { console.error("Fallback load failed", e); }
    }

    // Method to force refresh (e.g., after Admin API update)
    async forceRefresh() {
        console.log("[MappingService] Force refreshing mappings...");
        this.byTenant.delete(this.cacheKey());
        await this.loadMappings();
    }

    /**
     * Resolve legal and policy violations for a given category.
     * @param {string} category - The detected category (e.g., "Hate_Speech")
     * @param {string} text - The input text to extract keywords from.
     * @param {string} platform - The source platform (e.g., "x", "youtube")
     * @param {string} country - The target country (default: "IN")
     * @returns {object} { legal_sections: [], platform_policies: [], triggered_keywords: [] }
     */
    resolveMapping(category, text, platform = 'x', country = 'IN') {
        const platformKey = platform.toLowerCase();

        // Find mapping for category and country
        const mapping = this.mappingData.category_mappings.find(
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
            console.warn(`[MappingService] No mapping found for category: ${category} (Country: ${country})`);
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
