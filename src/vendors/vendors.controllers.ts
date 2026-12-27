import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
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
import { VENDOR_TRANSITIONS, type VendorStatus } from './vendor-status.js';
import {
  CommercialTermsDto,
  CreateVendorDto,
  RegisterVendorDto,
  UpdateVendorDto,
  VendorReasonDto,
} from './vendors.dto.js';
import { VendorsService } from './vendors.service.js';

const STATUSES = Object.keys(VENDOR_TRANSITIONS);

/** The vendor's own portal (SRS §13). Limited to the signed-in user's vendor. */
@ApiTags('vendor portal')
@ApiBearerAuth()
@Can.Anyone() // any signed-in user; the service checks vendor membership
@Controller({ path: 'vendor', version: '1' })
export class VendorPortalController {
  constructor(private readonly vendors: VendorsService) {}

  /** Starts a vendor (draft); the caller becomes its Vendor Admin. */
  @Post('registration')
  @ApiConflictResponse({ description: 'Already part of a vendor' })
  register(@CurrentUser() user: AuthUser, @Body() body: RegisterVendorDto) {
    return this.vendors.register(user, body);
  }

  @Get('profile')
  profile(@CurrentUser() user: AuthUser) {
    return this.vendors.getOwn(user);
  }

  /** Everything while draft or rejected; contact details only after submitting. */
  @Patch('profile')
  update(@CurrentUser() user: AuthUser, @Body() body: UpdateVendorDto) {
    return this.vendors.updateOwn(user, body);
  }

  /** Sends a complete profile for review; lists what is missing otherwise. */
  @Post('profile/submit')
  @HttpCode(200)
  submit(@CurrentUser() user: AuthUser) {
    return this.vendors.submit(user);
  }
}

/** Vendor onboarding and management for staff (SRS §12, ADM-009). */
@ApiTags('admin: vendors')
@ApiBearerAuth()
@Controller({ path: 'admin/vendors', version: '1' })
export class AdminVendorsController {
  constructor(private readonly vendors: VendorsService) {}

  @Get()
  @RequirePermission('vendors.view')
  @ApiQuery({ name: 'status', required: false, enum: STATUSES })
  @ApiQuery({ name: 'q', required: false, description: 'Name, code or mobile' })
  list(@Query('status') status?: string, @Query('q') q?: string) {
    if (status && !STATUSES.includes(status)) {
      throw new BadRequestException('Unknown status');
    }
    return this.vendors.list({ status, q });
  }

  @Get(':id')
  @RequirePermission('vendors.view')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.vendors.getForStaff(id, user);
  }

  /** Creates a draft vendor; the owner's mobile becomes its Vendor Admin. */
  @Post()
  @RequirePermission('vendors.create')
  create(@CurrentUser() user: AuthUser, @Body() body: CreateVendorDto) {
    return this.vendors.createByStaff(user, body);
  }

  @Patch(':id')
  @RequirePermission('vendors.edit')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateVendorDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.vendors.updateByStaff(id, body, user);
  }

  @Post(':id/review')
  @HttpCode(200)
  @RequirePermission('vendors.approve')
  review(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.status(id, 'under_review', user);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('vendors.approve')
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.status(id, 'approved', user, body.reason);
  }

  /** Back to the vendor to fix and resubmit; a reason is required. */
  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('vendors.reject')
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.status(id, 'rejected', user, body.reason);
  }

  /** Starts (or resumes) receiving bookings; needs commercial terms. */
  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermission('vendors.approve')
  activate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.status(id, 'active', user, body.reason);
  }

  /** Stops new bookings until reactivated; a reason is required. */
  @Post(':id/suspend')
  @HttpCode(200)
  @RequirePermission('vendors.delete')
  suspend(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.status(id, 'suspended', user, body.reason);
  }

  /** Permanent; a reason is required. */
  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('vendors.delete')
  deactivate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VendorReasonDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.status(id, 'deactivated', user, body.reason);
  }

  @Get(':id/commercial-terms')
  @RequirePermission('vendors.view')
  terms(@Param('id', ParseUUIDPipe) id: string) {
    return this.vendors.commercialTerms(id);
  }

  /** A new version of the terms; the current one ends when it starts. */
  @Put(':id/commercial-terms')
  @RequirePermission('vendors.configure')
  setTerms(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CommercialTermsDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.vendors.setCommercialTerms(id, body, user);
  }

  private status(
    id: string,
    to: VendorStatus,
    user: AuthUser,
    reason?: string,
  ) {
    return this.vendors.changeStatus(id, to, user, reason);
  }
}
