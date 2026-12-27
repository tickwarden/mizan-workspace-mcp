import dns from 'node:dns/promises';
import net from 'node:net';
import https from 'node:https';

function publicIPv4(ip) {
  const octets = ip.split('.').map(Number);
  if (octets.length !== 4 || octets.some(x => !Number.isInteger(x) || x < 0 || x > 255)) return false;
  const number = octets.reduce((value, octet) => (value * 256 + octet) >>> 0, 0);
  const inCidr = (base, bits) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (number & mask) === (base & mask);
  };
  const denied = [
    [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8],
    [0xa9fe0000, 16], [0xac100000, 12], [0xc0000000, 24], [0xc0000200, 24],
    [0xc0586300, 24], [0xc0a80000, 16], [0xc6120000, 15], [0xc6336400, 24],
    [0xcb007100, 24], [0xe0000000, 4], [0xf0000000, 4]
  ];
  return !denied.some(([base, bits]) => inCidr(base, bits));
}

function safeAddress(address) {
  // IPv6 is intentionally refused until its special-purpose and mapped ranges
  // have a separately tested classifier.
  return net.isIP(address) === 4 && publicIPv4(address);
}

export function domainAllowed(host, domains) {
  return domains.some(raw => {
    if (raw === '*') return true;
    const domain = raw.toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
    return host === domain || host.endsWith(`.${domain}`);
  });
}

export async function resolvePublic(host) {
  if (net.isIP(host)) {
    if (!safeAddress(host)) throw new Error('private_or_reserved_ip');
    return [{ address: host, family: 4 }];
  }
  const addresses = (await dns.lookup(host, { all: true, verbatim: true })).filter(row => row.family === 4);
  if (!addresses.length || addresses.some(row => !safeAddress(row.address))) {
    throw new Error('dns_resolved_to_non_public_address');
  }
  return addresses;
}

// Old pages still name windows-1254, iso-8859-9 and others.
function decodeBody(bytes, contentType) {
  const charset = /charset\s*=\s*"?([\w.:-]{1,40})/.exec(contentType)?.[1];
  try { return new TextDecoder(charset || 'utf-8').decode(bytes); } catch { return bytes.toString('utf8'); }
}

function requestPinned(url, address, timeoutMs, maxBytes, {allowImages=false,language}={}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      fn(value);
    };
    const req = https.request({
      protocol: 'https:', hostname: url.hostname, servername: url.hostname,
      port: url.port || 443, path: url.pathname + url.search, method: 'GET',
      headers: {
        // Wikimedia throttles clients whose User-Agent has no contact address.
        'user-agent': 'mizan-workspace-mcp (https://github.com/tickwarden/mizan-workspace-mcp)',
        accept: allowImages ? 'image/jpeg,image/png,image/webp' : 'text/plain,text/html,application/json,application/xml,*/*;q=0.2',
        ...(language ? { 'accept-language': language } : {}), 'accept-encoding': 'identity', connection: 'close'
      },
      lookup: pinnedLookup(address),
      timeout: timeoutMs, maxHeaderSize: 16 * 1024, agent: false
    }, response => {
      const status = response.statusCode || 0;
      response.on('error', error => finish(reject, error));
      // The rest of an unwanted answer is not downloaded; it may be endless.
      const end = (fn, value) => { finish(fn, value); req.destroy(); };
      if (status >= 300 && status < 400 && response.headers.location) {
        // Thrown here, an unusable address would end the whole server instead of this request.
        const next = URL.canParse(response.headers.location, url) ? new URL(response.headers.location, url).href : null;
        return next ? end(resolve, { redirect: next }) : end(reject, new Error('invalid_redirect'));
      }
      const contentType = String(response.headers['content-type'] || '').toLowerCase();
      if (!/^text\//.test(contentType) && !/(json|xml|javascript)/.test(contentType) && !(allowImages && /^image\/(?:jpeg|png|webp)$/.test(contentType))) {
        return end(reject, new Error('unsupported_content_type'));
      }
      if (Number(response.headers['content-length'] || 0) > maxBytes) {
        return end(reject, new Error('response_too_large'));
      }
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) return req.destroy(new Error('response_too_large'));
        chunks.push(chunk);
      });
      response.on('end', () => { const bodyBuffer=Buffer.concat(chunks); finish(resolve, {
        status, contentType, bodyBuffer, body: decodeBody(bodyBuffer, contentType),
        headers: { 'last-modified': response.headers['last-modified'] || null }
      }); });
    });
    const totalTimer = setTimeout(() => req.destroy(new Error('network_total_timeout')), timeoutMs);
    req.on('timeout', () => req.destroy(new Error('network_idle_timeout')));
    req.on('error', error => finish(reject, error));
    req.end();
  });
}

// AI-assisted fix (Claude): Node 20+ asks for all addresses; a single-string reply broke every fetch.
export function pinnedLookup({address,family}) {
  return (_host, options, callback) => {
    if (typeof options === 'function') callback = options;
    if (options?.all) callback(null, [{address,family}]);
    else callback(null, address, family);
  };
}

export async function safeFetchRaw(policy, input, {maxBytes:requestedMax,allowImages=false,language}={}) {
  if (!policy.network.enabled) throw new Error('network_disabled');
  if (language !== undefined && !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/.test(language)) throw new Error('invalid_language: use a tag such as tr or en-US');
  let url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('https_url_without_credentials_required');
  const maxBytes = Math.min(policy.network.maxBytes, requestedMax??policy.network.maxBytes);
  let redirects = 0;
  for (let hop = 0; hop <= 3; hop++) {
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!policy.network.allowDomains.length || !domainAllowed(host, policy.network.allowDomains)) throw new Error('domain_not_allowlisted');
    if (policy.network.denyDomains.some(item => domainAllowed(host, [item]))) throw new Error('domain_denied');
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('https_url_without_credentials_required');
    if (!policy.network.ports.includes(Number(url.port || 443))) throw new Error('port_denied');
    const addresses = await resolvePublic(host);
    const response = await requestPinned(url, addresses[0], policy.network.timeoutMs, maxBytes, {allowImages,language});
    if (response.redirect) {
      if (hop === 3) throw new Error('redirect_limit');
      url = new URL(response.redirect);
      if (url.protocol !== 'https:') throw new Error('redirect_scheme_denied');
      redirects++;
      continue;
    }
    return {
      url: url.href, status: response.status, content_type: response.contentType,
      headers: response.headers, body: response.body, ...(allowImages?{body_bytes:response.bodyBuffer}:{}),
      bytes: response.bodyBuffer.length, redirects
    };
  }
  throw new Error('redirect_limit');
}
