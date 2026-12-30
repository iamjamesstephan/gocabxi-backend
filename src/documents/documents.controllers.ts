import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  applyDecorators,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
  type Type,
} from '@nestjs/common';
import {
  FileFieldsInterceptor,
  FileInterceptor,
} from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { MAX_FILE_BYTES, type UploadedBytes } from '../files/files.service.js';
import type { OwnerType } from './document-types.js';
import { DocumentsService } from './documents.service.js';
import { PhotosService } from './photos.service.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class UploadDocumentDto {
  @ApiProperty({
    example: 'driving_licence',
    description: 'See GET /document-types',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  type!: string;

  @ApiPropertyOptional({ example: 'TN0120200012345' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  documentNumber?: string;

  @ApiPropertyOptional({ example: '2020-03-01' })
  @IsOptional()
  @Matches(DATE, { message: 'issueDate must be a date (YYYY-MM-DD)' })
  issueDate?: string;

  @ApiPropertyOptional({
    example: '2040-02-28',
    description: 'Required for licence, insurance, permit, fitness, PUC',
  })
  @IsOptional()
  @Matches(DATE, { message: 'expiryDate must be a date (YYYY-MM-DD)' })
  expiryDate?: string;
}

export class RejectDocumentDto {
  @ApiProperty({ example: 'The photo is blurred; upload a clear scan' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

const multerLimits = { limits: { fileSize: MAX_FILE_BYTES, files: 2 } };

/** multipart/form-data: `file` (front, required), `back` (optional) and the details. */
const DocumentUpload = () =>
  applyDecorators(
    UseInterceptors(
      FileFieldsInterceptor(
        [
          { name: 'file', maxCount: 1 },
          { name: 'back', maxCount: 1 },
        ],
        multerLimits,
      ),
    ),
    ApiConsumes('multipart/form-data'),
    ApiBody({
      schema: {
        type: 'object',
        required: ['type', 'file'],
        properties: {
          type: { type: 'string', example: 'driving_licence' },
          documentNumber: { type: 'string' },
          issueDate: { type: 'string', example: '2020-03-01' },
          expiryDate: { type: 'string', example: '2040-02-28' },
          file: {
            type: 'string',
            format: 'binary',
            description: 'Front (PDF, JPEG, PNG or WebP; max 5 MB)',
          },
          back: {
            type: 'string',
            format: 'binary',
            description: 'Back side, if any',
          },
        },
      },
    }),
  );

const PhotoUpload = () =>
  applyDecorators(
    UseInterceptors(FileInterceptor('file', multerLimits)),
    ApiConsumes('multipart/form-data'),
    ApiBody({
      schema: {
        type: 'object',
        required: ['file'],
        properties: {
          file: {
            type: 'string',
            format: 'binary',
            description: 'JPEG, PNG or WebP; max 5 MB',
          },
        },
      },
    }),
  );

type Files = { file?: UploadedBytes[]; back?: UploadedBytes[] };
const parts = (f: Files | undefined) => ({
  front: f?.file?.[0],
  back: f?.back?.[0],
});
const SIDE = { name: 'side', enum: ['front', 'back'] };

/** Which of the document types there are, for the upload form. */
@ApiTags('documents')
@ApiBearerAuth()
@Can.Anyone()
@Controller({ path: 'document-types', version: '1' })
export class DocumentTypesController {
  constructor(private readonly docs: DocumentsService) {}

  @Get()
  types() {
    return this.docs.types();
  }
}

/** The vendor's own documents; changes by the Vendor Admin only. */
@ApiTags('vendor portal: documents')
@ApiBearerAuth()
@Can.Anyone() // the service checks vendor membership
@Controller({ path: 'vendor/documents', version: '1' })
export class VendorOwnDocumentsController {
  constructor(private readonly docs: DocumentsService) {}

  @Get()
  @ApiQuery({ name: 'history', required: false, type: Boolean })
  list(@CurrentUser() user: AuthUser, @Query('history') history?: string) {
    return this.docs.list(
      { as: 'vendor', user },
      'vendor',
      null,
      history === 'true',
    );
  }

  @Post()
  @DocumentUpload()
  upload(
    @CurrentUser() user: AuthUser,
    @Body() body: UploadDocumentDto,
    @UploadedFiles() files?: Files,
  ) {
    return this.docs.upload(
      { as: 'vendor', user },
      'vendor',
      null,
      body,
      parts(files),
    );
  }

  /** A 5-minute link to view the file. */
  @Get(':documentId/files/:side')
  @ApiQuery({ ...SIDE, required: false })
  file(
    @CurrentUser() user: AuthUser,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Param('side') side: string,
  ) {
    return this.docs.fileLink(
      { as: 'vendor', user },
      'vendor',
      null,
      documentId,
      side,
    );
  }

  /** Only before GoCabxi verifies it. */
  @Delete(':documentId')
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('documentId', ParseUUIDPipe) documentId: string,
  ) {
    await this.docs.remove({ as: 'vendor', user }, 'vendor', null, documentId);
  }
}

/** Documents of the vendor's drivers or vehicles. */
function vendorFleetDocuments(type: 'driver' | 'vehicle'): Type<unknown> {
  const module = type === 'driver' ? 'drivers' : 'vehicles';

  @ApiTags(`vendor portal: ${module}`)
  @ApiBearerAuth()
  @Controller({ path: `vendor/${module}/:ownerId/documents`, version: '1' })
  class VendorFleetDocumentsController {
    constructor(readonly docs: DocumentsService) {}

    @Get()
    @RequirePermission(`${module}.view`)
    @ApiQuery({ name: 'history', required: false, type: Boolean })
    list(
      @CurrentUser() user: AuthUser,
      @Param('ownerId', ParseUUIDPipe) ownerId: string,
      @Query('history') history?: string,
    ) {
      return this.docs.list(
        { as: 'vendor', user },
        type,
        ownerId,
        history === 'true',
      );
    }

    @Post()
    @RequirePermission(`${module}.edit`)
    @DocumentUpload()
    upload(
      @CurrentUser() user: AuthUser,
      @Param('ownerId', ParseUUIDPipe) ownerId: string,
      @Body() body: UploadDocumentDto,
      @UploadedFiles() files?: Files,
    ) {
      return this.docs.upload(
        { as: 'vendor', user },
        type,
        ownerId,
        body,
        parts(files),
      );
    }

    @Get(':documentId/files/:side')
    @RequirePermission(`${module}.view`)
    file(
      @CurrentUser() user: AuthUser,
      @Param('ownerId', ParseUUIDPipe) ownerId: string,
      @Param('documentId', ParseUUIDPipe) documentId: string,
      @Param('side') side: string,
    ) {
      return this.docs.fileLink(
        { as: 'vendor', user },
        type,
        ownerId,
        documentId,
        side,
      );
    }

    @Delete(':documentId')
    @HttpCode(204)
    @RequirePermission(`${module}.edit`)
    async remove(
      @CurrentUser() user: AuthUser,
      @Param('ownerId', ParseUUIDPipe) ownerId: string,
      @Param('documentId', ParseUUIDPipe) documentId: string,
    ) {
      await this.docs.remove({ as: 'vendor', user }, type, ownerId, documentId);
    }
  }
  Object.defineProperty(VendorFleetDocumentsController, 'name', {
    value: `Vendor${type === 'driver' ? 'Driver' : 'Vehicle'}DocumentsController`,
  });
  return VendorFleetDocumentsController;
}

/** Staff: documents of a vendor, driver or vehicle, and their verification. */
function adminDocuments(type: OwnerType): Type<unknown> {
  const module =
    type === 'vendor' ? 'vendors' : type === 'driver' ? 'drivers' : 'vehicles';

  @ApiTags(`admin: ${module}`)
  @ApiBearerAuth()
  @Controller({ path: `admin/${module}/:ownerId/documents`, version: '1' })
  class AdminDocumentsController {
    constructor(readonly docs: DocumentsService) {}

    @Get()
    @RequirePermission(`${module}.view`)
    @ApiQuery({ name: 'history', required: false, type: Boolean })
    list(
      @CurrentUser() user: AuthUser,
      @Param('ownerId', ParseUUIDPipe) ownerId: string,
      @Query('history') history?: string,
    ) {
      return this.docs.list(
        { as: 'staff', user },
        type,
        ownerId,
        history === 'true',
      );
    }

    /** Staff can upload for the vendor (e.g. while onboarding it). */
    @Post()
    @RequirePermission(`${module}.edit`)
    @DocumentUpload()
    upload(
      @CurrentUser() user: AuthUser,
      @Param('ownerId', ParseUUIDPipe) ownerId: string,
      @Body() body: UploadDocumentDto,
      @UploadedFiles() files?: Files,
    ) {
      return this.docs.upload(
        { as: 'staff', user },
        type,
        ownerId,
        body,
        parts(files),
      );
    }

    /** A 5-minute link to view the file. Audited. */
    @Get(':documentId/files/:side')
    @RequirePermission(`${module}.view`)
    file(
      @CurrentUser() user: AuthUser,
      @Param('ownerId', ParseUUIDPipe) ownerId: string,
      @Param('documentId', ParseUUIDPipe) documentId: string,
      @Param('side') side: string,
    ) {
      return this.docs.fileLink(
        { as: 'staff', user },
        type,
        ownerId,
        documentId,
        side,
      );
    }

    @Post(':documentId/verify')
    @HttpCode(200)
    @RequirePermission(`${module}.approve`)
    verify(
      @CurrentUser() user: AuthUser,
      @Param('documentId', ParseUUIDPipe) documentId: string,
    ) {
      return this.docs.verify(user, type, documentId);
    }

    @Post(':documentId/reject')
    @HttpCode(200)
    @RequirePermission(`${module}.reject`)
    reject(
      @CurrentUser() user: AuthUser,
      @Param('documentId', ParseUUIDPipe) documentId: string,
      @Body() body: RejectDocumentDto,
    ) {
      return this.docs.reject(user, type, documentId, body.reason);
    }
  }
  Object.defineProperty(AdminDocumentsController, 'name', {
    value: `Admin${module[0].toUpperCase()}${module.slice(1)}DocumentsController`,
  });
  return AdminDocumentsController;
}

/** Staff: documents waiting for review, across vendors. */
@ApiTags('admin: documents')
@ApiBearerAuth()
@Can.Anyone() // the service lets staff through and filters by permission
@Controller({ path: 'admin/documents', version: '1' })
export class AdminDocumentQueueController {
  constructor(private readonly docs: DocumentsService) {}

  @Get()
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['pending', 'verified', 'rejected', 'replaced'],
  })
  @ApiQuery({
    name: 'ownerType',
    required: false,
    enum: ['vendor', 'driver', 'vehicle'],
  })
  @ApiQuery({ name: 'vendorId', required: false })
  queue(
    @CurrentUser() user: AuthUser,
    @Query('status') status?: string,
    @Query('ownerType') ownerType?: string,
    @Query('vendorId') vendorId?: string,
  ) {
    return this.docs.queue(user, { status, ownerType, vendorId });
  }
}

/** The signed-in user's own profile photo (customers, drivers, staff). */
@ApiTags('profile')
@ApiBearerAuth()
@Can.Anyone()
@Controller({ path: 'me/photo', version: '1' })
export class MyPhotoController {
  constructor(private readonly photos: PhotosService) {}

  /** A 1-hour link to the photo. */
  @Get()
  get(@CurrentUser() user: AuthUser) {
    return this.photos.myPhoto(user);
  }

  @Put()
  @PhotoUpload()
  set(@CurrentUser() user: AuthUser, @UploadedFile() file?: UploadedBytes) {
    return this.photos.setMine(user, file);
  }

  @Delete()
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser) {
    await this.photos.removeMine(user);
  }
}

@ApiTags('vendor portal: drivers')
@ApiBearerAuth()
@Controller({ path: 'vendor/drivers/:id/photo', version: '1' })
export class VendorDriverPhotoController {
  constructor(private readonly photos: PhotosService) {}

  @Put()
  @RequirePermission('drivers.edit')
  @PhotoUpload()
  set(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file?: UploadedBytes,
  ) {
    return this.photos.setDriverPhoto(user, id, file);
  }
}

@ApiTags('vendor portal: vehicles')
@ApiBearerAuth()
@Controller({ path: 'vendor/vehicles/:id/photo', version: '1' })
export class VendorVehiclePhotoController {
  constructor(private readonly photos: PhotosService) {}

  @Put()
  @RequirePermission('vehicles.edit')
  @PhotoUpload()
  set(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file?: UploadedBytes,
  ) {
    return this.photos.setVehiclePhoto(user, id, file);
  }
}

export const DOCUMENT_CONTROLLERS = [
  DocumentTypesController,
  VendorOwnDocumentsController,
  vendorFleetDocuments('driver'),
  vendorFleetDocuments('vehicle'),
  adminDocuments('vendor'),
  adminDocuments('driver'),
  adminDocuments('vehicle'),
  AdminDocumentQueueController,
  MyPhotoController,
  VendorDriverPhotoController,
  VendorVehiclePhotoController,
];
