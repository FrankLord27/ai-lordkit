import { argon2, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function hashValue(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function derivePasswordKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2('argon2id', {
      message: Buffer.from(password),
      nonce: salt,
      parallelism: 1,
      tagLength: 32,
      memory: 65_536,
      passes: 3,
    }, (error, key) => {
      if (error) {
        reject(error);
      } else {
        resolve(key);
      }
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derivePasswordKey(password, salt);
  return `argon2id$1$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, storedHash: string | null): Promise<boolean> {
  if (storedHash === null) {
    await derivePasswordKey(password, Buffer.alloc(16));
    return false;
  }

  const [algorithm, version, saltValue, keyValue] = storedHash.split('$');
  if (algorithm !== 'argon2id' || version !== '1' || !saltValue || !keyValue) {
    throw new Error('El hash de contraseña almacenado no tiene el formato esperado.');
  }

  const salt = Buffer.from(saltValue, 'base64url');
  const expected = Buffer.from(keyValue, 'base64url');
  if (salt.length !== 16 || expected.length !== 32) {
    throw new Error('El hash de contraseña almacenado tiene una longitud inválida.');
  }

  const actual = await derivePasswordKey(password, salt);
  return timingSafeEqual(actual, expected);
}
