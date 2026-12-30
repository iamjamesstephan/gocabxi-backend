import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StorageModule } from '@nestjs/storage';
import { FilesService } from './files.service.js';
import { storageOptions } from './storage.config.js';

@Global()
@Module({
  imports: [
    StorageModule.forRootAsync({
      inject: [ConfigService],
      useFactory: storageOptions,
    }),
  ],
  providers: [FilesService],
  exports: [FilesService],
})
export class FilesModule {}
