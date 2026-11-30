import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiTags } from '@nestjs/swagger';
import { RolesService } from './roles.service.js';

// TEMPORARY: public so the migrations can be checked on the live server.
// Restrict to staff with the `roles.view` permission when permission checks are added.
@Public()
@ApiTags('roles')
@Controller({ path: 'roles', version: '1' })
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  @Get()
  async list() {
    const rows = await this.rolesService.listSystemRoles();
    return rows.map(
      ({ key, name, description, scope, isSystem, userCount }) => ({
        key,
        name,
        description,
        scope,
        isSystem,
        userCount,
      }),
    );
  }

  @Get(':key/permissions')
  async permissions(@Param('key') key: string) {
    const keys = await this.rolesService.listSystemRolePermissions(key);
    if (keys === null) throw new NotFoundException(`Role "${key}" not found`);
    return { role: key, count: keys.length, permissions: keys };
  }
}
