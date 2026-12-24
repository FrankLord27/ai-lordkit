import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { accountNotices, passwordChangedMail, resetPasswordMail, verifyEmailMail } from '../dist/mail/mail.templates.js';
import { mailTheme } from '../dist/mail/mail.theme.js';
import { createMailTransport } from '../dist/mail/mail.transport.js';

const webOrigin = 'https://app.example.com';
const to = 'persona@example.com';
const token = 'A'.repeat(43);
const link = `${webOrigin}/restablecer-contrasena#token=${token}`;
const withLogo = { ...mailTheme, name: 'Prueba', logo: { path: '/logo-correo.png', width: 160 } };
const withoutLogo = { ...mailTheme, name: 'Prueba', logo: undefined };

const mails = (theme) => [
  resetPasswordMail(webOrigin, to, link, theme),
  verifyEmailMail(webOrigin, to, link, theme),
  passwordChangedMail(webOrigin, to, theme),
  ...Object.values(accountNotices).map((notice) => notice(webOrigin, to, theme)),
];

test('every mail says the same in plain text and in HTML, and names the application', () => {
  for (const mail of [...mails(withLogo), ...mails(withoutLogo)]) {
    const paragraphs = mail.text.split('\n\n');
    assert.ok(paragraphs.length >= 3);
    for (const paragraph of paragraphs) {
      assert.ok(mail.html.includes(`>${paragraph}<`), `falta en el HTML: ${paragraph}`);
    }
    assert.ok(mail.html.includes(`>${mail.subject}</h1>`));
    assert.match(paragraphs.at(-1), /Prueba/);
  }
});

test('the link keeps the token in the fragment and out of the inbox preview', () => {
  const [reset, verify, changed] = mails(withLogo);
  for (const mail of [reset, verify]) {
    assert.ok(mail.text.split('\n\n').includes(link));
    assert.deepEqual([...mail.html.matchAll(/<a href="([^"]*)"/g)].map(([, href]) => href), [link]);
    const preview = mail.html.match(/<div style="display:none[^>]*>([^<]*)<\/div>/)[1];
    assert.ok(preview.length > 0);
    assert.ok(!preview.includes(token));
  }
  assert.ok(!changed.html.includes('<a '));
});

test('no value can add markup, also inside attributes', () => {
  const hostile = '"><img src=x onerror=\'alert(1)\'>&';
  const escaped = '&#34;&#62;&#60;img src=x onerror=&#39;alert(1)&#39;&#62;&#38;';
  const mail = resetPasswordMail(webOrigin, to, `${link}${hostile}`, {
    name: hostile,
    logo: { path: `/${hostile}`, width: hostile },
    font: hostile,
    colors: Object.fromEntries(Object.keys(mailTheme.colors).map((key) => [key, hostile])),
  });
  const tags = ({ html }) => html.match(/<[/!]?[a-z]+/gi);
  assert.deepEqual(tags(mail), tags(mails(withLogo)[0]));
  assert.ok(!mail.html.includes(hostile));
  assert.ok(mail.html.includes(`href="${link}${escaped}"`));
  assert.ok(mail.html.includes(`src="${webOrigin}/${escaped}"`));
  assert.ok(mail.html.includes(`alt="${escaped}"`));
  assert.ok(mail.text.includes(`${link}${hostile}`), 'el texto plano va tal cual');
});

test('the logo is optional: its URL uses the configured origin and its name replaces it', () => {
  for (const { html } of mails(withLogo)) {
    assert.equal(html.match(/<img /g).length, 1);
    assert.match(html, /<img src="https:\/\/app\.example\.com\/logo-correo\.png" alt="Prueba" width="160"/);
  }
  for (const { html } of mails(withoutLogo)) {
    assert.ok(!html.includes('<img'));
    assert.match(html, />Prueba<\/td>/);
  }
});

test('nothing is loaded from third parties', () => {
  for (const { html } of mails(withLogo)) {
    const urls = [...html.matchAll(/(?:src|href)="([^"]*)"/g)].map(([, url]) => new URL(url).origin);
    assert.ok(urls.length > 0);
    assert.deepEqual([...new Set(urls)], [webOrigin]);
    assert.doesNotMatch(html, /<(?:link|style|script|iframe)|url\(|@import|srcset|background=/i);
  }
});

test('local mode saves the text and an HTML file that opens in the browser', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'app-mail-local-'));
  try {
    const [mail] = mails(withoutLogo);
    await createMailTransport(new ConfigService({ MAIL_MODE: 'local', MAIL_DIR: directory })).send(mail);
    const names = (await readdir(directory)).sort();
    assert.deepEqual(names.map((name) => path.extname(name)), ['.html', '.txt']);
    assert.equal(path.parse(names[0]).name, path.parse(names[1]).name);
    const [html, text] = await Promise.all(names.map((name) => readFile(path.join(directory, name), 'utf8')));
    assert.equal(html, mail.html);
    assert.equal(text, `Para: ${to}\nAsunto: ${mail.subject}\n\n${mail.text}\n`);
    if (process.platform !== 'win32') {
      for (const name of names) assert.equal((await stat(path.join(directory, name))).mode & 0o777, 0o600);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
