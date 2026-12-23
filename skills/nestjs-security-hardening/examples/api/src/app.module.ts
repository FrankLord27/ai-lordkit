import { Module } from '@nestjs/common';
import { APP_GUARD, APP_PIPE } from '@nestjs/core';
import { ZodValidationPipe } from 'nestjs-zod';
import { DemoAuthGuard } from './common/demo-auth.guard';
import { RolesGuard } from './common/roles.guard';
import { PrismaService } from './prisma/prisma.service';
import { UsersController } from './users/users.controller';
import { UsersService } from './users/users.service';

/**
 * Módulo de demostración ejecutable para la suite E2E.
 * NOTA: `DemoAuthGuard` es un doble de prueba (lee `x-test-user`) y NO incluye
 * `ThrottlerGuard` ni `JwtAuthGuard`. En una app de producción registra como APP_GUARD:
 *   OriginGuard (si usas cookies) -> JwtAuthGuard -> ThrottlerGuard -> RolesGuard
 */
@Module({
  controllers: [UsersController],
  providers: [
    PrismaService,
    UsersService,
    { provide: APP_PIPE, useClass: ZodValidationPipe },
    { provide: APP_GUARD, useClass: DemoAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
