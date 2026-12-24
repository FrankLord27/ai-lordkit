import { mailTheme, type MailTheme } from './mail.theme.js';
import type { MailMessage } from './mail.transport.js';

interface MailContent {
  subject: string;
  before: [string, ...string[]];
  link?: { label: string; url: string };
  after: string[];
}

/** HTML con sus valores ya escapados. */
class Html {
  constructor(readonly markup: string) {}
}

type HtmlValue = string | number | Html | Html[];

function toMarkup(value: HtmlValue): string {
  if (value instanceof Html) return value.markup;
  if (Array.isArray(value)) return value.map(toMarkup).join('\n');
  return String(value).replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

/** Escapa todo valor interpolado, salvo lo que ya se creó con html`…`. */
function html(parts: TemplateStringsArray, ...values: HtmlValue[]): Html {
  return new Html(String.raw({ raw: parts }, ...values.map(toMarkup)));
}

/**
 * El texto plano y el HTML salen de las mismas frases. Tablas y estilos en línea:
 * muchos buzones ignoran las hojas de estilo y el CSS moderno.
 */
function compose(webOrigin: string, to: string, content: MailContent, theme: MailTheme): MailMessage {
  const { subject, before, link, after } = content;
  const { name, logo, font, colors } = theme;
  const footer = `Mensaje automático de ${name}.`;
  const layoutTable = html`role="presentation" cellpadding="0" cellspacing="0" border="0"`;
  const small = html`font-family:${font};font-size:14px;line-height:1.5;color:${colors.muted}`;
  const paragraph = (text: string) => (
    html`<p style="margin:0 0 16px;font-family:${font};font-size:16px;line-height:1.5;color:${colors.text}">${text}</p>`
  );

  const header = logo
    ? html`<img src="${webOrigin}${logo.path}" alt="${name}" width="${logo.width}" style="display:block;max-width:100%;height:auto;border:0">`
    : name;
  // La dirección también va a la vista, para copiarla si el botón no funciona.
  const button = link && html`<table ${layoutTable} style="margin:0 0 16px"><tr>
<td bgcolor="${colors.button}" style="border-radius:6px"><a href="${link.url}" style="display:inline-block;padding:12px 24px;font-family:${font};font-size:16px;line-height:1.5;font-weight:700;color:${colors.buttonText};text-decoration:none">${link.label}</a></td>
</tr></table>
<p style="margin:0 0 4px;${small}">Si el botón no funciona, copia esta dirección en el navegador:</p>
<p style="margin:0 0 16px;${small};word-break:break-all">${link.url}</p>`;

  const page = html`<!doctype html>
<html lang="es" dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${subject}</title>
</head>
<body style="margin:0;padding:0;background:${colors.page}">
<div lang="es" dir="ltr">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${before[0]}</div>
<table ${layoutTable} width="100%" bgcolor="${colors.page}"><tr><td align="center" style="padding:24px 12px">
<table ${layoutTable} width="100%" style="max-width:600px">
<tr><td align="center" style="padding:0 0 20px;font-family:${font};font-size:20px;line-height:1.3;font-weight:700;color:${colors.text}">${header}</td></tr>
<tr><td bgcolor="${colors.card}" style="padding:32px 24px 16px;border:1px solid ${colors.border};border-radius:8px">
<h1 style="margin:0 0 16px;font-family:${font};font-size:22px;line-height:1.3;font-weight:700;color:${colors.text}">${subject}</h1>
${[...before.map(paragraph), ...(button ? [button] : []), ...after.map(paragraph)]}
</td></tr>
<tr><td align="center" style="padding:20px 12px 0;${small}">${footer}</td></tr>
</table>
</td></tr></table>
</div>
</body>
</html>
`;

  return {
    to,
    subject,
    text: [...before, ...(link ? [link.url] : []), ...after, footer].join('\n\n'),
    html: page.markup,
  };
}

export function resetPasswordMail(webOrigin: string, to: string, url: string, theme = mailTheme): MailMessage {
  return compose(webOrigin, to, {
    subject: 'Restablece tu contraseña',
    before: [
      'Alguien pidió cambiar la contraseña de tu cuenta.',
      'Para elegir una nueva, abre este enlace (vale 60 minutos y una sola vez):',
    ],
    link: { label: 'Elegir una contraseña nueva', url },
    after: [
      'Si pediste varios, usa el del mensaje más reciente. Si no fuiste tú, ignora este correo: tu contraseña no cambia.',
    ],
  }, theme);
}

export function verifyEmailMail(webOrigin: string, to: string, url: string, theme = mailTheme): MailMessage {
  return compose(webOrigin, to, {
    subject: 'Confirma tu correo',
    before: [
      'Se creó una cuenta con esta dirección.',
      'Para activarla, abre este enlace y escribe tu contraseña (vale 60 minutos y una sola vez):',
    ],
    link: { label: 'Confirmar mi correo', url },
    after: ['Si no creaste la cuenta, no hagas nada: sin confirmar no se puede usar.'],
  }, theme);
}

export function passwordChangedMail(webOrigin: string, to: string, theme = mailTheme): MailMessage {
  return compose(webOrigin, to, {
    subject: 'Tu contraseña cambió',
    before: ['La contraseña de tu cuenta se acaba de cambiar y se cerraron todas las sesiones.'],
    after: ['Si no fuiste tú, pide ahora un enlace para restablecerla y revisa la seguridad de tu correo.'],
  }, theme);
}

const mfaHelp = 'Si no fuiste tú, cambia tu contraseña ahora desde «¿Olvidaste tu contraseña?»: cierra todas las sesiones.';

type AccountNoticeMail = (webOrigin: string, to: string, theme?: MailTheme) => MailMessage;

function mfaNotice(subject: string, body: string): AccountNoticeMail {
  return (webOrigin, to, theme = mailTheme) => compose(webOrigin, to, { subject, before: [body], after: [mfaHelp] }, theme);
}

/** Avisos a una cuenta por algo que ya pasó. Ninguno lleva enlaces ni códigos. */
export const accountNotices = {
  'password-changed': passwordChangedMail,
  'mfa-enabled': mfaNotice(
    'Verificación en dos pasos activada',
    'La verificación en dos pasos de tu cuenta se activó y se cerraron las demás sesiones.',
  ),
  'mfa-disabled': mfaNotice(
    'Verificación en dos pasos desactivada',
    'La verificación en dos pasos de tu cuenta se desactivó y se cerraron las demás sesiones.',
  ),
  'mfa-codes': mfaNotice(
    'Códigos de respaldo nuevos',
    'Se crearon códigos de respaldo nuevos para tu cuenta. Los anteriores ya no sirven y se cerraron las demás sesiones.',
  ),
  'mfa-backup-used': mfaNotice(
    'Entraste con un código de respaldo',
    'Alguien entró en tu cuenta con un código de respaldo, que ya no volverá a servir. Si te quedan pocos, crea otros en la seguridad de tu cuenta.',
  ),
  'mfa-attempts': mfaNotice(
    'Alguien intenta entrar en tu cuenta',
    'Hubo varios códigos incorrectos al entrar en tu cuenta. Quien lo intentó sabe tu contraseña, pero no ha pasado el segundo paso.',
  ),
  'mfa-reset': mfaNotice(
    'Verificación en dos pasos restablecida',
    'Un administrador del servidor restableció la verificación en dos pasos de tu cuenta y cerró todas las sesiones. Al entrar, vuelve a activarla.',
  ),
} satisfies Record<string, AccountNoticeMail>;

export type AccountNotice = keyof typeof accountNotices;
