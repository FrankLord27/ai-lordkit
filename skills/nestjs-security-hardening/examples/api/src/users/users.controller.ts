import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { AuthenticatedOnly, Roles } from '../common/auth.decorators';
import { AuthenticatedRequest } from '../common/roles.guard';
import { CreateUserDto, ListUsersQueryDto, UpdateUserDto } from './user.dto';
import { UsersService } from './users.service';

@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  @Roles('ADMIN')
  create(@Req() req: AuthenticatedRequest, @Body() dto: CreateUserDto) {
    return this.usersService.create(req.user!.tenantId, dto);
  }

  @Get()
  @Roles('ADMIN')
  findAll(@Req() req: AuthenticatedRequest, @Query() query: ListUsersQueryDto) {
    return this.usersService.findAll(req.user!.tenantId, query);
  }

  @Get('me')
  @AuthenticatedOnly()
  me(@Req() req: AuthenticatedRequest) {
    return { userId: req.user!.userId, tenantId: req.user!.tenantId };
  }

  /**
   * Ruta intencionalmente sin @Roles, @AuthenticatedOnly ni @Public
   * para verificar que RolesGuard falla cerrado (403).
   */
  @Get('undeclared-policy')
  undeclaredPolicy() {
    return { leaked: true };
  }

  @Get(':id')
  @Roles('ADMIN')
  findById(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.usersService.findById(req.user!.tenantId, id);
  }

  @Patch(':id')
  @Roles('ADMIN')
  update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserDto,
  ) {
    return this.usersService.update(req.user!.tenantId, id, dto);
  }
}
