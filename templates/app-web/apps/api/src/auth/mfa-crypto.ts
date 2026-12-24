import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { hashValue } from './secrets.js';

const algorithm = 'aes-256-gcm';
const authTagLength = 16;
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const stepMs = 30_000;

/** La primera versión cifra; todas descifran. */
export type MfaKeys = ReadonlyMap<string, Buffer>;

const keysHelp = 'MFA_ENCRYPTION_KEYS debe tener el formato versión:clave (por ejemplo 1:<64 caracteres hexadecimales>), '
  + 'con las claves anteriores detrás, separadas por comas. Crea una clave con: openssl rand -hex 32';

export function parseMfaKeys(value: string): MfaKeys {
  const keys = new Map<string, Buffer>();
  for (const entry of value.split(',')) {
    // Una clave de relleno, como 64 ceros, tiene el formato pero no protege nada.
    const match = /^([A-Za-z0-9_-]{1,16}):(?!(..?)\2+$)([0-9a-fA-F]{64})$/.exec(entry.trim());
    const [, version, , key] = match ?? [];
    if (!version || !key || keys.has(version)) throw new Error(keysHelp);
    keys.set(version, Buffer.from(key, 'hex'));
  }
  return keys;
}

// La cuenta va autenticada con el texto cifrado: copiar el secreto a otra fila no sirve.
const accountData = (userId: string): Buffer => Buffer.from(`mfa-secret:${userId}`);

export function encryptMfaSecret(keys: MfaKeys, userId: string, secret: string): string {
  const [current] = keys;
  if (!current) throw new Error(keysHelp);
  const [version, key] = current;
  const iv = randomBytes(12);
  const cipher = createCipheriv(algorithm, key, iv, { authTagLength });
  cipher.setAAD(accountData(userId));
  const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return [version, ...[iv, cipher.getAuthTag(), body].map((part) => part.toString('base64url'))].join('.');
}

export function decryptMfaSecret(keys: MfaKeys, userId: string, stored: string): string {
  const [version = '', ...parts] = stored.split('.');
  const [iv, tag, body] = parts.map((part) => Buffer.from(part, 'base64url'));
  if (!iv || !tag || !body) throw new Error('El secreto de dos pasos guardado no tiene el formato esperado.');
  const key = keys.get(version);
  if (!key) throw new Error(`Falta en MFA_ENCRYPTION_KEYS la clave versión ${version}.`);
  const decipher = createDecipheriv(algorithm, key, iv, { authTagLength });
  decipher.setAAD(accountData(userId));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

function toBase32(bytes: Buffer): string {
  const bits = [...bytes].map((byte) => byte.toString(2).padStart(8, '0')).join('');
  return (bits.match(/.{5}/g) ?? []).map((group) => alphabet[parseInt(group, 2)]).join('');
}

function fromBase32(value: string): Buffer {
  const bits = [...value].map((char) => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((group) => parseInt(group, 2)));
}

/** 160 bits, lo que recomienda RFC 4226. */
export const createMfaSecret = (): string => toBase32(randomBytes(20));

/** RFC 6238 con lo que admiten todas las apps: SHA-1, 6 dígitos, 30 segundos. */
export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', fromBase32(secret)).update(counter).digest();
  const offset = mac.readUInt8(mac.length - 1) & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Paso al que corresponde el código, con uno de margen a cada lado por la hora del teléfono. */
export function matchTotpStep(secret: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const current = Math.floor(now / stepMs);
  let matched: number | null = null;
  for (const step of [current - 1, current, current + 1]) {
    if (timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(code))) matched = step;
  }
  return matched;
}

/** 80 bits por código: con esa entropía basta un hash rápido, como en los enlaces de correo. */
export const createBackupCodes = (): string[] => Array.from({ length: 10 }, () => toBase32(randomBytes(10)));

export const hashBackupCode = (userId: string, code: string): string => hashValue(`${userId}:${code}`);

export const formatBackupCode = (code: string): string => (code.match(/.{4}/g) ?? []).join('-');
