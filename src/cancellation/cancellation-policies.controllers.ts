import { CurrentUser, Public } from '@nestjs/authentication';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { SERVICE_TYPE_KEYS } from '../master-data/master-data.dto.js';
import {
  CreateCancellationPolicyDto,
  UpdateCancellationPolicyDto,
} from './cancellation-policies.dto.js';
import { CancellationPoliciesService } from './cancellation-policies.service.js';

/** The policies in effect, shown to customers before they book or cancel. */
@Public()
@ApiTags('master data')
@Controller({ path: 'cancellation-policies', version: '1' })
export class PublicCancellationPoliciesController {
  constructor(private readonly policies: CancellationPoliciesService) {}

  @Get()
  @ApiQuery({ name: 'serviceType', required: false, enum: SERVICE_TYPE_KEYS })
  list(@Query('serviceType') serviceType?: string) {
    if (
      serviceType &&
      !(SERVICE_TYPE_KEYS as readonly string[]).includes(serviceType)
    ) {
      throw new BadRequestException('Unknown service type');
    }
    return this.policies.listCurrent(serviceType);
  }
}

/** Cancellation policy management (Super Admin UI §15); versioned by effective dates. */
@ApiTags('admin: master data')
@ApiBearerAuth()
@Controller({ path: 'admin/cancellation-policies', version: '1' })
export class AdminCancellationPoliciesController {
  constructor(private readonly policies: CancellationPoliciesService) {}

  @Get()
  @RequirePermission('master_data.view')
  list() {
    return this.policies.list();
  }

  @Get(':id')
  @RequirePermission('master_data.view')
  @ApiNotFoundResponse()
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.policies.get(id);
  }

  @Post()
  @RequirePermission('master_data.create')
  create(
    @Body() body: CreateCancellationPolicyDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.policies.create(body, user);
  }

  @Patch(':id')
  @RequirePermission('master_data.edit')
  @ApiNotFoundResponse()
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateCancellationPolicyDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.policies.update(id, body, user);
  }
}
