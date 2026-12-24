import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { loginSchema, registerSchema } from '@app/contracts';
import { rateLimitIp } from '../dist/auth/rate-limit-ip.js';
import { askAdminData } from '../scripts/create-admin.mjs';
import { askResetData } from '../scripts/reset-mfa.mjs';

test('rateLimitIp deja IPv4 igual y trata la IPv4 mapeada como IPv4', () => {
  assert.equal(rateLimitIp('203.0.113.7'), '203.0.113.7');
  assert.equal(rateLimitIp('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(rateLimitIp('::FFFF:cb00:7107'), '203.0.113.7');
  assert.equal(rateLimitIp('0:0:0:0:0:ffff:203.0.113.7'), '203.0.113.7');
});

test('rateLimitIp agrupa IPv6 por /64 sin mezclar redes', () => {
  const network = rateLimitIp('2001:db8:1:2::1');
  assert.equal(network, '2001:db8:1:2::/64');
  assert.equal(rateLimitIp('2001:0DB8:0001:0002:ffff:ffff:ffff:ffff'), network);
  assert.equal(rateLimitIp('2001:db8:1:2:3:4:5:6'), network);
  assert.notEqual(rateLimitIp('2001:db8:1:3::1'), network);
  assert.equal(rateLimitIp('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(rateLimitIp('fe80::1%eth0'), 'fe80:0:0:0::/64');
  assert.equal(rateLimitIp('::1'), '0:0:0:0::/64');
});

test('los mensajes de validación de los formularios están en español', () => {
  const messages = (schema, input) => (
    Object.fromEntries(schema.safeParse(input).error.issues.map(({ path, message }) => [path[0], message]))
  );
  assert.deepEqual(messages(registerSchema, { email: 'x', displayName: ' ', password: 'corta' }), {
    email: 'Escribe un correo válido.',
    displayName: 'Escribe tu nombre.',
    password: 'La contraseña debe tener al menos 12 caracteres.',
  });
  assert.deepEqual(
    messages(registerSchema, {
      email: ['a'.repeat(60), `${'b'.repeat(60)}.`.repeat(4) + 'com'].join('@'),
      displayName: 'n'.repeat(81),
      password: 'p'.repeat(129),
    }),
    {
      email: 'El correo no puede superar los 254 caracteres.',
      displayName: 'El nombre no puede superar los 80 caracteres.',
      password: 'La contraseña no puede superar los 128 caracteres.',
    },
  );
  assert.deepEqual(messages(loginSchema, {}), {
    email: 'Escribe un correo válido.',
    password: 'Escribe la contraseña.',
  });
});

function createTerminal(answers) {
  const input = new PassThrough();
  const output = new PassThrough();
  let screen = '';
  output.on('data', (chunk) => {
    screen += chunk.toString();
    const next = answers[0];
    if (next && screen.slice(next.from ?? 0).includes(next.prompt)) {
      answers.shift();
      if (answers[0]) answers[0].from = screen.length;
      setImmediate(() => input.write(next.reply));
    }
  });
  return { input, output, read: () => screen };
}

test('el alta de administrador valida, repite la contraseña y nunca la muestra', async () => {
  const good = ['clave', 'larga', 'valida'].join('-');
  const other = ['otra', 'clave', 'distinta'].join('-');
  const terminal = createTerminal([
    { prompt: 'Correo: ', reply: 'no-es-correo\n' },
    { prompt: 'Correo: ', reply: 'Admin@example.com\n' },
    { prompt: 'Nombre: ', reply: 'Admin\n' },
    { prompt: 'Contraseña', reply: 'corta-xyz\n' },
    { prompt: 'Contraseña', reply: `${good}\n` },
    { prompt: 'Repite', reply: `${other}\n` },
    { prompt: 'Contraseña (', reply: `${good}\n` },
    { prompt: 'Repite', reply: `${good}\n` },
  ]);
  assert.deepEqual(await askAdminData(terminal.input, terminal.output), {
    email: 'admin@example.com',
    displayName: 'Admin',
    password: good,
  });
  const screen = terminal.read();
  assert.match(screen, /Escribe un correo válido/);
  assert.match(screen, /al menos 12 caracteres/);
  assert.match(screen, /no coinciden/);
  for (const secret of ['corta-xyz', good, other]) {
    assert.ok(!screen.includes(secret), 'La contraseña apareció en la pantalla.');
  }
});

test('Ctrl+C cancela el alta de administrador', async () => {
  const terminal = createTerminal([{ prompt: 'Correo: ', reply: '\u0003' }]);
  await assert.rejects(askAdminData(terminal.input, terminal.output), /Cancelado/);
});

test('restablecer el segundo paso exige motivo y repetir el correo', async () => {
  const ask = (reason, confirmation) => {
    const terminal = createTerminal([
      { prompt: 'Correo de la cuenta: ', reply: 'Admin@example.com\n' },
      { prompt: 'Motivo', reply: `${reason}\n` },
      { prompt: 'para confirmar: ', reply: `${confirmation}\n` },
    ]);
    return askResetData(terminal.input, terminal.output);
  };
  assert.deepEqual(await ask('Perdió el teléfono', 'admin@example.com'), {
    email: 'admin@example.com', reason: 'Perdió el teléfono',
  });
  await assert.rejects(ask('Perdió el teléfono', 'otro@example.com'), /no coincide/);
  await assert.rejects(ask('x', ''), /motivo/);
});
