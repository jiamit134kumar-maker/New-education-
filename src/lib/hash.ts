/**
 * Client-side SHA-256 cryptographic hashing using the native Web Crypto API.
 * Never store or compare plain-text passwords in client code.
 */
export async function sha256Hex(input: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function verifySha256(plain: string, expectedHash: string): Promise<boolean> {
  if (!expectedHash) return false;
  const computed = await sha256Hex(plain);
  return computed.toLowerCase() === expectedHash.toLowerCase();
}
