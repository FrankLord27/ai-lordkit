import type { MailMessage } from './mail.transport.js';

export function resetPasswordMail(to: string, link: string): MailMessage {
  return {
    to,
    subject: 'Restablece tu contraseña',
    text: [
      'Alguien pidió cambiar la contraseña de tu cuenta.',
      `Para elegir una nueva, abre este enlace (vale 60 minutos y una sola vez):\n${link}`,
      'Si pediste varios, usa el del mensaje más reciente. Si no fuiste tú, ignora este correo: tu contraseña no cambia.',
    ].join('\n\n'),
  };
}

export function verifyEmailMail(to: string, link: string): MailMessage {
  return {
    to,
    subject: 'Confirma tu correo',
    text: [
      'Se creó una cuenta con esta dirección.',
      `Para activarla, abre este enlace y escribe tu contraseña (vale 60 minutos y una sola vez):\n${link}`,
      'Si no creaste la cuenta, no hagas nada: sin confirmar no se puede usar.',
    ].join('\n\n'),
  };
}

export function passwordChangedMail(to: string): MailMessage {
  return {
    to,
    subject: 'Tu contraseña cambió',
    text: [
      'La contraseña de tu cuenta se acaba de cambiar y se cerraron todas las sesiones.',
      'Si no fuiste tú, pide ahora un enlace para restablecerla y revisa la seguridad de tu correo.',
    ].join('\n\n'),
  };
}
