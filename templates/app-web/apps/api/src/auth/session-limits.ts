// Los plazos de la sesión web viven solo aquí.
export const sessionLimits = {
  /** Vida del token de acceso; se renueva con el de actualización. */
  accessTtlSeconds: 15 * 60,
  /** Sin renovar durante este tiempo, la sesión muere. */
  idleTtlSeconds: 24 * 60 * 60,
  /** Vida máxima desde que se entra; la rotación nunca la alarga. */
  absoluteTtlSeconds: 7 * 24 * 60 * 60,
  /** Cuánto se recuerda un navegador en el que la cuenta ya entró. No da acceso. */
  deviceTtlSeconds: 30 * 24 * 60 * 60,
} as const;

export const mfaLimits = {
  /** Entre la contraseña y el código. */
  challengeTtlSeconds: 5 * 60,
  challengeAttempts: 5,
  setupTtlSeconds: 15 * 60,
  windowSeconds: 60 * 60,
  /** Códigos fallidos por cuenta: una vez para navegadores conocidos y otra para el resto. */
  accountAttempts: 10,
  /** Activar, regenerar y desactivar, por sesión. */
  manageAttempts: 10,
} as const;
