import dns from 'node:dns/promises';
import { isIP } from 'node:net';

export interface BibUrlValidatorOptions {
  /** Allow loopback, RFC 1918, link-local, CGNAT, multicast, and other private/special IPs. Defaults to `false`. */
  allowPrivateNetworks?: boolean;
  /** Optional allowlist of permitted hostnames (exact or subdomain suffix) or RegExp patterns. */
  allowedHosts?: Array<string | RegExp>;
  /** Optional denylist of blocked hostnames (exact or subdomain suffix) or RegExp patterns. */
  blockedHosts?: Array<string | RegExp>;
  /** Allowed URL protocols (normalized lowercase with trailing `:`). Defaults to `['http:', 'https:']`. */
  allowedProtocols?: string[];
  /** Resolve hostnames via DNS and reject if any resolved address is private. Defaults to `true`. */
  resolveDns?: boolean;
}

function stripIpDecoration(ip: string): string {
  let normalized = ip.trim();
  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    normalized = normalized.slice(1, -1);
  }
  const zoneIdx = normalized.indexOf('%');
  if (zoneIdx !== -1) {
    normalized = normalized.slice(0, zoneIdx);
  }
  return normalized.toLowerCase();
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function expandIpv6(ip: string): number[] | null {
  let addr = ip.toLowerCase();

  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1 or 64:ff9b::192.0.2.1) into two hex groups
  if (addr.includes('.')) {
    const lastColon = addr.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4Part = addr.slice(lastColon + 1);
    const octets = parseIpv4Octets(v4Part);
    if (!octets) return null;
    const g6 = (octets[0] << 8) | octets[1];
    const g7 = (octets[2] << 8) | octets[3];
    addr = `${addr.slice(0, lastColon + 1)}${g6.toString(16)}:${g7.toString(16)}`;
  }

  let groups: string[];
  if (addr.includes('::')) {
    const halves = addr.split('::');
    if (halves.length !== 2) return null;
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves[1] ? halves[1].split(':') : [];
    const missing = 8 - left.length - right.length;
    if (missing < 0) return null;
    groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  } else {
    groups = addr.split(':');
    if (groups.length !== 8) return null;
  }

  const parsed: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    parsed.push(Number.parseInt(group, 16));
  }
  return parsed;
}

/**
 * Returns `true` if `ip` belongs to a loopback, private, link-local, CGNAT,
 * multicast, reserved, or NAT64 address range (including IPv4-mapped IPv6 forms
 * such as `::ffff:127.0.0.1` and `::ffff:7f00:1`).
 */
export function isPrivateIpAddress(ip: string): boolean {
  const normalized = stripIpDecoration(ip);
  const family = isIP(normalized);

  if (family === 4) {
    const octets = parseIpv4Octets(normalized);
    if (!octets) return false;
    const [a, b] = octets;

    if (a === 0) return true; // 0.0.0.0/8 ("this host on this network")
    if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT / RFC 6598)
    if (a === 127) return true; // 127.0.0.0/8 (loopback)
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
    if (a >= 224 && a <= 239) return true; // 224.0.0.0/4 (multicast)
    if (a >= 240) return true; // 240.0.0.0/4 (reserved, including 255.255.255.255)
    return false;
  }

  if (family === 6) {
    const groups = expandIpv6(normalized);
    if (!groups) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];

    // :: (unspecified) and ::1 (loopback)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0) {
      if (g7 === 0 || g7 === 1) return true;
    }

    // ::ffff:0:0/96 (IPv4-mapped IPv6, both dotted and hex forms)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      const ipv4 = `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
      return isPrivateIpAddress(ipv4);
    }

    // fc00::/7 (Unique Local Address)
    if ((g0 & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-local)
    if ((g0 & 0xffc0) === 0xfe80) return true;
    // ff00::/8 (Multicast)
    if ((g0 & 0xff00) === 0xff00) return true;
    // 64:ff9b::/96 (NAT64 well-known prefix)
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return true;
    }

    return false;
  }

  return false;
}

function matchesHostPattern(hostname: string, pattern: string | RegExp): boolean {
  if (pattern instanceof RegExp) {
    return pattern.test(hostname);
  }
  const normalized = stripIpDecoration(pattern).replace(/\.+$/, '');
  if (!normalized) return false;
  return hostname === normalized || hostname.endsWith(`.${normalized}`);
}

/**
 * Builds an async SSRF-mitigating URL validator suitable for `BibServerOptions.validateUrl`.
 */
export function createUrlValidator(
  options: BibUrlValidatorOptions = {}
): (url: string, sessionId: string) => Promise<boolean> {
  const allowedProtocols = new Set(
    (options.allowedProtocols ?? ['http:', 'https:']).map((p) => {
      const lower = p.trim().toLowerCase();
      return lower.endsWith(':') ? lower : `${lower}:`;
    })
  );
  const allowPrivateNetworks = options.allowPrivateNetworks ?? false;
  const resolveDns = options.resolveDns ?? true;
  const allowedHosts = options.allowedHosts;
  const blockedHosts = options.blockedHosts;

  return async (url: string, _sessionId: string): Promise<boolean> => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }

    if (!allowedProtocols.has(parsed.protocol.toLowerCase())) {
      return false;
    }

    const rawHost = stripIpDecoration(parsed.hostname).replace(/\.+$/, '');
    if (!rawHost) return false;

    if (blockedHosts?.some((pattern) => matchesHostPattern(rawHost, pattern))) {
      return false;
    }

    if (allowedHosts && allowedHosts.length > 0) {
      if (!allowedHosts.some((pattern) => matchesHostPattern(rawHost, pattern))) {
        return false;
      }
    }

    if (!allowPrivateNetworks) {
      const ipFamily = isIP(rawHost);
      if (ipFamily === 4 || ipFamily === 6) {
        return !isPrivateIpAddress(rawHost);
      }

      if (rawHost === 'localhost' || rawHost.endsWith('.localhost')) {
        return false;
      }

      if (resolveDns) {
        let addresses: Array<{ address: string }>;
        try {
          addresses = await dns.lookup(rawHost, { all: true });
        } catch {
          return false;
        }
        if (addresses.length === 0) return false;
        if (addresses.some((addr) => isPrivateIpAddress(addr.address))) {
          return false;
        }
      }
    }

    return true;
  };
}
