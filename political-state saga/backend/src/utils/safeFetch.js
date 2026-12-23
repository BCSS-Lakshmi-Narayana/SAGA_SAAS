// SSRF guard for server-side fetches of user-supplied URLs.
//
// Usage with axios:  axios.get(url, { ...safeAxiosOptions(), timeout })
// after `assertPublicUrl(url)`. The agents re-check every DNS answer (so a
// redirect or a rebinding host cannot reach a private address) and the
// beforeRedirect hook re-checks literal-IP and scheme on every hop.
const dns = require('dns');
const net = require('net');
const http = require('http');
const https = require('https');

const ipv4ToInt = (ip) => ip.split('.').reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
const inV4 = (ip, cidr) => {
  const [base, bits] = cidr.split('/');
  const mask = bits === '0' ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
};
const PRIVATE_V4 = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16', '198.18.0.0/15',
  '224.0.0.0/4', '240.0.0.0/4'
];

const isPrivateAddress = (address) => {
  const family = net.isIP(address);
  if (family === 4) return PRIVATE_V4.some(c => inV4(address, c));
  if (family === 6) {
    const a = address.toLowerCase();
    const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return a === '::' || a === '::1' || a.startsWith('fc') || a.startsWith('fd')
      || a.startsWith('fe8') || a.startsWith('fe9') || a.startsWith('fea') || a.startsWith('feb')
      || a.startsWith('ff');
  }
  return true; // not an IP at all: treat as unsafe
};

const blocked = (msg) => Object.assign(new Error(msg), { code: 'SSRF_BLOCKED' });

// Throws unless the URL is http(s) and, when the host is a literal IP, public.
// Hostnames are checked at connect time by the agents below.
const assertPublicUrl = (raw) => {
  let u;
  try { u = new URL(String(raw)); } catch (_) { throw blocked('Invalid URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw blocked('Only http(s) URLs are allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isPrivateAddress(host)) throw blocked('Private addresses are not allowed');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) {
    throw blocked('Private addresses are not allowed');
  }
  return u;
};

const safeLookup = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || addresses.some(a => isPrivateAddress(a.address))) {
      return callback(blocked(`Blocked private address for ${hostname}`));
    }
    if (options && options.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
};

const httpAgent = new http.Agent({ lookup: safeLookup });
const httpsAgent = new https.Agent({ lookup: safeLookup });
const insecureHttpsAgent = new https.Agent({ lookup: safeLookup, rejectUnauthorized: false });

// Options to spread into an axios request config.
const safeAxiosOptions = ({ insecureTls = false, maxRedirects = 5 } = {}) => ({
  httpAgent,
  httpsAgent: insecureTls ? insecureHttpsAgent : httpsAgent,
  maxRedirects,
  beforeRedirect: (options) => {
    assertPublicUrl(options.href || `${options.protocol}//${options.hostname}${options.path || ''}`);
  }
});

module.exports = { assertPublicUrl, isPrivateAddress, safeAxiosOptions, safeLookup };
