import { CurrentUser } from '@nestjs/authentication';
import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { RefundsService } from './refunds.service.js';

const STATUSES = ['pending', 'processed', 'failed'];

/** Refund management for Finance (Super Admin UI §17). */
@ApiTags('admin: refunds')
@ApiBearerAuth()
@Controller({ path: 'admin/refunds', version: '1' })
export class AdminRefundsController {
  constructor(private readonly refunds: RefundsService) {}

  @Get()
  @RequirePermission('refunds.view')
  @ApiQuery({ name: 'status', required: false, enum: STATUSES })
  list(@Query('status') status?: string) {
    if (status && !STATUSES.includes(status)) {
      throw new BadRequestException('Unknown status');
    }
    return this.refunds.list({ status });
  }

  /** Sends a failed refund to Razorpay again (never refunds twice). */
  @Post(':id/retry')
  @HttpCode(200)
  @RequirePermission('refunds.refund')
  @ApiConflictResponse({ description: 'Only a failed refund can be retried' })
  retry(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.refunds.retry(id, user);
  }
}
