import { createZodDto } from 'nestjs-zod';
import { CreateUserSchema, ListUsersQuerySchema, UpdateUserSchema } from './user.schemas';

export class CreateUserDto extends createZodDto(CreateUserSchema) {}
export class UpdateUserDto extends createZodDto(UpdateUserSchema) {}
export class ListUsersQueryDto extends createZodDto(ListUsersQuerySchema) {}
