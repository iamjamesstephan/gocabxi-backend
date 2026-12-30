import {
  applyDecorators,
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { CurrentUser, Public } from '@nestjs/authentication';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthUser } from '../auth/auth-user.js';
import { clientInfo } from '../auth/client-info.js';
import { MAX_FILE_BYTES } from '../files/files.service.js';
import { RequirePermission } from '../access/permission.policy.js';
import { Limits } from '../security/limits.js';
import {
  APPLICATION_STATUSES,
  BUSINESS_TYPES,
  CareerApplicationDto,
  ContactEnquiryDto,
  EMPLOYMENT_TYPES,
  ENQUIRY_STATUSES,
  ENQUIRY_TYPES,
  JobDto,
  ReviewApplicationDto,
  ReviewEnquiryDto,
  ReviewVendorApplicationDto,
  UpdateJobDto,
  VENDOR_APPLICATION_STATUSES,
  VENDOR_DOCUMENT_FIELDS,
  VendorApplicationDto,
} from './forms.dto.js';
import { FormsService, type UploadedFields } from './forms.service.js';
import { HONEYPOT, TurnstileService } from './spam-guard.js';

/** multipart/form-data (or JSON when there are no files) with these file fields. */
const FormFiles = (fields: { name: string; maxCount: number }[]) =>
  applyDecorators(
    UseInterceptors(
      FileFieldsInterceptor(fields, {
        limits: {
          fileSize: MAX_FILE_BYTES,
          files: fields.reduce((n, f) => n + f.maxCount, 0),
          fields: 60,
        },
      }),
    ),
    ApiConsumes('multipart/form-data', 'application/json'),
    Limits.form(),
  );

const one = (s?: string) => (s && s.length > 0 ? s : undefined);
const pageOf = (page?: string) => {
  if (page === undefined) return 1;
  const n = Number(page);
  if (!Number.isInteger(n) || n < 1 || n > 10_000)
    throw new BadRequestException('page must be a positive whole number');
  return n;
};
const oneOf = (
  value: string | undefined,
  allowed: readonly string[],
  name: string,
) => {
  if (value === undefined || value === '') return undefined;
  if (!allowed.includes(value))
    throw new BadRequestException(
      `${name} must be one of: ${allowed.join(', ')}`,
    );
  return value;
};

/** The website's forms: no sign-in, so rate limited, honeypot and (optionally) Turnstile. */
@ApiTags('website forms')
@Public()
@Controller()
export class PublicFormsController {
  constructor(
    private readonly forms: FormsService,
    private readonly turnstile: TurnstileService,
  ) {}

  @Get('forms/options')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({
    summary: 'Choices for the forms, and whether Turnstile is required',
  })
  options() {
    return {
      turnstileRequired: this.turnstile.enabled,
      honeypotField: HONEYPOT,
      maxFileMb: MAX_FILE_BYTES / 1024 / 1024,
      enquiryTypes: ENQUIRY_TYPES,
      businessTypes: BUSINESS_TYPES,
      employmentTypes: EMPLOYMENT_TYPES,
      vendorDocumentFields: VENDOR_DOCUMENT_FIELDS,
    };
  }

  @Get('careers/jobs')
  @Header('Cache-Control', 'public, max-age=60')
  @ApiOperation({ summary: 'Open job openings' })
  jobs() {
    return this.forms.openJobs();
  }

  @Get('careers/jobs/:slug')
  @Header('Cache-Control', 'public, max-age=60')
  job(@Param('slug') slug: string) {
    return this.forms.openJob(slug);
  }

  @Post('forms/careers')
  @HttpCode(201)
  @FormFiles([{ name: 'resume', maxCount: 1 }])
  @ApiOperation({
    summary: 'Apply for a job (or a general application without jobSlug)',
    description:
      'multipart/form-data with `resume` (PDF, max 5 MB) and the fields.',
  })
  apply(
    @Body() body: CareerApplicationDto,
    @UploadedFiles() files: UploadedFields = {},
    @Req() req: Request,
  ) {
    return this.forms.apply(body, files, { ip: clientInfo(req).ip });
  }

  @Post('forms/contact')
  @HttpCode(201)
  @FormFiles([{ name: 'attachment', maxCount: 1 }])
  @ApiOperation({
    summary: 'Contact Us form',
    description: 'Optional `attachment` (PDF, JPEG, PNG or WebP; max 5 MB).',
  })
  contact(
    @Body() body: ContactEnquiryDto,
    @UploadedFiles() files: UploadedFields = {},
    @Req() req: Request,
  ) {
    return this.forms.contactUs(body, files, { ip: clientInfo(req).ip });
  }

  @Post('forms/vendor')
  @HttpCode(201)
  @FormFiles(VENDOR_DOCUMENT_FIELDS.map((name) => ({ name, maxCount: 2 })))
  @ApiOperation({
    summary: 'Apply to become a vendor',
    description:
      'Optional documents: business_registration, gst_certificate, pan, owner_id, other (up to 2 each). `fleet` is a JSON array as text in multipart.',
  })
  vendor(
    @Body() body: VendorApplicationDto,
    @UploadedFiles() files: UploadedFields = {},
    @Req() req: Request,
  ) {
    return this.forms.applyAsVendor(body, files, { ip: clientInfo(req).ip });
  }
}

@ApiTags('admin: website forms')
@ApiBearerAuth()
@Controller('admin')
export class AdminFormsController {
  constructor(private readonly forms: FormsService) {}

  // Jobs
  @Get('careers/jobs')
  @RequirePermission('careers.view')
  listJobs() {
    return this.forms.listJobs();
  }

  @Post('careers/jobs')
  @RequirePermission('careers.create')
  createJob(@CurrentUser() user: AuthUser, @Body() body: JobDto) {
    return this.forms.createJob(user, body);
  }

  @Patch('careers/jobs/:id')
  @RequirePermission('careers.edit')
  updateJob(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateJobDto,
  ) {
    return this.forms.updateJob(user, id, body);
  }

  @Delete('careers/jobs/:id')
  @HttpCode(204)
  @RequirePermission('careers.delete')
  async deleteJob(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.forms.deleteJob(user, id);
  }

  // Career applications
  @Get('careers/applications')
  @RequirePermission('careers.view')
  @ApiQuery({
    name: 'jobId',
    required: false,
    description: 'A job id, or "general"',
  })
  @ApiQuery({ name: 'status', required: false, enum: APPLICATION_STATUSES })
  @ApiQuery({
    name: 'q',
    required: false,
    description: 'Reference, name, email or mobile',
  })
  @ApiQuery({ name: 'page', required: false })
  applications(
    @Query('jobId') jobId?: string,
    @Query('status') status?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
  ) {
    if (jobId && jobId !== 'general' && !/^[0-9a-f-]{36}$/i.test(jobId))
      throw new BadRequestException('jobId must be a job id or "general"');
    return this.forms.applications({
      jobId: one(jobId),
      status: oneOf(status, APPLICATION_STATUSES, 'status'),
      q: one(q?.slice(0, 100)),
      page: pageOf(page),
    });
  }

  @Patch('careers/applications/:id')
  @RequirePermission('careers.edit')
  reviewApplication(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReviewApplicationDto,
  ) {
    return this.forms.reviewApplication(user, id, body);
  }

  @Get('careers/applications/:id/resume')
  @RequirePermission('careers.view')
  @ApiOperation({ summary: 'A 5-minute link to the resume' })
  resume(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.forms.resumeLink(user, id);
  }

  // Contact enquiries
  @Get('enquiries')
  @RequirePermission('support.view')
  @ApiQuery({ name: 'type', required: false, enum: Object.keys(ENQUIRY_TYPES) })
  @ApiQuery({ name: 'status', required: false, enum: ENQUIRY_STATUSES })
  @ApiQuery({ name: 'q', required: false })
  @ApiQuery({ name: 'page', required: false })
  enquiries(
    @Query('type') type?: string,
    @Query('status') status?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
  ) {
    return this.forms.enquiryList({
      type: oneOf(type, Object.keys(ENQUIRY_TYPES), 'type'),
      status: oneOf(status, ENQUIRY_STATUSES, 'status'),
      q: one(q?.slice(0, 100)),
      page: pageOf(page),
    });
  }

  @Patch('enquiries/:id')
  @RequirePermission('support.edit')
  reviewEnquiry(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReviewEnquiryDto,
  ) {
    return this.forms.reviewEnquiry(user, id, body);
  }

  @Get('enquiries/:id/attachment')
  @RequirePermission('support.view')
  attachment(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.forms.enquiryAttachment(user, id);
  }

  // Vendor applications
  @Get('vendor-applications')
  @RequirePermission('vendors.view')
  @ApiQuery({
    name: 'status',
    required: false,
    enum: VENDOR_APPLICATION_STATUSES,
  })
  @ApiQuery({ name: 'q', required: false })
  @ApiQuery({ name: 'page', required: false })
  vendorApplications(
    @Query('status') status?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
  ) {
    return this.forms.vendorApplicationList({
      status: oneOf(status, VENDOR_APPLICATION_STATUSES, 'status'),
      q: one(q?.slice(0, 100)),
      page: pageOf(page),
    });
  }

  @Patch('vendor-applications/:id')
  @RequirePermission('vendors.edit')
  reviewVendorApplication(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReviewVendorApplicationDto,
  ) {
    return this.forms.reviewVendorApplication(user, id, body);
  }

  @Get('vendor-applications/:id/documents/:index')
  @RequirePermission('vendors.view')
  @ApiOperation({
    summary: 'A 5-minute link to one uploaded document (0-based index)',
  })
  vendorDocument(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('index', ParseIntPipe) index: number,
  ) {
    return this.forms.vendorDocumentLink(user, id, index);
  }
}
