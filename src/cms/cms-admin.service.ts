import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { Database } from '../database/database.module.js';
import { isUniqueViolation, pgErrorCode } from '../database/pg-errors.js';
import {
  cmsAuthors,
  cmsBanners,
  cmsCategories,
  cmsPages,
  cmsPlaces,
  cmsPosts,
  cmsSeo,
  cmsTestimonials,
} from '../database/schema.js';
import {
  cleanHtml,
  readingMinutes,
  SLUG,
  type PlaceKind,
  type PostKind,
  type Seo,
} from './cms-content.js';
import { STANDARD_PAGES } from './standard-pages.js';
import type {
  CreatePostDto,
  UpdatePageDto,
  UpdateSectionDto,
  PostStatusDto,
  SavePageDto,
  UpdatePostDto,
} from './cms.dto.js';

type Post = typeof cmsPosts.$inferSelect;

export interface PageContent {
  title: string;
  effectiveDate?: string;
  sections: { key: string; title?: string; html: string }[];
  data?: Record<string, unknown>;
  seo?: Seo;
}

/** The simple lists: categories, authors, banners, testimonials, places, SEO. */
export const COLLECTIONS = {
  categories: cmsCategories,
  authors: cmsAuthors,
  banners: cmsBanners,
  testimonials: cmsTestimonials,
  places: cmsPlaces,
  seo: cmsSeo,
} as const;
export type Collection = keyof typeof COLLECTIONS;

/** Staff editing website content (permission module `cms`). */
@Injectable()
export class CmsAdminService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  // --- Pages ------------------------------------------------------------------------

  async pages() {
    const rows = await this.db.select().from(cmsPages).orderBy(cmsPages.slug);
    return rows.map((p) => this.pageView(p));
  }

  async page(slug: string) {
    return this.pageView(await this.findPage(slug));
  }

  /** Saves the draft (creates the page the first time). The website sees it once published. */
  async savePage(user: AuthUser, slug: string, body: SavePageDto) {
    if (!SLUG.test(slug))
      throw new BadRequestException(
        'slug must be lower-case words joined by hyphens',
      );
    const keys = body.sections.map((s) => s.key);
    if (new Set(keys).size !== keys.length)
      throw new BadRequestException('Each section needs its own key');
    const draft: PageContent = {
      title: body.title.trim(),
      effectiveDate: body.effectiveDate,
      sections: body.sections.map((s) => ({
        key: s.key,
        title: s.title?.trim(),
        html: cleanHtml(s.html),
      })),
      data: body.data ?? {},
      seo: body.seo ?? {},
    };
    await this.guardRefs(() =>
      this.db
        .insert(cmsPages)
        .values({ slug, draft, updatedBy: user.id })
        .onConflictDoUpdate({
          target: cmsPages.slug,
          set: { draft, updatedBy: user.id, updatedAt: new Date() },
        }),
    );
    return this.page(slug);
  }

  /** Changes the title, effective date, details or SEO of the draft; sections stay. */
  async updatePage(user: AuthUser, slug: string, body: UpdatePageDto) {
    const page = await this.findPage(slug);
    const draft = { ...(page.draft as PageContent) };
    if (body.title !== undefined) draft.title = body.title.trim();
    if (body.effectiveDate !== undefined)
      draft.effectiveDate = body.effectiveDate;
    if (body.data !== undefined) draft.data = body.data;
    if (body.seo !== undefined) draft.seo = body.seo;
    await this.writeDraft(user, page.id, draft);
    return this.page(slug);
  }

  /** Edits one section of the draft. */
  async updateSection(
    user: AuthUser,
    slug: string,
    key: string,
    body: UpdateSectionDto,
  ) {
    const page = await this.findPage(slug);
    const draft = { ...(page.draft as PageContent) };
    const index = draft.sections.findIndex((s) => s.key === key);
    if (index < 0) throw new NotFoundException('This page has no such section');
    const current = draft.sections[index];
    draft.sections = draft.sections.map((s, i) =>
      i === index
        ? {
            ...current,
            ...(body.title !== undefined ? { title: body.title.trim() } : {}),
            ...(body.html !== undefined ? { html: cleanHtml(body.html) } : {}),
          }
        : s,
    );
    await this.writeDraft(user, page.id, draft);
    return this.page(slug);
  }

  private async writeDraft(user: AuthUser, id: string, draft: PageContent) {
    await this.db
      .update(cmsPages)
      .set({ draft, updatedBy: user.id, updatedAt: new Date() })
      .where(eq(cmsPages.id, id));
  }

  async publishPage(user: AuthUser, slug: string) {
    const page = await this.findPage(slug);
    await this.db.transaction(async (tx) => {
      await tx
        .update(cmsPages)
        .set({
          live: page.draft,
          publishedAt: new Date(),
          updatedBy: user.id,
          updatedAt: new Date(),
        })
        .where(eq(cmsPages.id, page.id));
      await recordAudit(tx, {
        action: 'cms.page_published',
        module: 'cms',
        actor: actor(user),
        entityType: 'cms_page',
        entityId: page.id,
        newValue: { slug },
      });
    });
    return this.page(slug);
  }

  async unpublishPage(user: AuthUser, slug: string) {
    const page = await this.findPage(slug);
    await this.db.transaction(async (tx) => {
      await tx
        .update(cmsPages)
        .set({ live: null, publishedAt: null, updatedAt: new Date() })
        .where(eq(cmsPages.id, page.id));
      await recordAudit(tx, {
        action: 'cms.page_unpublished',
        module: 'cms',
        actor: actor(user),
        entityType: 'cms_page',
        entityId: page.id,
        previousValue: { slug },
      });
    });
    return this.page(slug);
  }

  async deletePage(user: AuthUser, slug: string) {
    if (STANDARD_PAGES.has(slug))
      throw new ConflictException(
        'Standard pages cannot be deleted; unpublish it instead',
      );
    const page = await this.findPage(slug);
    await this.db.transaction(async (tx) => {
      await tx.delete(cmsPages).where(eq(cmsPages.id, page.id));
      await recordAudit(tx, {
        action: 'cms.page_deleted',
        module: 'cms',
        actor: actor(user),
        entityType: 'cms_page',
        entityId: page.id,
        previousValue: { slug },
      });
    });
  }

  // --- Posts (blog and media) ------------------------------------------------------

  async posts(kind: PostKind, filter: { status?: string; q?: string }) {
    const rows = await this.db
      .select()
      .from(cmsPosts)
      .where(
        and(
          eq(cmsPosts.kind, kind),
          filter.status === 'scheduled'
            ? and(
                eq(cmsPosts.status, 'published'),
                sql`${cmsPosts.publishAt} > now()`,
              )
            : filter.status
              ? eq(cmsPosts.status, filter.status)
              : undefined,
          filter.q
            ? or(
                ilike(cmsPosts.title, `%${filter.q}%`),
                ilike(cmsPosts.slug, `%${filter.q}%`),
              )
            : undefined,
        ),
      )
      .orderBy(desc(cmsPosts.updatedAt))
      .limit(500);
    return rows.map((p) => this.postView(p));
  }

  async post(kind: PostKind, id: string) {
    return this.postView(await this.findPost(kind, id));
  }

  async createPost(user: AuthUser, kind: PostKind, body: CreatePostDto) {
    await this.checkRefs(kind, body);
    const [row] = await this.guardRefs(() =>
      this.db
        .insert(cmsPosts)
        .values({
          ...this.postColumns(body),
          kind,
          slug: body.slug,
          title: body.title.trim(),
          createdBy: user.id,
          updatedBy: user.id,
        })
        .returning(),
    );
    return this.postView(row);
  }

  async updatePost(
    user: AuthUser,
    kind: PostKind,
    id: string,
    body: UpdatePostDto,
  ) {
    const post = await this.findPost(kind, id);
    await this.checkRefs(kind, body, post.id);
    const next = {
      ...this.postColumns(body),
      updatedBy: user.id,
      updatedAt: new Date(),
    };
    if (body.slug) Object.assign(next, { slug: body.slug });
    if (body.title) Object.assign(next, { title: body.title.trim() });
    // A published post must stay complete.
    if (post.status === 'published')
      this.checkPublishable({ ...post, ...next } as Post);
    await this.guardRefs(() =>
      this.db.update(cmsPosts).set(next).where(eq(cmsPosts.id, post.id)),
    );
    return this.post(kind, id);
  }

  /**
   * draft → review → published (a future `publishAt` schedules it); published
   * → draft unpublishes; anything → archived; archived → draft.
   */
  async setStatus(
    user: AuthUser,
    kind: PostKind,
    id: string,
    body: PostStatusDto,
  ) {
    const post = await this.findPost(kind, id);
    const allowed: Record<string, string[]> = {
      draft: ['review', 'published', 'archived'],
      review: ['draft', 'published', 'archived'],
      published: ['draft', 'archived', 'published'],
      archived: ['draft'],
    };
    if (!allowed[post.status].includes(body.status))
      throw new ConflictException(
        `A ${post.status} post cannot be moved to ${body.status}`,
      );
    const publishAt =
      body.status === 'published'
        ? body.publishAt
          ? new Date(body.publishAt)
          : post.status === 'published' && post.publishAt
            ? post.publishAt
            : new Date()
        : post.publishAt;
    if (body.status === 'published') this.checkPublishable(post);
    await this.db.transaction(async (tx) => {
      await tx
        .update(cmsPosts)
        .set({
          status: body.status,
          publishAt,
          updatedBy: user.id,
          updatedAt: new Date(),
        })
        .where(eq(cmsPosts.id, post.id));
      await recordAudit(tx, {
        action: 'cms.post_status',
        module: 'cms',
        actor: actor(user),
        entityType: 'cms_post',
        entityId: post.id,
        previousValue: { status: post.status },
        newValue: { status: body.status, publishAt },
      });
    });
    return this.post(kind, id);
  }

  /** A draft copy with a free slug (`…-copy`, `…-copy-2`). */
  async duplicate(user: AuthUser, kind: PostKind, id: string) {
    const post = await this.findPost(kind, id);
    const taken = new Set(
      (
        await this.db
          .select({ slug: cmsPosts.slug })
          .from(cmsPosts)
          .where(
            and(
              eq(cmsPosts.kind, kind),
              ilike(cmsPosts.slug, `${post.slug}-copy%`),
            ),
          )
      ).map((r) => r.slug),
    );
    let slug = `${post.slug}-copy`.slice(0, 120);
    for (let n = 2; taken.has(slug); n++) slug = `${post.slug}-copy-${n}`;
    const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = post;
    const [row] = await this.db
      .insert(cmsPosts)
      .values({
        ...rest,
        slug,
        title: `${post.title} (copy)`.slice(0, 200),
        status: 'draft',
        publishAt: null,
        featured: false,
        createdBy: user.id,
        updatedBy: user.id,
      })
      .returning();
    return this.postView(row);
  }

  /** Published posts are archived, not deleted. */
  async deletePost(user: AuthUser, kind: PostKind, id: string) {
    const post = await this.findPost(kind, id);
    if (post.status === 'published')
      throw new ConflictException('Unpublish or archive the post first');
    await this.db.transaction(async (tx) => {
      await tx.delete(cmsPosts).where(eq(cmsPosts.id, post.id));
      await recordAudit(tx, {
        action: 'cms.post_deleted',
        module: 'cms',
        actor: actor(user),
        entityType: 'cms_post',
        entityId: post.id,
        previousValue: { kind, slug: post.slug, title: post.title },
      });
    });
  }

  // --- Simple lists ------------------------------------------------------------------

  async list(
    name: Collection,
    filter: { kind?: string; placement?: string } = {},
  ) {
    const table = COLLECTIONS[name] as any;
    return this.db
      .select()
      .from(table as PgTable)
      .where(
        and(
          filter.kind && table.kind ? eq(table.kind, filter.kind) : undefined,
          filter.placement && table.placement
            ? eq(table.placement, filter.placement)
            : undefined,
        ),
      )
      .orderBy(
        ...(table.sortOrder ? [asc(table.sortOrder)] : []),
        table.path ? asc(table.path) : desc(table.createdAt),
      );
  }

  async create(name: Collection, values: Record<string, unknown>) {
    const table = COLLECTIONS[name] as any;
    this.checkWindow(values);
    const [row] = await this.guardRefs(() =>
      this.db
        .insert(table as PgTable)
        .values(this.clean(values))
        .returning(),
    );
    return row;
  }

  async update(name: Collection, id: string, values: Record<string, unknown>) {
    const table = COLLECTIONS[name] as any;
    const [current] = await this.db
      .select()
      .from(table as PgTable)
      .where(eq(table.id, id));
    if (!current) throw new NotFoundException('Not found');
    this.checkWindow({ ...current, ...values });
    const [row] = await this.guardRefs(() =>
      this.db
        .update(table as PgTable)
        .set({ ...this.clean(values), updatedAt: new Date() })
        .where(eq(table.id, id))
        .returning(),
    );
    return row;
  }

  async remove(name: Collection, id: string) {
    const table = COLLECTIONS[name] as any;
    const rows = await this.guardRefs(() =>
      this.db
        .delete(table as PgTable)
        .where(eq(table.id, id))
        .returning({ id: table.id }),
    );
    if (rows.length === 0) throw new NotFoundException('Not found');
  }

  /** Routes and destinations share a table: `kind` is set by the route. */
  createPlace(kind: PlaceKind, values: Record<string, unknown>) {
    if (kind === 'route' && (!values.fromName || !values.toName))
      throw new BadRequestException('A route needs fromName and toName');
    return this.create('places', { ...values, kind });
  }

  // --- Helpers ----------------------------------------------------------------------

  private clean(values: Record<string, unknown>) {
    const out: Record<string, unknown> = { ...values };
    if (typeof out.html === 'string') out.html = cleanHtml(out.html);
    for (const k of ['startsAt', 'endsAt'])
      if (typeof out[k] === 'string') out[k] = new Date(out[k] as string);
    return out;
  }

  private checkWindow(v: Record<string, unknown>) {
    if (
      v.startsAt &&
      v.endsAt &&
      new Date(v.endsAt as string) <= new Date(v.startsAt as string)
    )
      throw new BadRequestException('endsAt must be after startsAt');
  }

  private postColumns(body: UpdatePostDto) {
    const out: Partial<Post> = {};
    if (body.excerpt !== undefined) out.excerpt = body.excerpt.trim() || null;
    if (body.html !== undefined) {
      out.html = cleanHtml(body.html);
      out.readingMinutes = readingMinutes(out.html);
    }
    for (const k of [
      'featuredImageId',
      'categoryId',
      'authorId',
      'featured',
      'mediaType',
      'source',
      'externalUrl',
      'relatedPostIds',
      'seo',
    ] as const)
      if (body[k] !== undefined) (out as any)[k] = body[k];
    if (body.tags)
      out.tags = [
        ...new Set(
          body.tags.map((t) => t.trim().toLowerCase()).filter(Boolean),
        ),
      ];
    return out;
  }

  /** The category is of the same kind; related posts exist, of the same kind. */
  private async checkRefs(
    kind: PostKind,
    body: UpdatePostDto,
    selfId?: string,
  ) {
    if (body.categoryId) {
      const [c] = await this.db
        .select({ kind: cmsCategories.kind })
        .from(cmsCategories)
        .where(eq(cmsCategories.id, body.categoryId));
      if (!c || c.kind !== kind)
        throw new BadRequestException(`categoryId must be a ${kind} category`);
    }
    if (body.relatedPostIds?.length) {
      const ids = [...new Set(body.relatedPostIds)];
      if (selfId && ids.includes(selfId))
        throw new BadRequestException('A post cannot be related to itself');
      const found = await this.db
        .select({ id: cmsPosts.id })
        .from(cmsPosts)
        .where(and(eq(cmsPosts.kind, kind), inArray(cmsPosts.id, ids)));
      if (found.length !== ids.length)
        throw new BadRequestException(`relatedPostIds must be ${kind} posts`);
    }
  }

  /** What the website needs before a post goes live. */
  private checkPublishable(p: Post) {
    const missing: string[] = [];
    if (!p.excerpt) missing.push('excerpt');
    if (p.kind === 'blog') {
      if (!p.html) missing.push('html');
      if (!p.featuredImageId) missing.push('featuredImageId');
      if (!p.categoryId) missing.push('categoryId');
      if (!p.authorId) missing.push('authorId');
    } else if (!p.html && !p.externalUrl) missing.push('html or externalUrl');
    if (missing.length)
      throw new BadRequestException(
        `Before publishing, add: ${missing.join(', ')}`,
      );
  }

  /** Unknown images/categories/authors and taken slugs as clear 4xx errors. */
  private async guardRefs<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (isUniqueViolation(error))
        throw new ConflictException('That slug, path or name is already used');
      if (pgErrorCode(error) === '23503')
        throw new BadRequestException(
          'An image, category or author given does not exist, or it is still in use',
        );
      throw error;
    }
  }

  private async findPage(slug: string) {
    const [page] = await this.db
      .select()
      .from(cmsPages)
      .where(eq(cmsPages.slug, slug));
    if (!page) throw new NotFoundException('Page not found');
    return page;
  }

  private async findPost(kind: PostKind, id: string) {
    const [post] = await this.db
      .select()
      .from(cmsPosts)
      .where(and(eq(cmsPosts.id, id), eq(cmsPosts.kind, kind)));
    if (!post) throw new NotFoundException('Post not found');
    return post;
  }

  private pageView(p: typeof cmsPages.$inferSelect) {
    return {
      slug: p.slug,
      draft: p.draft as PageContent,
      live: p.live as PageContent | null,
      published: p.live !== null,
      hasUnpublishedChanges:
        p.live === null || JSON.stringify(p.live) !== JSON.stringify(p.draft),
      publishedAt: p.publishedAt,
      updatedAt: p.updatedAt,
    };
  }

  private postView(p: Post) {
    const scheduled =
      p.status === 'published' && !!p.publishAt && p.publishAt > new Date();
    return {
      ...p,
      displayStatus: scheduled ? 'scheduled' : p.status,
      createdBy: undefined,
      updatedBy: undefined,
    };
  }
}

const actor = (u: AuthUser) => ({
  userId: u.id,
  roles: u.roles.map((r) => r.key),
});
