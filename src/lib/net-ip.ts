import { isIP } from "node:net";

function isPublicIpv4Octets(a: number, b: number, c: number, _d: number): boolean {
  if (a === 0) return false; // 0.0.0.0/8 ("this network")
  if (a === 10) return false; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 (CGNAT / RFC 6598)
  if (a === 127) return false; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return false; // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 168) return false; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15 (benchmark)
  if (a >= 224) return false; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved + 255.255.255.255
  return true;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function expandIpv6Groups(ip: string): number[] | null {
  if (ip.includes("%")) return null;
  const lower = ip.toLowerCase();

  let normalized = lower;
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes(".")) {
    const octets = parseIpv4Octets(normalized.slice(lastColon + 1));
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = normalized.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseHalf = (segment: string): number[] | null => {
    if (segment === "") return [];
    const tokens = segment.split(":");
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseHalf(doubleColonParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseHalf(doubleColonParts[0]);
  const right = parseHalf(doubleColonParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isPublicIpv6Groups(g: number[]): boolean {
  const isZeroPrefix5 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  // ::/128 (unspecified), ::1/128 (loopback), ::/96 (IPv4-compatible)
  if (isZeroPrefix5 && g[5] === 0) return false;
  // ::ffff:0:0/96 (IPv4-mapped IPv6 — unconditionally blocked)
  if (isZeroPrefix5 && g[5] === 0xffff) return false;
  // ::ffff:0:0:0/96 (IPv4-translated)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) return false;
  // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
  if (g[0] === 0x0064 && g[1] === 0xff9b) return false;
  // 100::/64 (discard prefix)
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return false;
  // 2002::/16 (6to4 — check embedded IPv4)
  if (g[0] === 0x2002) {
    const a = (g[1] >> 8) & 0xff;
    const b = g[1] & 0xff;
    const c = (g[2] >> 8) & 0xff;
    const d = g[2] & 0xff;
    if (!isPublicIpv4Octets(a, b, c, d)) return false;
  }
  // fc00::/7 (Unique Local Address)
  if ((g[0] & 0xfe00) === 0xfc00) return false;
  // fe80::/10 (Link-local) and fec0::/10 (deprecated site-local)
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return false;
  // ff00::/8 (Multicast)
  if ((g[0] & 0xff00) === 0xff00) return false;
  return true;
}

/**
 * Strips optional IPv6 URL brackets (`[::1]` -> `::1`).
 */
export function stripIpv6Brackets(host: string): string {
  return host.trim().replace(/^\[|\]$/g, "");
}

/**
 * Validates that `rawIp` is a syntactically valid IPv4 or IPv6 literal (`net.isIP`)
 * and does not fall in any loopback, private, link-local, CGNAT, ULA, multicast,
 * unspecified, or IPv4-mapped IPv6 range.
 */
export function isPublicIpAddress(rawIp: string): boolean {
  if (typeof rawIp !== "string") return false;
  const candidate = stripIpv6Brackets(rawIp);
  if (!candidate || candidate.includes("%")) return false;
  const family = isIP(candidate);
  if (family === 4) {
    const octets = parseIpv4Octets(candidate);
    return octets !== null && isPublicIpv4Octets(octets[0], octets[1], octets[2], octets[3]);
  }
  if (family === 6) {
    const groups = expandIpv6Groups(candidate);
    return groups !== null && isPublicIpv6Groups(groups);
  }
  return false;
}
