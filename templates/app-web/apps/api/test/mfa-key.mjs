import { randomBytes } from 'node:crypto';

// Se importa antes que AppModule: la API no arranca sin la clave y las pruebas no usan ninguna real.
process.env.MFA_ENCRYPTION_KEYS ||= `1:${randomBytes(32).toString('hex')}`;
