import { Module } from '@nestjs/common';
import {
  AdminCancellationPoliciesController,
  PublicCancellationPoliciesController,
} from './cancellation-policies.controllers.js';
import { CancellationPoliciesService } from './cancellation-policies.service.js';

@Module({
  controllers: [
    PublicCancellationPoliciesController,
    AdminCancellationPoliciesController,
  ],
  providers: [CancellationPoliciesService],
  exports: [CancellationPoliciesService],
})
export class CancellationModule {}
