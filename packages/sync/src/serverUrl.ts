const PRIVATE_NAME = /(^|\.)(localhost|local|lan|internal|home\.arpa)$/;

/**
 * Whether a host can only be in a home network or VPN. Decided by the address as written,
 * without asking DNS.
 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (host.includes(':')) return host === '::1' || /^f[cd]..:/.test(host) || /^fe[89ab].:/.test(host);
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (!ipv4) return PRIVATE_NAME.test(host);
  const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
  return (
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT, used by VPNs such as Tailscale
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/**
 * Why the Android app does not connect to a server address, or null if it does. Plain HTTP
 * is only accepted for private addresses: a WireGuard tunnel encrypts it, the internet does
 * not. The background pass applies the same rule, see serverUrlAllowed in SyncRules.kt.
 */
export function androidUrlProblem(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return 'This is not a valid server address. It has to start with https://.';
  }
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && isPrivateHost(url.hostname)) return null;
  return (
    'Outside of a home network or VPN, Android needs an https:// server address. ' +
    'Put a reverse proxy with HTTPS in front of the server.'
  );
}
