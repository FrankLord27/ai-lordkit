import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const argon2Async = promisify(argon2);

const ARGON2_PARAMS = {
  parallelism: 1,
  tagLength: 32,
  memory: 65536,
  passes: 3,
} as const;

export async function hashPassword(password: string): Promise<string> {
  const nonce = randomBytes(16);
  const derived = await argon2Async('argon2id', {
    message: password,
    nonce,
    ...ARGON2_PARAMS,
  });
  return `argon2id$m=${ARGON2_PARAMS.memory},t=${ARGON2_PARAMS.passes},p=${ARGON2_PARAMS.parallelism}$${nonce.toString('base64url')}$${derived.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'argon2id') return false;
  const nonce = Buffer.from(parts[2], 'base64url');
  const expected = Buffer.from(parts[3], 'base64url');
  const actual = await argon2Async('argon2id', {
    message: password,
    nonce,
    ...ARGON2_PARAMS,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
