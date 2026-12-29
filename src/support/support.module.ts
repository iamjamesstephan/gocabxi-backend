import { Module } from '@nestjs/common';
import {
  AdminSupportController,
  SupportController,
} from './support.controllers.js';
import { SupportService } from './support.service.js';

@Module({
  controllers: [SupportController, AdminSupportController],
  providers: [SupportService],
  exports: [SupportService],
})
export class SupportModule {}
