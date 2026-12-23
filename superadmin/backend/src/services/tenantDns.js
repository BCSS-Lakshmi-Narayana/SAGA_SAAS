const axios = require('axios');

/**
 * Tenant subdomains in GoDaddy DNS: one A record, <slug>.<TENANT_DNS_ZONE> -> TENANT_DNS_IP.
 *
 * The zone is shared with other applications, so this only ever adds a record for a
 * name that has none, and only ever deletes the record it added itself (the caller
 * keeps the record id on the tenant). It never edits a record.
 *
 * Nothing here throws. The tenant itself is already created, renamed or deleted when
 * the record changes, so a DNS problem is reported to the operator, not raised.
 * With any of the three settings missing it does nothing and returns null.
 */
const API = 'https://api.godaddy.com/v3/domains/zones';
const TTL = 600; // the lowest GoDaddy accepts

// Names that must never become a tenant, whether or not DNS automation is on.
const RESERVED = new Set(['superadmin', 'admin', 'www', 'api', 'mail']);

const settings = () => {
  const { GODADDY_PAT: token, TENANT_DNS_ZONE: zone, TENANT_DNS_IP: ip } = process.env;
  return token && zone && ip ? { token, zone, ip } : null;
};

const call = (cfg, method, path = '', extra = {}) => axios({
  method,
  url: `${API}/${cfg.zone}/dns-records${path}`,
  headers: { Authorization: `Bearer ${cfg.token}` },
  timeout: 10000,
  ...extra,
});

// Everything that decides where a name points. TXT and the like do not matter here.
const addressRecords = async (cfg, name) => {
  const { data } = await call(cfg, 'get', '', { params: { name, pageSize: 100 } });
  return (data.items || []).filter((r) => r.name === name && ['A', 'AAAA', 'CNAME'].includes(r.type));
};

const pointsHere = (cfg, records) => records.length > 0 && records.every((r) => r.type === 'A' && r.data === cfg.ip);

const reason = (error) => {
  const status = error.response?.status;
  if (status === 401) return 'GoDaddy refused the token (missing, wrong or expired)';
  if (status === 403) return 'the GoDaddy token is not allowed to change DNS';
  return error.response?.data?.message || error.message;
};

// The slug the saga will derive from the form (same rule as its completeOnboarding).
const slugFor = (data) => String(data.subdomain || data.app_name || data.name || data.client_name || '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

// Asked BEFORE a tenant is created or renamed. Returns why the name cannot be used, or
// null. An unreachable GoDaddy is not a reason to block: addRecord reports it afterwards.
const whyNotAvailable = async (slug) => {
  if (RESERVED.has(slug)) return `"${slug}" is reserved. Choose another subdomain.`;
  const cfg = settings();
  if (!cfg || !slug) return null;
  try {
    const records = await addressRecords(cfg, slug);
    if (!records.length || pointsHere(cfg, records)) return null;
    return `${slug}.${cfg.zone} is already used by another application. Choose another subdomain.`;
  } catch (error) {
    console.error('[tenantDns:check]', reason(error));
    return null;
  }
};

// -> null when DNS automation is off, else { ok, message, record_id? }.
// record_id is present only when this call added the record.
const addRecord = async (slug) => {
  const cfg = settings();
  if (!cfg || !slug) return null;
  const host = `${slug}.${cfg.zone}`;
  try {
    const records = await addressRecords(cfg, slug);
    if (pointsHere(cfg, records)) return { ok: true, message: `${host} already points to this server.` };
    if (records.length) return { ok: false, message: `${host} is already used by another application, so its DNS record was left alone. Change the subdomain.` };

    // Never retried: GoDaddy may have stored the record even when it answers 5xx.
    const { data, headers } = await call(cfg, 'post', '', { data: { type: 'A', name: slug, data: cfg.ip, ttl: TTL } });
    const recordId = data?.recordId || String(headers?.location || '').split('/').pop() || undefined;
    return { ok: true, message: `${host} was added to DNS. It can take a few minutes to open.`, record_id: recordId };
  } catch (error) {
    console.error('[tenantDns:add]', host, reason(error));
    return { ok: false, message: `The DNS record was not added: ${reason(error)}. In GoDaddy, check for an A record named "${slug}" and add it with the value ${cfg.ip} if it is missing.` };
  }
};

// Deletes the record addRecord created. A record that has since been pointed somewhere
// else, or that no longer exists, is left as it is.
const removeRecord = async (slug, recordId) => {
  const cfg = settings();
  if (!cfg || !slug || !recordId) return null;
  const host = `${slug}.${cfg.zone}`;
  try {
    const ours = (await addressRecords(cfg, slug))
      .find((r) => r.recordId === recordId && r.type === 'A' && r.data === cfg.ip);
    if (!ours) return { ok: true, message: `The DNS record for ${host} was already changed or removed in GoDaddy, so nothing was deleted.` };
    await call(cfg, 'delete', `/${encodeURIComponent(recordId)}`);
    return { ok: true, message: `${host} was removed from DNS.` };
  } catch (error) {
    console.error('[tenantDns:remove]', host, reason(error));
    return { ok: false, message: `The DNS record for ${host} was not removed: ${reason(error)}. Delete it in GoDaddy.` };
  }
};

module.exports = { slugFor, whyNotAvailable, addRecord, removeRecord };
