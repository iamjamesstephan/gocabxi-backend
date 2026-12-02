import { Module } from '@nestjs/common';
import { DistanceService } from '../maps/distance.service.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { QuotesController } from './quotes.controller.js';
import { QuotesService } from './quotes.service.js';

@Module({
  imports: [PricingModule],
  controllers: [QuotesController],
  providers: [QuotesService, DistanceService],
  exports: [QuotesService],
})
export class QuotesModule {}
