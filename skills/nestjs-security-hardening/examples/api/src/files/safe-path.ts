import { lstat, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { ForbiddenException, NotFoundException } from '@nestjs/common';

/**
 * Resuelve una clave de almacenamiento dentro de un directorio raíz privado,
 * bloqueando path traversal (`../`) y enlaces simbólicos (symlinks).
 */
export async function resolveSafeLocalFile(
  uploadsRoot: string,
  storageKey: string,
): Promise<string> {
  const rootReal = await realpath(uploadsRoot);
  const candidatePath = resolve(rootReal, storageKey);
  if (!candidatePath.startsWith(`${rootReal}${sep}`)) {
    throw new ForbiddenException('Ruta de archivo inválida');
  }

  let safePath: string;
  try {
    const linkInfo = await lstat(candidatePath);
    if (linkInfo.isSymbolicLink() || !linkInfo.isFile()) {
      throw new ForbiddenException('Archivo no permitido');
    }
    safePath = await realpath(candidatePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new NotFoundException('Archivo no disponible en almacenamiento');
    }
    throw err;
  }

  if (!safePath.startsWith(`${rootReal}${sep}`)) {
    throw new ForbiddenException('Ruta de archivo inválida');
  }

  return safePath;
}

export function sanitizeDownloadFilename(originalName: string): string {
  const safe = originalName.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  return safe.length > 0 ? safe.slice(0, 120) : 'download';
}
