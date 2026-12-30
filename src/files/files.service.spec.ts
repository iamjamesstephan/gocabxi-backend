import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { S3Disk, type StorageDisk } from '@nestjs/storage';
import { FilesService } from './files.service.js';
import { storageOptions } from './storage.config.js';

const config = (env: Record<string, string>) =>
  ({ get: (k: string) => env[k] }) as unknown as ConfigService;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('file storage', () => {
  it('uses R2 when its settings are there', () => {
    const { disks } = storageOptions(
      config({
        R2_ACCOUNT_ID: '0'.repeat(32),
        R2_ACCESS_KEY_ID: 'a',
        R2_SECRET_ACCESS_KEY: 'b',
        R2_BUCKET: 'gocabxi-files',
      }),
    );
    expect(disks!.files).toBeInstanceOf(S3Disk);
  });

  it('refuses uploads with 503 when R2 is not set', async () => {
    const files = new FilesService(
      storageOptions(config({})).disks!.files as StorageDisk,
    );
    await expect(
      files.store('photo', { buffer: PNG, size: PNG.length }, 'photos'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(await files.photoUrl('photos/x.png')).toBeNull();
  });
});
