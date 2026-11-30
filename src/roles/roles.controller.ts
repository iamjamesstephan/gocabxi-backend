import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../access/permission.policy.js';
import { RolesService } from './roles.service.js';

@RequirePermission('roles.view')
@ApiBearerAuth()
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
