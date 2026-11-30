import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../access/permission.policy.js';
import { PermissionsService } from './permissions.service.js';

@RequirePermission('roles.view')
@ApiBearerAuth()
@ApiTags('permissions')
@Controller({ path: 'permissions', version: '1' })
export class PermissionsController {
  constructor(private readonly permissionsService: PermissionsService) {}

  @Get()
  async list() {
    const rows = await this.permissionsService.list();
    return rows.map(({ key, module, action, description }) => ({
      key,
      module,
      action,
      description,
    }));
  }
}
