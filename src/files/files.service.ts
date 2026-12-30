import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  Logger,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { detectContentType, StorageDisk } from '@nestjs/storage';
import { isConfigured } from './storage.config.js';

export type FileKind = 'photo' | 'document' | 'resume';

/** Checked from the file's bytes, never the name or the type the app claims. */
const TYPES: Record<FileKind, Record<string, string>> = {
  photo: { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' },
  resume: { 'application/pdf': '.pdf' },
  document: {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'application/pdf': '.pdf',
  },
};
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** Photo links last an hour (shown in lists); document links five minutes. */
const LINK_MINUTES: Record<FileKind, number> = {
  photo: 60,
  document: 5,
  resume: 5,
};

export interface StoredFile {
  key: string;
  contentType: string;
  sizeBytes: number;
}

/** The upload as multer hands it over (memory storage). */
export interface UploadedBytes {
  buffer: Buffer;
  size: number;
}

@Injectable()
export class FilesService {
  private readonly logger = new Logger('Files');

  constructor(private readonly disk: StorageDisk) {}

  /** Checks type and size, then stores the file under `prefix` with a random name. */
  async store(
    kind: FileKind,
    file: UploadedBytes | undefined,
    prefix: string,
  ): Promise<StoredFile> {
    this.ensureConfigured();
    if (!file?.buffer?.length) throw new BadRequestException('Attach a file');
    if (file.size > MAX_FILE_BYTES)
      throw new PayloadTooLargeException('Files can be at most 5 MB');
    const contentType = detectContentType(file.buffer);
    const extension = contentType ? TYPES[kind][contentType] : undefined;
    if (!contentType || !extension) {
      throw new UnsupportedMediaTypeException(
        kind === 'photo'
          ? 'Photos must be JPEG, PNG or WebP'
          : kind === 'resume'
            ? 'Resumes must be PDF'
            : 'Documents must be PDF, JPEG, PNG or WebP',
      );
    }
    const key = `${prefix}/${randomUUID()}${extension}`;
    await this.disk.put(key, file.buffer, {
      contentType,
      contentLength: file.buffer.length,
    });
    return { key, contentType, sizeBytes: file.buffer.length };
  }

  /** A short-lived link to view the file; nothing in the bucket is public. */
  async link(key: string, kind: FileKind) {
    this.ensureConfigured();
    const minutes = LINK_MINUTES[kind];
    return {
      url: await this.disk.signedUrl(key, { expiresIn: `${minutes}m` }),
      expiresAt: new Date(Date.now() + minutes * 60_000),
    };
  }

  /** For views: the photo link, or null (never fails the page over a photo). */
  async photoUrl(key: string | null | undefined) {
    if (!key || !isConfigured(this.disk)) return null;
    try {
      return (await this.link(key, 'photo')).url;
    } catch (error) {
      this.logger.warn(`Photo link failed: ${message(error)}`);
      return null;
    }
  }

  /** Removes files no longer referenced. Logged, never thrown: the change already happened. */
  async remove(keys: (string | null | undefined)[]) {
    const list = keys.filter((k): k is string => !!k);
    if (list.length === 0 || !isConfigured(this.disk)) return;
    try {
      await this.disk.delete(list);
    } catch (error) {
      this.logger.warn(
        `Could not delete ${list.length} file(s): ${message(error)}`,
      );
    }
  }

  private ensureConfigured() {
    if (!isConfigured(this.disk)) {
      this.logger.error(
        'File storage is not configured: set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET',
      );
      throw new ServiceUnavailableException('File upload is not available');
    }
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
