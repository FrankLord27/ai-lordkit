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
