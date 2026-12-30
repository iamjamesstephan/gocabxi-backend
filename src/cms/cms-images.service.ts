import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { serveFile, StorageDisk } from '@nestjs/storage';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/auth-user.js';
import type { Database } from '../database/database.module.js';
import {
  cmsAuthors,
  cmsBanners,
  cmsImages,
  cmsPages,
  cmsPlaces,
  cmsPosts,
  cmsSeo,
  cmsTestimonials,
} from '../database/schema.js';
import { FilesService, type UploadedBytes } from '../files/files.service.js';
import { isConfigured } from '../files/storage.config.js';
import { imagePath } from './cms-content.js';

export interface ImageRef {
  id: string;
  url: string;
  alt: string | null;
}

/** Website images: uploaded by staff, public, cached for a year (names never change). */
@Injectable()
export class CmsImagesService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly files: FilesService,
    private readonly disk: StorageDisk,
  ) {}

  async upload(user: AuthUser, file: UploadedBytes | undefined, alt?: string) {
    const id = randomUUID();
    const stored = await this.files.store('photo', file, `cms/${id}`);
    try {
      const [row] = await this.db
        .insert(cmsImages)
        .values({
          id,
          key: stored.key,
          contentType: stored.contentType,
          sizeBytes: stored.sizeBytes,
          alt: alt?.trim() || null,
          uploadedBy: user.id,
        })
        .returning();
      return this.view(row);
    } catch (error) {
      await this.files.remove([stored.key]);
      throw error;
    }
  }

  async list() {
    const rows = await this.db
      .select()
      .from(cmsImages)
      .orderBy(desc(cmsImages.createdAt))
      .limit(500);
    return rows.map((r) => this.view(r));
  }

  async setAlt(id: string, alt?: string) {
    const [row] = await this.db
      .update(cmsImages)
      .set({ alt: alt?.trim() || null })
      .where(eq(cmsImages.id, id))
      .returning();
    if (!row) throw new NotFoundException('Image not found');
    return this.view(row);
  }

  /** Refused while any content shows it. */
  async remove(id: string) {
    const [image] = await this.db
      .select()
      .from(cmsImages)
      .where(eq(cmsImages.id, id));
    if (!image) throw new NotFoundException('Image not found');
    const like = `%${id}%`;
    const uses = await Promise.all([
      this.db
        .select({ n: sql<number>`count(*)::int` })
        .from(cmsPosts)
        .where(
          sql`${cmsPosts.featuredImageId} = ${id} or ${cmsPosts.html} like ${like} or ${cmsPosts.seo}::text like ${like}`,
        ),
      this.db
        .select({ n: sql<number>`count(*)::int` })
        .from(cmsPages)
        .where(
          sql`${cmsPages.draft}::text like ${like} or coalesce(${cmsPages.live}::text, '') like ${like}`,
        ),
      this.db
        .select({ n: sql<number>`count(*)::int` })
        .from(cmsPlaces)
        .where(
          sql`${cmsPlaces.imageId} = ${id} or ${cmsPlaces.html} like ${like} or ${cmsPlaces.seo}::text like ${like}`,
        ),
      this.db
        .select({ n: sql<number>`count(*)::int` })
        .from(cmsBanners)
        .where(
          sql`${cmsBanners.imageId} = ${id} or ${cmsBanners.mobileImageId} = ${id}`,
        ),
      this.db
        .select({ n: sql<number>`count(*)::int` })
        .from(cmsTestimonials)
        .where(eq(cmsTestimonials.photoId, id)),
      this.db
        .select({ n: sql<number>`count(*)::int` })
        .from(cmsAuthors)
        .where(eq(cmsAuthors.photoId, id)),
      this.db
        .select({ n: sql<number>`count(*)::int` })
        .from(cmsSeo)
        .where(sql`${cmsSeo.seo}::text like ${like}`),
    ]);
    if (uses.some(([u]) => u.n > 0))
      throw new ConflictException(
        'This image is used in content; remove it there first',
      );
    await this.db.delete(cmsImages).where(eq(cmsImages.id, id));
    await this.files.remove([image.key]);
  }

  /** `id.jpg` → the file, cached publicly for a year (keys never change). */
  async serve(file: string, req: unknown, res: unknown) {
    const id = /^([0-9a-f-]{36})\.(jpg|png|webp)$/.exec(file)?.[1];
    if (!id) throw new NotFoundException('Image not found');
    const [image] = await this.db
      .select({ key: cmsImages.key })
      .from(cmsImages)
      .where(eq(cmsImages.id, id));
    if (!image) throw new NotFoundException('Image not found');
    if (!isConfigured(this.disk))
      throw new ServiceUnavailableException('File upload is not available');
    return serveFile(this.disk, image.key, {
      req,
      res,
      disposition: 'inline',
      cacheControl: 'public, max-age=31536000, immutable',
    });
  }

  /** Public references for the given image ids (unknown ids are left out). */
  async refs(ids: (string | null | undefined)[]) {
    const list = [...new Set(ids.filter((i): i is string => !!i))];
    const out = new Map<string, ImageRef>();
    if (list.length === 0) return out;
    const rows = await this.db
      .select()
      .from(cmsImages)
      .where(inArray(cmsImages.id, list));
    for (const r of rows) out.set(r.id, this.ref(r));
    return out;
  }

  private ref(r: typeof cmsImages.$inferSelect): ImageRef {
    return { id: r.id, url: imagePath(r.id, r.contentType), alt: r.alt };
  }

  private view(r: typeof cmsImages.$inferSelect) {
    return {
      ...this.ref(r),
      contentType: r.contentType,
      sizeBytes: r.sizeBytes,
      createdAt: r.createdAt,
    };
  }
}
