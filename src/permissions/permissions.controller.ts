import { Controller, Get } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiTags } from '@nestjs/swagger';
import { PermissionsService } from './permissions.service.js';

// TEMPORARY: public so the migrations can be checked on the live server.
// Restrict to staff with the `roles.view` permission when permission checks are added.
@Public()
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
