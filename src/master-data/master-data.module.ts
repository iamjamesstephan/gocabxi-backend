import { Module } from '@nestjs/common';
import {
  AdminMasterDataController,
  PublicMasterDataController,
} from './master-data.controllers.js';
import { MasterDataService } from './master-data.service.js';

@Module({
  controllers: [PublicMasterDataController, AdminMasterDataController],
  providers: [MasterDataService],
  exports: [MasterDataService],
})
export class MasterDataModule {}
