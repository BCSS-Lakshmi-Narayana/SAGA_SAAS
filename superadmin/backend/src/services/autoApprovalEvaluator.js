/**
 * Evaluate a tenant viral-campaign request against the auto-approval criteria and
 * return an explainable verdict. This is pure (no I/O) so it's used both to DECIDE
 * whether to auto-approve and to SHOW the super admin what passed / failed and why.
 *
 * Returns:
 *   {
 *     result: 'pass' | 'fail',
 *     total:  <number of enforced checks>,
 *     failed: <number that failed>,
 *     checks: [{ key, label, passed, detail }]
 *   }
 *
 * Only ENFORCED criteria produce a check (a 0 / empty-array threshold is skipped), so
 * a request with no criteria enabled trivially passes. Every check is a whole rule —
 * a request passes only when ALL enforced checks pass.
 */
const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;

function evaluateRequest(request = {}, criteria = {}) {
    const checks = [];
    const add = (key, label, passed, detail) => checks.push({ key, label, passed: !!passed, detail: detail || '' });

    const budget = Number(request.budget) || 0;
    const reach = Number(request.target_reach) || 0;
    const platforms = Array.isArray(request.target_platforms) ? request.target_platforms.filter(Boolean) : [];
    const media = Array.isArray(request.media) ? request.media : [];
    const caption = String(request.caption || '').trim();
    const contentType = String(request.content_type || '').trim();
    const tenantType = String(request.tenant_type || request.type || '').trim();

    if (Number(criteria.budgetMin) > 0) {
        add('budgetMin', 'Minimum budget', budget >= Number(criteria.budgetMin),
            `${inr(budget)} requested · min ${inr(criteria.budgetMin)}`);
    }
    if (Number(criteria.budgetMax) > 0) {
        add('budgetMax', 'Maximum budget', budget <= Number(criteria.budgetMax),
            `${inr(budget)} requested · max ${inr(criteria.budgetMax)}`);
    }
    if (Number(criteria.minTargetReach) > 0) {
        add('minTargetReach', 'Minimum target reach', reach >= Number(criteria.minTargetReach),
            `${reach.toLocaleString('en-IN')} · min ${Number(criteria.minTargetReach).toLocaleString('en-IN')}`);
    }
    if (Array.isArray(criteria.allowedPlatforms) && criteria.allowedPlatforms.length) {
        const disallowed = platforms.filter((p) => !criteria.allowedPlatforms.includes(p));
        add('allowedPlatforms', 'Allowed platforms', platforms.length > 0 && disallowed.length === 0,
            disallowed.length ? `not allowed: ${disallowed.join(', ')}`
                : (platforms.length ? `${platforms.join(', ')}` : 'no platforms on request'));
    }
    if (Array.isArray(criteria.allowedContentTypes) && criteria.allowedContentTypes.length) {
        add('allowedContentTypes', 'Allowed content type', criteria.allowedContentTypes.includes(contentType),
            `${contentType || 'none'} · allowed: ${criteria.allowedContentTypes.join(', ')}`);
    }
    if (criteria.requireMedia) {
        const hasMedia = media.some((m) => m && m.url);
        add('requireMedia', 'Media attached', hasMedia, hasMedia ? `${media.length} item(s)` : 'no media');
    }
    if (criteria.requireCaption) {
        add('requireCaption', 'Caption present', caption.length > 0, caption ? 'present' : 'empty');
    }
    if (Array.isArray(criteria.allowedTenantTypes) && criteria.allowedTenantTypes.length) {
        add('allowedTenantTypes', 'Allowed tenant type', criteria.allowedTenantTypes.includes(tenantType),
            `${tenantType || 'unknown'} · allowed: ${criteria.allowedTenantTypes.join(', ')}`);
    }
    if (criteria.tenantScope === 'allowlist') {
        const list = Array.isArray(criteria.tenantAllowlist) ? criteria.tenantAllowlist : [];
        add('tenantScope', 'Tenant allow-list', list.includes(request.tenant_id),
            `${request.tenant_name || request.tenant_id || 'unknown'}${list.includes(request.tenant_id) ? '' : ' · not in allow-list'}`);
    }

    const failed = checks.filter((c) => !c.passed).length;
    return {
        result: failed === 0 ? 'pass' : 'fail',
        total: checks.length,
        failed,
        checks,
    };
}

module.exports = { evaluateRequest };