import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { resolveSafeLocalFile, sanitizeDownloadFilename } from './safe-path';

describe('resolveSafeLocalFile (bloqueo de path traversal y symlinks)', () => {
  let rootDir: string;
  let outsideDir: string;

  before(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'ejemplos-uploads-'));
    outsideDir = await mkdtemp(join(tmpdir(), 'ejemplos-outside-'));
    await writeFile(join(rootDir, 'doc.pdf'), 'ok');
    await writeFile(join(outsideDir, 'secret.txt'), 'secret');
    await symlink(join(outsideDir, 'secret.txt'), join(rootDir, 'escape-link.pdf'));
  });

  after(async () => {
    await rm(rootDir, { recursive: true, force: true });
    await rm(outsideDir, { recursive: true, force: true });
  });

  it('permite un archivo regular dentro del directorio raíz', async () => {
    const resolved = await resolveSafeLocalFile(rootDir, 'doc.pdf');
    assert.ok(resolved.endsWith('/doc.pdf'));
  });

  it('rechaza path traversal hacia fuera del directorio raíz', async () => {
    await assert.rejects(
      () => resolveSafeLocalFile(rootDir, '../secret.txt'),
      ForbiddenException,
    );
  });

  it('rechaza enlaces simbólicos dentro del directorio raíz', async () => {
    await assert.rejects(
      () => resolveSafeLocalFile(rootDir, 'escape-link.pdf'),
      ForbiddenException,
    );
  });

  it('devuelve NotFoundException si el archivo no existe', async () => {
    await assert.rejects(
      () => resolveSafeLocalFile(rootDir, 'missing.pdf'),
      NotFoundException,
    );
  });

  it('sanea nombres de descarga con caracteres de inyección de cabeceras', () => {
    assert.equal(sanitizeDownloadFilename('reporte"\r\nX-Evil: 1.pdf'), 'reporte___X-Evil__1.pdf');
  });
});
