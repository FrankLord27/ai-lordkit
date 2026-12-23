# NestJS — File Uploads y Descarga Segura

**Fuentes oficiales:** [NestJS File Upload](https://docs.nestjs.com/techniques/file-upload), [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html) y [AWS SDK v3 S3 Presigner](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/Package/-aws-sdk-s3-request-presigner/).

## Reglas obligatorias de subida (Multer / S3 / MinIO)

- **Límites y validación estricta:** configura `limits.fileSize` y `files` en `FileInterceptor`/`FilesInterceptor`, valida tamaño y MIME en lista blanca (y magic bytes reales cuando aplique) con `ParseFilePipe` (`MaxFileSizeValidator`, `FileTypeValidator`).
- **Nunca usar `file.originalname` en rutas o claves:** genera siempre un UUID y deriva la extensión desde un mapa cerrado de tipos MIME permitidos (`image/jpeg` → `.jpg`, `image/png` → `.png`, `image/webp` → `.webp`, `application/pdf` → `.pdf`).
- **Aislamiento por tenant en S3/MinIO privado:** prefija toda clave con `${tenantId}/${folder}/${uuid}${ext}`, **jamás** uses `ACL: "public-read"` y verifica `key.startsWith(`${tenantId}/`)` antes de borrar o emitir una URL firmada `GetObjectCommand`/`PutObjectCommand` con `ContentLength`, `ContentType` y expiración corta (p. ej. 300 s).
- **Procesamiento de imágenes:** usa `memoryStorage()` + `sharp` para redimensionar y recomprimir avatares (eliminando EXIF y payloads embebidos) antes de subir el buffer al bucket privado ([Sharp API](https://sharp.pixelplumbing.com/api-resize)).

## Descarga segura desde disco local (bloqueo de path traversal y symlinks — probado en CI)

> ❌ **Nunca** sirvas uploads de usuarios con `app.useStaticAssets(..., { prefix: '/files/' })` ni concatenes `join(uploadsDir, filename)` con entrada del cliente.

Si necesitas servir archivos locales, resuelve primero los metadatos en BD filtrando por `tenantId` + dueño, valida la ruta con la utilidad instalada y probada en CI (`nestjs-security-hardening/examples/api/src/files/safe-path.ts` y `nestjs-security-hardening/examples/api/src/files/safe-path.unit.test.ts`), fija `X-Content-Type-Options: nosniff` y `Content-Disposition: attachment; filename="..."` con el nombre saneado:

```typescript
// sync:nestjs-security-hardening/examples/api/src/files/safe-path.ts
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
```
