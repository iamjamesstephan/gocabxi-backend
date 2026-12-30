import { Module } from '@nestjs/common';
import { CmsAdminService } from './cms-admin.service.js';
import { CmsImagesService } from './cms-images.service.js';
import { CmsPublicService } from './cms-public.service.js';
import { AdminCmsController, ContentController } from './cms.controllers.js';

@Module({
  controllers: [AdminCmsController, ContentController],
  providers: [CmsAdminService, CmsImagesService, CmsPublicService],
})
export class CmsModule {}
