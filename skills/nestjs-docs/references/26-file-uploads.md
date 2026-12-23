# NestJS — File Uploads

Subir archivos con Multer, validación, y almacenamiento local o S3.

---

## Instalación

```bash
pnpm add @nestjs/platform-express multer
pnpm add -D @types/multer
```

---

## Upload de un archivo

```typescript
import {
  Controller,
  Post,
  UploadedFile,
  UseInterceptors,
  ParseFilePipe,
  MaxFileSizeValidator,
  FileTypeValidator,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";

@Controller("files")
export class FilesController {
  @Post("upload")
  @UseInterceptors(FileInterceptor("file")) // 'file' = nombre del campo en form-data
  uploadFile(
    @UploadedFile(
      new ParseFilePipe({
        validators: [
          new MaxFileSizeValidator({ maxSize: 5 * 1024 * 1024 }), // 5MB
          new FileTypeValidator({ fileType: /(jpg|jpeg|png|gif)$/ }),
        ],
      }),
    )
    file: Express.Multer.File,
  ) {
    return {
      originalName: file.originalname,
      filename: file.filename,
      size: file.size,
      mimetype: file.mimetype,
    };
  }
}
```

---

## Upload de múltiples archivos

```typescript
import {
  FilesInterceptor,
  FileFieldsInterceptor,
} from "@nestjs/platform-express";

@Controller("files")
export class FilesController {
  // Múltiples archivos del mismo campo
  @Post("gallery")
  @UseInterceptors(FilesInterceptor("photos", 10)) // max 10 archivos
  uploadGallery(@UploadedFiles() files: Express.Multer.File[]) {
    return files.map((f) => ({ name: f.originalname, size: f.size }));
  }

  // Múltiples campos con archivos
  @Post("profile")
  @UseInterceptors(
    FileFieldsInterceptor([
      { name: "avatar", maxCount: 1 },
      { name: "documents", maxCount: 5 },
    ]),
  )
  uploadProfile(
    @UploadedFiles()
    files: {
      avatar?: Express.Multer.File[];
      documents?: Express.Multer.File[];
    },
  ) {
    return {
      avatar: files.avatar?.[0]?.originalname,
      documents: files.documents?.map((d) => d.originalname),
    };
  }
}
```

---

## Configuración de Multer

### Almacenamiento local con nombres únicos

```typescript
import { Module } from "@nestjs/common";
import { MulterModule } from "@nestjs/platform-express";
import { diskStorage } from "multer";
import { extname } from "path";
import { v4 as uuid } from "uuid";

@Module({
  imports: [
    MulterModule.register({
      storage: diskStorage({
        destination: "./uploads",
        filename: (req, file, callback) => {
          const uniqueName = `${uuid()}${extname(file.originalname)}`;
          callback(null, uniqueName);
        },
      }),
      limits: {
        fileSize: 10 * 1024 * 1024, // 10MB global
      },
      fileFilter: (req, file, callback) => {
        if (!file.mimetype.match(/^image\/(jpeg|png|webp)$|^application\/pdf$/)) {
          return callback(new BadRequestException("Tipo de archivo no permitido"), false);
        }
        return callback(null, true);
      },
    }),
  ],
})
export class FilesModule {}
```

### Almacenamiento en memoria (para procesar o subir a S3)

```typescript
MulterModule.register({
  storage: memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});
```

---

## Validadores personalizados

```typescript
// common/validators/file-validators.ts
import { FileValidator } from '@nestjs/common';

export class ImageDimensionsValidator extends FileValidator<{
  minWidth: number;
  minHeight: number;
}> {
  constructor(options: { minWidth: number; minHeight: number }) {
    super(options);
  }

  async isValid(file: Express.Multer.File): Promise<boolean> {
    // Usar sharp o similar para verificar dimensiones
    const sharp = require('sharp');
    const metadata = await sharp(file.buffer).metadata();

    return (
      metadata.width >= this.validationOptions.minWidth &&
      metadata.height >= this.validationOptions.minHeight
    );
  }

  buildErrorMessage(): string {
    return `La imagen debe ser al menos ${this.validationOptions.minWidth}x${this.validationOptions.minHeight}px`;
  }
}

// Uso:
@UploadedFile(
  new ParseFilePipe({
    validators: [
      new MaxFileSizeValidator({ maxSize: 5 * 1024 * 1024 }),
      new FileTypeValidator({ fileType: /(jpg|jpeg|png)$/ }),
      new ImageDimensionsValidator({ minWidth: 200, minHeight: 200 }),
    ],
  }),
)
```

---

## Subir a S3

```typescript
// common/services/s3.service.ts
import { Injectable } from "@nestjs/common";
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { v4 as uuid } from "uuid";
import { extname } from "path";

@Injectable()
export class S3Service {
  private readonly s3: S3Client;
  private readonly bucket = process.env.AWS_S3_BUCKET!;

  constructor() {
    this.s3 = new S3Client({
      region: process.env.AWS_REGION,
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
      },
    });
  }

  private readonly ALLOWED_EXT: Record<string, string> = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "application/pdf": ".pdf",
  };

  async upload(
    tenantId: string,
    file: Express.Multer.File,
    folder = "uploads",
  ): Promise<{ key: string }> {
    const ext = this.ALLOWED_EXT[file.mimetype];
    if (!ext) throw new BadRequestException("Tipo MIME no permitido");

    // Prefijo por tenant + UUID; extensión derivada del MIME verificado (nunca file.originalname)
    const key = `${tenantId}/${folder}/${uuid()}${ext}`;

    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: file.buffer,
        ContentType: file.mimetype,
        // Bucket SIEMPRE privado — nunca ACL: "public-read"; servir mediante presigned GET URL
      }),
    );

    return { key };
  }

  async delete(tenantId: string, key: string): Promise<void> {
    if (!key.startsWith(`${tenantId}/`)) {
      throw new ForbiddenException("Acceso denegado al archivo");
    }

    await this.s3.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );
  }
}
```

### Controller con S3

```typescript
@Controller("files")
export class FilesController {
  constructor(private readonly s3Service: S3Service) {}

  @Post("avatar")
  @UseInterceptors(FileInterceptor("file", { storage: memoryStorage() }))
  async uploadAvatar(
    @UploadedFile(
      new ParseFilePipe({
        validators: [
          new MaxFileSizeValidator({ maxSize: 2 * 1024 * 1024 }),
          new FileTypeValidator({ fileType: /^image\/(jpeg|png|webp)$/ }),
        ],
      }),
    )
    file: Express.Multer.File,
    @CurrentUser() user: AuthUser,
  ) {
    // Pasar tenantId + file + folder; guardar la clave privada en el usuario y emitir URL firmada temporal
    const { key } = await this.s3Service.upload(user.tenantId, file, "avatars");

    await this.usersService.updateAvatarKey(user.tenantId, user.userId, key);
    const downloadUrl = await this.s3Service.getPresignedDownloadUrl(
      user.tenantId,
      key,
    );

    return { key, downloadUrl };
  }
}
```

---

## Presigned URLs (upload directo del cliente a S3)

```typescript
// s3.service.ts
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

const PresignedUploadSchema = z
  .object({
    contentType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
    sizeBytes: z.number().int().min(1).max(10 * 1024 * 1024),
  })
  .strict();

export class PresignedUploadDto extends createZodDto(PresignedUploadSchema) {}

@Injectable()
export class S3Service {
  private readonly EXT_BY_MIME: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'application/pdf': '.pdf',
  };

  async getPresignedUploadUrl(
    tenantId: string,
    contentType: string,
    sizeBytes: number,
    folder = 'uploads',
  ): Promise<{ uploadUrl: string; key: string }> {
    const ext = this.EXT_BY_MIME[contentType];
    if (!ext) throw new BadRequestException('Tipo MIME no permitido');

    const key = `${tenantId}/${folder}/${uuid()}${ext}`;

    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: contentType,
      ContentLength: sizeBytes,
    });

    const uploadUrl = await getSignedUrl(this.s3, command, { expiresIn: 300 }); // 5 min
    return { uploadUrl, key };
  }

  async getPresignedDownloadUrl(tenantId: string, key: string): Promise<string> {
    if (!key.startsWith(`${tenantId}/`)) {
      throw new ForbiddenException('Acceso denegado');
    }
    const command = new GetObjectCommand({ Bucket: this.bucket, Key: key });
    return getSignedUrl(this.s3, command, { expiresIn: 300 });
  }
}

// Controller (protegido por JwtAuthGuard + RolesGuard)
@Post('presigned-url')
@AuthenticatedOnly()
async getPresignedUrl(
  @CurrentUser() user: AuthUser,
  @Body() dto: PresignedUploadDto,
) {
  return this.s3Service.getPresignedUploadUrl(
    user.tenantId,
    dto.contentType,
    dto.sizeBytes,
  );
}
```

Frontend sube directamente a S3 con el URL firmado, sin pasar por tu servidor.

---

## Procesar imágenes con Sharp

```bash
pnpm add sharp
pnpm add -D @types/sharp
```

```typescript
import sharp from 'sharp';

@Injectable()
export class ImageService {
  async processAvatar(file: Express.Multer.File): Promise<Buffer> {
    return sharp(file.buffer)
      .resize(200, 200, { fit: 'cover' })
      .jpeg({ quality: 80 })
      .toBuffer();
  }

  async createThumbnail(file: Express.Multer.File): Promise<Buffer> {
    return sharp(file.buffer)
      .resize(100, 100, { fit: 'inside' })
      .png()
      .toBuffer();
  }
}

// En el controller
@Post('avatar')
@UseInterceptors(FileInterceptor('file', { storage: memoryStorage() }))
async uploadAvatar(@UploadedFile() file: Express.Multer.File) {
  const processed = await this.imageService.processAvatar(file);

  // Subir el buffer procesado
  const url = await this.s3Service.uploadBuffer(processed, 'avatars', 'image/jpeg');

  return { url };
}
```

---

## Descarga segura de archivos (evitar path traversal y exposición pública)

> ❌ **Nunca** sirvas una carpeta de uploads de usuarios con `app.useStaticAssets(..., { prefix: '/files/' })` ni hagas `join(uploadsDir, filename)` con input del usuario (path traversal `../../.env` e inyección de cabecera `Content-Disposition`).

Usa almacenamiento privado (MinIO/S3) con URLs firmadas temporales o, si necesitas streaming desde disco local, busca el registro por UUID en BD (validando `tenantId` y permisos), comprueba que la ruta resuelta queda estrictamente dentro del directorio base y sanea el nombre de descarga:

```typescript
import { createReadStream } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Response } from 'express';
import {
  ForbiddenException,
  NotFoundException,
  ParseUUIDPipe,
} from '@nestjs/common';

const UPLOADS_ROOT = resolve(__dirname, '..', 'uploads');

@Get('download/:fileId')
@AuthenticatedOnly()
async downloadFile(
  @CurrentUser() user: AuthUser,
  @Param('fileId', ParseUUIDPipe) fileId: string,
  @Res() res: Response,
) {
  // 1. Buscar metadatos en BD filtrando por tenantId (jamás usar un filename enviado por el cliente)
  const record = await this.filesService.findOwnedById(user.tenantId, fileId);
  if (!record) throw new NotFoundException('Archivo no encontrado');

  // 2. Resolver enlaces simbólicos (realpath) y rechazar symlinks dentro de UPLOADS_ROOT
  const rootReal = await realpath(UPLOADS_ROOT);
  const candidatePath = resolve(rootReal, record.storageKey);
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

  // 3. Sanear el nombre de descarga para evitar inyección de cabeceras
  const safeDownloadName = record.originalName.replace(/[^A-Za-z0-9._-]/g, '_');

  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);

  try {
    await pipeline(createReadStream(safePath), res);
  } catch (err) {
    if (!res.headersSent) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new NotFoundException('Archivo no disponible');
      }
      throw err;
    }
  }
}
```

---

## Checklist

- [ ] Configurar Multer con límites de tamaño
- [ ] Validar tipos de archivo (whitelist)
- [ ] Generar nombres únicos (uuid)
- [ ] Decidir storage: local vs S3 vs memory
- [ ] Procesar imágenes (resize, compress) antes de guardar
- [ ] Usar presigned URLs para uploads grandes
- [ ] Configurar limpieza de archivos huérfanos
