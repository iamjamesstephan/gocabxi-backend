import { Module } from '@nestjs/common';
import {
  AdminFormsController,
  PublicFormsController,
} from './forms.controllers.js';
import { FormsService } from './forms.service.js';
import { TurnstileService } from './spam-guard.js';

@Module({
  controllers: [PublicFormsController, AdminFormsController],
  providers: [FormsService, TurnstileService],
})
export class FormsModule {}
