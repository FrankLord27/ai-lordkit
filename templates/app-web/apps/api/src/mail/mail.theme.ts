/** Nombre, logo y colores de los correos: se cambian solo aquí. */
export interface MailTheme {
  name: string;
  /**
   * Opcional; sin él se muestra el nombre. Es un archivo de `apps/web/public` (PNG o JPG:
   * muchos buzones no muestran SVG) y su URL se forma con `WEB_ORIGIN`.
   */
  logo?: { path: `/${string}`; width: number };
  font: string;
  colors: Record<'page' | 'card' | 'border' | 'text' | 'muted' | 'button' | 'buttonText', string>;
}

// Neutros hasta acordar DESIGN.md. Al cambiarlos, conserva un contraste de texto de 4.5:1.
export const mailTheme: MailTheme = {
  name: 'Mi aplicación',
  // logo: { path: '/logo-correo.png', width: 160 },
  font: 'system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif',
  colors: {
    page: '#f4f4f5',
    card: '#ffffff',
    border: '#d4d4d8',
    text: '#18181b',
    muted: '#52525b',
    button: '#18181b',
    buttonText: '#ffffff',
  },
};
