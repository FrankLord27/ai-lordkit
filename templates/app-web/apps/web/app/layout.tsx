import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Crear cuenta',
  description: 'Registro e inicio de sesión.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
