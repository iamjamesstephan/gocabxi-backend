import { Module } from '@nestjs/common';
import { VendorsModule } from '../vendors/vendors.module.js';
import { DOCUMENT_CONTROLLERS } from './documents.controllers.js';
import { DocumentsService } from './documents.service.js';
import { PhotosService } from './photos.service.js';

@Module({
  imports: [VendorsModule],
  controllers: DOCUMENT_CONTROLLERS,
  providers: [DocumentsService, PhotosService],
})
export class DocumentsModule {}
