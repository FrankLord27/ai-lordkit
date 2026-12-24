import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { mfaCodeSchema } from '@app/contracts';
import {
  createMfaSecret,
  decryptMfaSecret,
  encryptMfaSecret,
  matchTotpStep,
  parseMfaKeys,
  totpCode,
} from '../dist/auth/mfa-crypto.js';

const rawKey = () => randomBytes(32).toString('hex');

test('los códigos coinciden con los vectores de RFC 6238 (SHA-1)', () => {
  // Secreto del RFC, "12345678901234567890", en base32. Seis dígitos: los últimos de cada vector de ocho.
  const secret = ['GEZDGNBVGY3TQOJQ', 'GEZDGNBVGY3TQOJQ'].join('');
  for (const [seconds, code] of [
    [59, '287082'],
    [1_111_111_109, '081804'],
    [1_111_111_111, '050471'],
    [1_234_567_890, '005924'],
    [2_000_000_000, '279037'],
    [20_000_000_000, '353130'],
  ]) {
    assert.equal(totpCode(secret, Math.floor(seconds / 30)), code);
  }
});

test('la ventana es de un paso a cada lado y devuelve el paso usado', () => {
  const secret = createMfaSecret();
  const now = 1_800_000_000_000;
  const step = now / 30_000;
  for (const offset of [-1, 0, 1]) {
    assert.equal(matchTotpStep(secret, totpCode(secret, step + offset), now), step + offset);
  }
  for (const offset of [-3, -2, 2, 3]) {
    const code = totpCode(secret, step + offset);
    // Dos pasos pueden dar el mismo número por azar: solo cuenta si no lo da uno vigente.
    if ([-1, 0, 1].some((near) => totpCode(secret, step + near) === code)) continue;
    assert.equal(matchTotpStep(secret, code, now), null);
  }
});

test('el secreto cifrado no se lee, no se altera ni sirve en otra cuenta', () => {
  const keys = parseMfaKeys(`1:${rawKey()}`);
  const secret = createMfaSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  const stored = encryptMfaSecret(keys, 'user-a', secret);
  assert.notEqual(stored, encryptMfaSecret(keys, 'user-a', secret), 'cada cifrado usa su propio IV');
  assert.ok(!stored.includes(secret));
  assert.equal(decryptMfaSecret(keys, 'user-a', stored), secret);
  assert.throws(() => decryptMfaSecret(keys, 'user-b', stored));
  const [version, iv, tag, body] = stored.split('.');
  const altered = Buffer.from(body, 'base64url');
  altered[0] ^= 1;
  assert.throws(() => decryptMfaSecret(keys, 'user-a', [version, iv, tag, altered.toString('base64url')].join('.')));
  assert.throws(() => decryptMfaSecret(keys, 'user-a', [version, iv, tag.slice(0, 6), body].join('.')));
  assert.throws(() => decryptMfaSecret(parseMfaKeys(`1:${rawKey()}`), 'user-a', stored));
});

test('las claves tienen versión: la primera cifra y las demás siguen abriendo lo anterior', () => {
  const [oldKey, newKey] = [rawKey(), rawKey()];
  const secret = createMfaSecret();
  const stored = encryptMfaSecret(parseMfaKeys(`1:${oldKey}`), 'user', secret);
  const rotated = parseMfaKeys(`2:${newKey},1:${oldKey}`);
  assert.equal(decryptMfaSecret(rotated, 'user', stored), secret);
  assert.match(encryptMfaSecret(rotated, 'user', secret), /^2\./);
  assert.throws(() => decryptMfaSecret(parseMfaKeys(`2:${newKey}`), 'user', stored), /versión 1/);
});

test('una clave ausente o mal escrita se rechaza sin repetirla en el mensaje', () => {
  const key = rawKey();
  for (const value of ['', key, '1:', `1:${key.slice(2)}`, `1:${key}zz`, `1:${key},1:${rawKey()}`, `uno.dos:${key}`, `1:${key},`, `1:${'0'.repeat(64)}`, `1:${'ab'.repeat(32)}`]) {
    assert.throws(() => parseMfaKeys(value), (error) => {
      assert.match(error.message, /MFA_ENCRYPTION_KEYS/);
      assert.ok(!error.message.includes(key.slice(2, 20)));
      return true;
    });
  }
});

test('el código admite espacios y guiones, y confusiones habituales en los de respaldo', () => {
  assert.equal(mfaCodeSchema.parse(' 123 456 '), '123456');
  assert.equal(mfaCodeSchema.parse('abcd-efgh-2345-67oi'), 'ABCDEFGH234567OI');
  assert.equal(mfaCodeSchema.parse('ABCD-EFGH-2345-6701'), 'ABCDEFGH234567OI');
  for (const value of ['', '12345', '1234567', 'ABCD-EFGH', 'ABCD-EFGH-2345-67O!']) {
    assert.equal(mfaCodeSchema.safeParse(value).success, false);
  }
});
