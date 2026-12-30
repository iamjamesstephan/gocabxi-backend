import { Module } from '@nestjs/common';
import { RefundsModule } from '../refunds/refunds.module.js';
import {
  AdminCreditNotesController,
  CustomerCreditNotesController,
} from './credit-notes.controllers.js';
import { CreditNotesService } from './credit-notes.service.js';

@Module({
  imports: [RefundsModule],
  controllers: [AdminCreditNotesController, CustomerCreditNotesController],
  providers: [CreditNotesService],
  exports: [CreditNotesService],
})
export class CreditNotesModule {}
