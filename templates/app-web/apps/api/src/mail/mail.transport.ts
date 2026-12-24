import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ConfigService } from '@nestjs/config';
import { createTransport } from 'nodemailer';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Para otro proveedor, implementa esta interfaz y devuélvela en createMailTransport. */
export interface MailTransport {
  send(message: MailMessage): Promise<void>;
}

/** Desarrollo y pruebas: cada correo queda en .mail/ como .txt y como .html, sin cuenta ni red. */
function localTransport(directory: string): MailTransport {
  return {
    async send({ to, subject, text, html }) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const file = path.join(directory, `${Date.now()}-${randomUUID()}`);
      await writeFile(`${file}.txt`, `Para: ${to}\nAsunto: ${subject}\n\n${text}\n`, { mode: 0o600 });
      await writeFile(`${file}.html`, html, { mode: 0o600 });
    },
  };
}

export function createMailTransport(config: ConfigService): MailTransport {
  if (config.get<string>('MAIL_MODE') !== 'smtp') {
    return localTransport(
      config.get<string>('MAIL_DIR') ?? fileURLToPath(new URL('../../../../.mail', import.meta.url)),
    );
  }
  const port = Number(config.get('SMTP_PORT') ?? 587);
  const user = config.get<string>('SMTP_USER');
  const smtp = createTransport({
    host: config.getOrThrow<string>('SMTP_HOST'),
    port,
    secure: port === 465,
    // En producción no se entrega sin cifrar aunque alguien en medio oculte STARTTLS.
    requireTLS: config.get<string>('NODE_ENV') === 'production' && port !== 465,
    connectionTimeout: 5_000,
    greetingTimeout: 5_000,
    socketTimeout: 10_000,
    disableFileAccess: true,
    disableUrlAccess: true,
    auth: user ? { user, pass: config.get<string>('SMTP_PASSWORD') } : undefined,
  });
  const from = config.getOrThrow<string>('MAIL_FROM');
  return {
    async send({ to, subject, text, html }) {
      await smtp.sendMail({ from, to, subject, text, html });
    },
  };
}
