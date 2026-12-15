import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { config } from '../config.js';

/**
 * AES-256-GCM for secrets at rest (docs/AUTH_SECURITY.md §6).
 *
 * Ciphertext format is `iv:authTag:ciphertext`, all hex. A unique random 12-byte
 * IV per record means identical plaintexts never produce identical ciphertexts.
 * The GCM auth tag makes tampering detectable on decrypt.
 */
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;

const encryptionKey = Buffer.from(config.encryptionKeyHex, 'hex');

if (encryptionKey.length !== 32) {
  throw new Error('MOTHERSHIP_ENCRYPTION_KEY must decode to exactly 32 bytes');
}

export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${iv.toString('hex')}:${authTag.toString('hex')}:${ciphertext.toString('hex')}`;
}

export function decryptSecret(payload: string): string {
  const [ivHex, authTagHex, ciphertextHex] = payload.split(':');

  if (!ivHex || !authTagHex || ciphertextHex === undefined) {
    throw new Error('Malformed encrypted payload');
  }

  const decipher = createDecipheriv(ALGORITHM, encryptionKey, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));

  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextHex, 'hex')),
    decipher.final(),
  ]).toString('utf8');
}

/**
 * Timing-safe admin password check (docs/AUTH_SECURITY.md §4).
 *
 * Both the configured password and the candidate are stretched with scrypt and
 * compared with `timingSafeEqual`, so the response time never reveals how many
 * leading characters matched.
 */
const PASSWORD_SALT = Buffer.from('mothership-code:admin:v1', 'utf8');
const SCRYPT_PARAMS = { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;

const expectedPasswordHash = scryptSync(
  config.adminPassword,
  PASSWORD_SALT,
  32,
  SCRYPT_PARAMS,
);

export function verifyAdminPassword(candidate: string): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0) return false;

  const candidateHash = scryptSync(candidate, PASSWORD_SALT, 32, SCRYPT_PARAMS);

  // Equal-length buffers are guaranteed, so timingSafeEqual cannot throw.
  return timingSafeEqual(candidateHash, expectedPasswordHash);
}
