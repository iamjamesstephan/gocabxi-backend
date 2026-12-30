import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  and,
  arrayContains,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { Database } from '../database/database.module.js';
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
import type { PageContent } from './cms-admin.service.js';
import {
  indexable,
  type PlaceKind,
  type PostKind,
  type Seo,
} from './cms-content.js';
import { CmsImagesService, type ImageRef } from './cms-images.service.js';

type Post = typeof cmsPosts.$inferSelect;
type Place = typeof cmsPlaces.$inferSelect;

/** Live and published now: scheduled posts appear when their time comes. */
const livePost = (kind: PostKind): SQL =>
  and(
    eq(cmsPosts.kind, kind),
    eq(cmsPosts.status, 'published'),
    lte(cmsPosts.publishAt, sql`now()`),
  )!;

/** What the public website reads: published content only. */
@Injectable()
export class CmsPublicService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly images: CmsImagesService,
  ) {}

  async page(slug: string) {
    const [page] = await this.db
      .select()
      .from(cmsPages)
      .where(and(eq(cmsPages.slug, slug), isNotNull(cmsPages.live)));
    if (!page) throw new NotFoundException('Page not found');
    const live = page.live as PageContent;
    const refs = await this.images.refs([live.seo?.ogImageId]);
    return {
      slug: page.slug,
      title: live.title,
      effectiveDate: live.effectiveDate ?? null,
      sections: live.sections,
      data: live.data ?? {},
      seo: this.seo(live.seo, refs),
      lastUpdated: page.publishedAt,
    };
  }

  async posts(
    kind: PostKind,
    filter: {
      category?: string;
      tag?: string;
      q?: string;
      featured?: boolean;
      page: number;
      pageSize: number;
    },
  ) {
    const where = and(
      livePost(kind),
      filter.featured ? eq(cmsPosts.featured, true) : undefined,
      filter.tag
        ? arrayContains(cmsPosts.tags, [filter.tag.toLowerCase()])
        : undefined,
      filter.q
        ? or(
            ilike(cmsPosts.title, `%${filter.q}%`),
            ilike(cmsPosts.excerpt, `%${filter.q}%`),
          )
        : undefined,
      filter.category
        ? sql`${cmsPosts.categoryId} = (select ${cmsCategories.id} from ${cmsCategories}
            where ${cmsCategories.kind} = ${kind} and ${cmsCategories.slug} = ${filter.category})`
        : undefined,
    );
    const [{ total }] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(cmsPosts)
      .where(where);
    const rows = await this.db
      .select()
      .from(cmsPosts)
      .where(where)
      .orderBy(desc(cmsPosts.publishAt))
      .limit(filter.pageSize)
      .offset((filter.page - 1) * filter.pageSize);
    return {
      items: await this.cards(rows),
      page: filter.page,
      pageSize: filter.pageSize,
      total,
    };
  }

  async post(kind: PostKind, slug: string) {
    const [post] = await this.db
      .select()
      .from(cmsPosts)
      .where(and(livePost(kind), eq(cmsPosts.slug, slug)));
    if (!post) throw new NotFoundException('Post not found');
    const ids = post.relatedPostIds as string[];
    const related = ids.length
      ? await this.db
          .select()
          .from(cmsPosts)
          .where(and(livePost(kind), inArray(cmsPosts.id, ids)))
      : [];
    const [card] = await this.cards([post]);
    const refs = await this.images.refs([(post.seo as Seo).ogImageId]);
    return {
      ...card,
      html: post.html,
      mediaType: post.mediaType,
      source: post.source,
      externalUrl: post.externalUrl,
      updatedAt: post.updatedAt,
      seo: this.seo(post.seo as Seo, refs, post.title, post.excerpt),
      related: await this.cards(
        ids
          .map((id) => related.find((r) => r.id === id))
          .filter((r): r is Post => !!r),
      ),
    };
  }

  /** Categories with at least one live post. */
  async categories(kind: PostKind) {
    return this.db
      .select({
        name: cmsCategories.name,
        slug: cmsCategories.slug,
        posts: sql<number>`count(${cmsPosts.id})::int`,
      })
      .from(cmsCategories)
      .innerJoin(
        cmsPosts,
        and(eq(cmsPosts.categoryId, cmsCategories.id), livePost(kind)),
      )
      .where(eq(cmsCategories.kind, kind))
      .groupBy(cmsCategories.id)
      .orderBy(asc(cmsCategories.sortOrder), asc(cmsCategories.name));
  }

  /** Active banners for a placement, within their dates. */
  async banners(placement: string) {
    const rows = await this.db
      .select()
      .from(cmsBanners)
      .where(
        and(
          eq(cmsBanners.placement, placement),
          eq(cmsBanners.isActive, true),
          or(isNull(cmsBanners.startsAt), lte(cmsBanners.startsAt, sql`now()`)),
          or(isNull(cmsBanners.endsAt), gt(cmsBanners.endsAt, sql`now()`)),
        ),
      )
      .orderBy(asc(cmsBanners.sortOrder));
    const refs = await this.images.refs(
      rows.flatMap((b) => [b.imageId, b.mobileImageId]),
    );
    return rows.map((b) => ({
      id: b.id,
      title: b.title,
      subtitle: b.subtitle,
      image: refs.get(b.imageId) ?? null,
      mobileImage: b.mobileImageId ? (refs.get(b.mobileImageId) ?? null) : null,
      linkUrl: b.linkUrl,
      ctaLabel: b.ctaLabel,
    }));
  }

  async testimonials() {
    const rows = await this.db
      .select()
      .from(cmsTestimonials)
      .where(eq(cmsTestimonials.isActive, true))
      .orderBy(asc(cmsTestimonials.sortOrder), desc(cmsTestimonials.createdAt));
    const refs = await this.images.refs(rows.map((t) => t.photoId));
    return rows.map((t) => ({
      id: t.id,
      name: t.name,
      location: t.location,
      rating: t.rating,
      quote: t.quote,
      photo: t.photoId ? (refs.get(t.photoId) ?? null) : null,
    }));
  }

  async places(kind: PlaceKind) {
    const rows = await this.db
      .select()
      .from(cmsPlaces)
      .where(and(eq(cmsPlaces.kind, kind), eq(cmsPlaces.isActive, true)))
      .orderBy(asc(cmsPlaces.sortOrder), asc(cmsPlaces.title));
    const refs = await this.images.refs(rows.map((p) => p.imageId));
    return rows.map((p) => this.placeCard(p, refs));
  }

  async place(kind: PlaceKind, slug: string) {
    const [p] = await this.db
      .select()
      .from(cmsPlaces)
      .where(
        and(
          eq(cmsPlaces.kind, kind),
          eq(cmsPlaces.slug, slug),
          eq(cmsPlaces.isActive, true),
        ),
      );
    if (!p) throw new NotFoundException('Not found');
    const seo = p.seo as Seo;
    const refs = await this.images.refs([p.imageId, seo.ogImageId]);
    return {
      ...this.placeCard(p, refs),
      html: p.html,
      seo: this.seo(seo, refs, p.title, p.summary),
      updatedAt: p.updatedAt,
    };
  }

  /** SEO set for a website path (home, listing pages). */
  async seoFor(path: string) {
    if (!/^\/[a-z0-9\-/]*$/.test(path))
      throw new BadRequestException(
        'path must be a website path like / or /blog',
      );
    const [row] = await this.db
      .select()
      .from(cmsSeo)
      .where(eq(cmsSeo.path, path));
    if (!row) throw new NotFoundException('No SEO set for this path');
    const seo = row.seo as Seo;
    return { path, ...this.seo(seo, await this.images.refs([seo.ogImageId])) };
  }

  /**
   * Every indexable website path with its last change, for sitemap.xml:
   * `/{page}`, `/blog/{slug}`, `/media/{slug}`, `/routes/{slug}`, `/destinations/{slug}`,
   * plus SEO paths.
   */
  async sitemap() {
    const [pages, posts, places, paths] = await Promise.all([
      this.db.select().from(cmsPages).where(isNotNull(cmsPages.live)),
      this.db
        .select({
          kind: cmsPosts.kind,
          slug: cmsPosts.slug,
          seo: cmsPosts.seo,
          updatedAt: cmsPosts.updatedAt,
        })
        .from(cmsPosts)
        .where(or(livePost('blog'), livePost('media'))),
      this.db
        .select({
          kind: cmsPlaces.kind,
          slug: cmsPlaces.slug,
          seo: cmsPlaces.seo,
          updatedAt: cmsPlaces.updatedAt,
        })
        .from(cmsPlaces)
        .where(eq(cmsPlaces.isActive, true)),
      this.db.select().from(cmsSeo),
    ]);
    const out: { path: string; updatedAt: Date | null }[] = [];
    for (const p of pages)
      if (indexable((p.live as PageContent).seo))
        out.push({ path: `/${p.slug}`, updatedAt: p.publishedAt });
    for (const p of posts)
      if (indexable(p.seo as Seo))
        out.push({ path: `/${p.kind}/${p.slug}`, updatedAt: p.updatedAt });
    for (const p of places)
      if (indexable(p.seo as Seo))
        out.push({
          path: `/${p.kind === 'route' ? 'routes' : 'destinations'}/${p.slug}`,
          updatedAt: p.updatedAt,
        });
    for (const s of paths)
      if (indexable(s.seo as Seo) && !out.some((o) => o.path === s.path))
        out.push({ path: s.path, updatedAt: s.updatedAt });
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  // --- Helpers ----------------------------------------------------------------------

  private async cards(rows: Post[]) {
    if (rows.length === 0) return [];
    const [refs, categories, authors] = await Promise.all([
      this.images.refs(rows.map((r) => r.featuredImageId)),
      this.db
        .select()
        .from(cmsCategories)
        .where(
          inArray(
            cmsCategories.id,
            rows
              .map((r) => r.categoryId)
              .filter((i): i is string => !!i)
              .concat(['00000000-0000-0000-0000-000000000000']),
          ),
        ),
      this.db
        .select()
        .from(cmsAuthors)
        .where(
          inArray(
            cmsAuthors.id,
            rows
              .map((r) => r.authorId)
              .filter((i): i is string => !!i)
              .concat(['00000000-0000-0000-0000-000000000000']),
          ),
        ),
    ]);
    const photos = await this.images.refs(authors.map((a) => a.photoId));
    return rows.map((p) => {
      const c = categories.find((x) => x.id === p.categoryId);
      const a = authors.find((x) => x.id === p.authorId);
      return {
        id: p.id,
        slug: p.slug,
        title: p.title,
        excerpt: p.excerpt,
        featuredImage: p.featuredImageId
          ? (refs.get(p.featuredImageId) ?? null)
          : null,
        category: c ? { name: c.name, slug: c.slug } : null,
        author: a
          ? {
              name: a.name,
              slug: a.slug,
              bio: a.bio,
              photo: a.photoId ? (photos.get(a.photoId) ?? null) : null,
            }
          : null,
        tags: p.tags,
        featured: p.featured,
        readingMinutes: p.readingMinutes,
        publishedAt: p.publishAt,
      };
    });
  }

  private placeCard(p: Place, refs: Map<string, ImageRef>) {
    return {
      id: p.id,
      slug: p.slug,
      title: p.title,
      fromName: p.fromName,
      toName: p.toName,
      summary: p.summary,
      image: p.imageId ? (refs.get(p.imageId) ?? null) : null,
    };
  }

  /** SEO with defaults from the content and the image resolved. */
  private seo(
    seo: Seo | undefined,
    refs: Map<string, ImageRef>,
    title?: string,
    description?: string | null,
  ) {
    const s = seo ?? {};
    return {
      title: s.title ?? title ?? null,
      description: s.description ?? description ?? null,
      focusKeyword: s.focusKeyword ?? null,
      keywords: s.keywords ?? [],
      canonicalUrl: s.canonicalUrl ?? null,
      ogTitle: s.ogTitle ?? s.title ?? title ?? null,
      ogDescription: s.ogDescription ?? s.description ?? description ?? null,
      ogImage: s.ogImageId ? (refs.get(s.ogImageId) ?? null) : null,
      robots: s.robots ?? 'index,follow',
      schemaType: s.schemaType ?? null,
    };
  }
}
