import 'react-native-get-random-values';

const TOKEN_PREFIX = 'mimir_';
const TOKEN_BYTES = 24;

/**
 * Generates a cryptographically random bearer token (`mimir_` + 48 hex chars,
 * 192 bits of entropy) using the runtime CSPRNG.
 */
export function generateLocalApiToken(): string {
  const bytes = new Uint8Array(TOKEN_BYTES);
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
    throw new Error('Secure random source unavailable');
  }
  cryptoObj.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return `${TOKEN_PREFIX}${hex}`;
}
