import { ConfigService } from '@nestjs/config';
import {
  InMemoryDisk,
  S3Disk,
  type StorageDisk,
  type StorageModuleOptions,
} from '@nestjs/storage';

/** The disk used when R2 isn't configured: uploads answer 503 instead of using it. */
const unconfigured = new WeakSet<StorageDisk>();
export const isConfigured = (disk: StorageDisk) => !unconfigured.has(disk);

/**
 * Cloudflare R2 (S3-compatible), one private bucket. Every file is reached
 * through a short-lived signed link; nothing is public.
 */
export function storageOptions(config: ConfigService): StorageModuleOptions {
  const get = (k: string) => config.get<string>(k)?.trim() || '';
  const accountId = get('R2_ACCOUNT_ID');
  if (!accountId) {
    const disk = new InMemoryDisk();
    unconfigured.add(disk);
    return { default: 'files', disks: { files: disk } };
  }
  return {
    default: 'files',
    disks: {
      files: new S3Disk({
        bucket: get('R2_BUCKET'),
        endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
        region: 'auto',
        credentials: {
          accessKeyId: get('R2_ACCESS_KEY_ID'),
          secretAccessKey: get('R2_SECRET_ACCESS_KEY'),
        },
        timeout: '30s',
      }),
    },
  };
}
