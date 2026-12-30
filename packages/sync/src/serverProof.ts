/**
 * Whether the server has to prove itself before it gets the token. Over plain HTTP anybody can
 * answer at the address: in a hotel network, 192.168.1.10 is somebody else's device. HTTPS has
 * certificates for that, and loopback addresses do not leave this computer.
 */
export function needsProof(serverUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(serverUrl.trim());
  } catch {
    return false; // no request will succeed
  }
  return url.protocol === 'http:' && !/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(url.hostname);
}

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export function newChallenge(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(16)));
}

/** What only a server that knows the token can answer. Same as in server/src/auth.ts. */
export async function serverProof(token: string, challenge: string): Promise<string> {
  const encoder = new TextEncoder();
  const algorithm = { name: 'HMAC', hash: 'SHA-256' };
  // Spaces around the token do not survive in a header either.
  const secret = encoder.encode(token.trim());
  const key = await crypto.subtle.importKey('raw', secret, algorithm, false, ['sign']);
  const message = encoder.encode(`notes-app sync server\n${challenge}`);
  return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, message)));
}
