const dns = require('dns').promises;
const net = require('net');
const { URL } = require('url');
const { SecurityBlockedError } = require('../utils/errors');

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
  '169.254.169.254',
]);

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

function isPrivateOrReservedIPv4(ip) {
  const n = ipv4ToInt(ip);
  if (n === null) return true;

  const ranges = [
    ['0.0.0.0', '0.255.255.255'],       // Current network
    ['10.0.0.0', '10.255.255.255'],     // RFC1918
    ['100.64.0.0', '100.127.255.255'],  // CGNAT RFC6598
    ['127.0.0.0', '127.255.255.255'],   // Loopback
    ['169.254.0.0', '169.254.255.255'], // Link-local & cloud metadata
    ['172.16.0.0', '172.31.255.255'],   // RFC1918
    ['192.0.0.0', '192.0.0.255'],       // IETF Protocol Assignments
    ['192.168.0.0', '192.168.255.255'], // RFC1918
    ['198.18.0.0', '198.19.255.255'],   // Benchmarking
    ['224.0.0.0', '255.255.255.255'],   // Multicast & reserved
  ];

  return ranges.some(([start, end]) => n >= ipv4ToInt(start) && n <= ipv4ToInt(end));
}

function isPrivateOrReservedIPv6(ip) {
  const normalized = ip.toLowerCase().split('%')[0];
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA fc00::/7
  if (/^fe[89ab][0-9a-f]:/.test(normalized) || normalized.startsWith('fe80:')) return true; // Link-local fe80::/10

  // IPv4-mapped IPv6 ::ffff:127.0.0.1
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice(7);
    if (net.isIPv4(mapped)) return isPrivateOrReservedIPv4(mapped);
  }
  return false;
}

function isPrivateOrReservedIP(ip) {
  const family = net.isIP(ip);
  if (family === 4) return isPrivateOrReservedIPv4(ip);
  if (family === 6) return isPrivateOrReservedIPv6(ip);
  return true;
}

function isControlledTestLabUrl(parsedUrl, options = {}) {
  const allowTestLab = options.allowControlledTestLab !== false;
  if (!allowTestLab) return false;

  const host = parsedUrl.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') return false;

  const expectedPort = String(options.serverPort || 3000);
  const urlPort = parsedUrl.port || (parsedUrl.protocol === 'https:' ? '443' : '80');
  if (urlPort !== expectedPort) return false;

  // Prevent path traversal out of /test-lab
  const decodedPath = decodeURIComponent(parsedUrl.pathname || '');
  if (decodedPath.includes('..')) return false;
  return decodedPath === '/test-lab' || decodedPath.startsWith('/test-lab/');
}

function matchesAllowlist(hostname, allowedDomains = []) {
  const host = hostname.toLowerCase();
  return allowedDomains.some((rawDomain) => {
    const domain = String(rawDomain || '').trim().toLowerCase();
    if (!domain) return false;
    return host === domain || host.endsWith(`.${domain}`);
  });
}

async function validateUrl(rawUrl, options = {}) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new SecurityBlockedError('URL must be a non-empty string.');
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new SecurityBlockedError(`Invalid URL format: ${rawUrl}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SecurityBlockedError(`Disallowed URL scheme "${parsed.protocol}". Only http and https are permitted.`);
  }

  if (parsed.username || parsed.password) {
    throw new SecurityBlockedError('Credentials embedded in URLs are blocked.');
  }

  const hostname = parsed.hostname.toLowerCase();
  const isTestLab = isControlledTestLabUrl(parsed, options);

  if (isTestLab) {
    return {
      valid: true,
      url: parsed.toString(),
      hostname,
      isTestLab: true,
      resolvedIps: ['127.0.0.1'],
    };
  }

  // Block localhost / internal names
  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost')
  ) {
    throw new SecurityBlockedError(`Access to internal or loopback host "${hostname}" is blocked.`);
  }

  // Block raw private/reserved IPs
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIP(hostname)) {
      throw new SecurityBlockedError(`Access to private or reserved IP "${hostname}" is blocked.`);
    }
  }

  // Enforce domain allowlist
  const allowedDomains = options.allowedDomains || [];
  if (!matchesAllowlist(hostname, allowedDomains)) {
    throw new SecurityBlockedError(
      `Domain "${hostname}" is not in the permitted domain allowlist.`,
      { hostname, allowedDomains }
    );
  }

  // DNS rebinding defense: resolve hostname and inspect all returned IPs
  let resolvedIps = [];
  if (options.skipDnsLookup !== true && !net.isIP(hostname)) {
    try {
      const lookupFn = options.dnsLookup || ((h) => dns.lookup(h, { all: true }));
      const records = await lookupFn(hostname);
      resolvedIps = (records || []).map((r) => r.address);
      if (resolvedIps.length === 0) {
        throw new SecurityBlockedError(`DNS resolution returned no records for "${hostname}".`);
      }
      for (const ip of resolvedIps) {
        if (isPrivateOrReservedIP(ip)) {
          throw new SecurityBlockedError(
            `DNS rebinding protection blocked "${hostname}" resolving to private IP "${ip}".`,
            { hostname, resolvedIp: ip }
          );
        }
      }
    } catch (err) {
      if (err instanceof SecurityBlockedError) throw err;
      throw new SecurityBlockedError(`DNS validation failed for "${hostname}": ${err.message}`);
    }
  }

  return {
    valid: true,
    url: parsed.toString(),
    hostname,
    isTestLab: false,
    resolvedIps,
  };
}

module.exports = {
  validateUrl,
  isPrivateOrReservedIP,
  isPrivateOrReservedIPv4,
  isPrivateOrReservedIPv6,
  isControlledTestLabUrl,
  matchesAllowlist,
};
