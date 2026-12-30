import type { INestApplication } from '@nestjs/common';
import { STORAGE_MODULE_OPTIONS } from '@nestjs/storage';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { auditLogs, roles, userRoles, users } from '../src/database/schema.js';
import {
  createTestApp,
  fastHasher,
  FakeSms,
  memoryStorage,
} from './test-app.js';

const PASSWORD = 'correct-horse-battery';
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 1),
]);

describe('CMS (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const sms = new FakeSms();
  const storage = memoryStorage();
  let marketing: string;
  let ops: string;
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) =>
      http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) =>
      http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    put: (url: string, body: object = {}) =>
      http().put(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object = {}) =>
      http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
    delete: (url: string) =>
      http().delete(url).set('Authorization', `Bearer ${token}`),
  });
  const staff = async (mobile: string, roleKey: string) => {
    const [user] = await db
      .insert(users)
      .values({
        fullName: roleKey,
        mobile,
        passwordHash: await fastHasher.hash(PASSWORD),
      })
      .returning({ id: users.id });
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.key, roleKey), isNull(roles.vendorId)));
    await db.insert(userRoles).values({ userId: user.id, roleId: role.id });
    const res = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: mobile, password: PASSWORD })
      .expect(200);
    return res.body.accessToken as string;
  };
  const image = async (alt = 'A cab') =>
    (
      await http()
        .post('/api/v1/admin/cms/images')
        .set('Authorization', `Bearer ${marketing}`)
        .field('alt', alt)
        .attach('file', PNG, 'photo.png')
        .expect(201)
    ).body as { id: string; url: string };

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp(sms, [
      [STORAGE_MODULE_OPTIONS, storage.options],
    ]));
    marketing = await staff('+919000003101', 'marketing');
    ops = await staff('+919000003102', 'operations_executive');
  });

  afterAll(async () => {
    await close();
  });

  it('has the standard pages ready to fill in, unpublished', async () => {
    const pages = await as(marketing)
      .get('/api/v1/admin/cms/pages')
      .expect(200);
    expect(pages.body.map((p: any) => p.slug)).toEqual([
      'about-us',
      'blog',
      'careers',
      'contact-us',
      'media',
      'privacy-policy',
      'refund-policy',
      'terms-and-conditions',
    ]);
    expect(pages.body.every((p: any) => p.published === false)).toBe(true);
    const terms = pages.body.find(
      (p: any) => p.slug === 'terms-and-conditions',
    );
    expect(terms.draft.sections[4]).toEqual({
      key: 'booking-terms',
      title: 'Booking Terms',
      html: '',
    });
    await http().get('/api/v1/content/pages/contact-us').expect(404);

    // The admin edits one section, and the details, then publishes.
    const url = '/api/v1/admin/cms/pages/contact-us';
    await as(marketing)
      .patch(`${url}/sections/business-address`, {
        html: '<p>12 Anna Salai, Chennai 600002</p>',
      })
      .expect(200);
    const details = await as(marketing)
      .patch(url, {
        data: { customerSupportPhone: '+914400000000', workingHours: '24x7' },
        seo: { title: 'Contact GoCabxi' },
      })
      .expect(200);
    expect(details.body.draft.sections.map((s: any) => s.key)).toEqual([
      'introduction',
      'business-address',
    ]);
    const missing = await as(marketing)
      .patch(`${url}/sections/nope`, { html: 'x' })
      .expect(404);
    expect(missing.body.code).toBe('SECTION_NOT_FOUND');
    await as(marketing).post(`${url}/publish`).expect(200);
    const live = await http()
      .get('/api/v1/content/pages/contact-us')
      .expect(200);
    expect(live.body).toMatchObject({
      title: 'Contact Us',
      sections: [
        { key: 'introduction', html: '' },
        {
          key: 'business-address',
          html: '<p>12 Anna Salai, Chennai 600002</p>',
        },
      ],
      data: { customerSupportPhone: '+914400000000', workingHours: '24x7' },
      seo: { title: 'Contact GoCabxi' },
    });
    const keep = await as(marketing).delete(url).expect(409);
    expect(keep.body.code).toBe('STANDARD_PAGE');
    await as(marketing).post(`${url}/unpublish`).expect(200);
  });

  let hero: { id: string; url: string };
  it('stores website images and serves them publicly with long caching', async () => {
    hero = await image('Sedan on the ECR');
    expect(hero.url).toBe(`/api/v1/content/images/${hero.id}.png`);
    const file = await http().get(hero.url).expect(200);
    expect(file.headers['content-type']).toBe('image/png');
    expect(file.headers['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    );
    expect(Buffer.from(file.body)).toEqual(PNG);
    await http().get('/api/v1/content/images/nope.png').expect(404);
    await http()
      .post('/api/v1/admin/cms/images')
      .set('Authorization', `Bearer ${ops}`)
      .attach('file', PNG, 'x.png')
      .expect(403);
  });

  it('keeps page edits as a draft until published', async () => {
    const save = (title: string) =>
      as(marketing).put('/api/v1/admin/cms/pages/about-us', {
        title,
        sections: [
          {
            key: 'mission',
            title: 'Our Mission',
            html: '<p onclick="x()">Fair fares<script>alert(1)</script></p>',
          },
        ],
        data: { stats: [{ label: 'Cities', value: '25+' }] },
        seo: { description: 'About GoCabxi', ogImageId: hero.id },
      });
    const saved = await save('About GoCabxi').expect(200);
    expect(saved.body).toMatchObject({
      published: false,
      hasUnpublishedChanges: true,
    });
    expect(saved.body.draft.sections[0].html).toBe('<p>Fair fares</p>');
    await http().get('/api/v1/content/pages/about-us').expect(404);
    await as(marketing)
      .post('/api/v1/admin/cms/pages/about-us/publish')
      .expect(200);
    const live = await http().get('/api/v1/content/pages/about-us').expect(200);
    expect(live.headers['cache-control']).toBe('public, max-age=60');
    expect(live.body).toMatchObject({
      title: 'About GoCabxi',
      sections: [{ key: 'mission', html: '<p>Fair fares</p>' }],
      data: { stats: [{ label: 'Cities', value: '25+' }] },
      seo: {
        title: null,
        description: 'About GoCabxi',
        ogImage: { url: hero.url, alt: 'Sedan on the ECR' },
        robots: 'index,follow',
      },
    });
    // A new draft doesn't change the live page until published.
    const edited = await save('About us').expect(200);
    expect(edited.body.hasUnpublishedChanges).toBe(true);
    expect(
      (await http().get('/api/v1/content/pages/about-us').expect(200)).body
        .title,
    ).toBe('About GoCabxi');
    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'cms.page_published'));
    expect(audit.module).toBe('cms');
    await as(ops)
      .put('/api/v1/admin/cms/pages/about-us', { title: 'x', sections: [] })
      .expect(403);
    const bad = await as(marketing)
      .put('/api/v1/admin/cms/pages/About_Us', { title: 'x', sections: [] })
      .expect(400);
    expect(bad.body.code).toBe('INVALID_SLUG');
  });

  let first: string;
  it('publishes blog posts once complete, with categories, authors and SEO', async () => {
    const guides = await as(marketing)
      .post('/api/v1/admin/cms/categories/blog', {
        name: 'Travel guides',
        slug: 'travel-guides',
      })
      .expect(201);
    const press = await as(marketing)
      .post('/api/v1/admin/cms/categories/media', {
        name: 'Press',
        slug: 'press',
      })
      .expect(201);
    const author = await as(marketing)
      .post('/api/v1/admin/cms/authors', {
        name: 'GoCabxi Team',
        slug: 'gocabxi-team',
        photoId: hero.id,
      })
      .expect(201);
    const draft = await as(marketing)
      .post('/api/v1/admin/cms/posts/blog', {
        slug: 'chennai-to-pondicherry',
        title: 'Chennai to Pondicherry by road',
        tags: ['Road Trip', 'weekend', 'road trip'],
      })
      .expect(201);
    first = draft.body.id;
    expect(draft.body).toMatchObject({
      status: 'draft',
      tags: ['road trip', 'weekend'],
    });
    const incomplete = await as(marketing)
      .post(`/api/v1/admin/cms/posts/blog/${first}/status`, {
        status: 'published',
      })
      .expect(400);
    expect(incomplete.body).toMatchObject({
      code: 'POST_INCOMPLETE',
      message:
        'Before publishing, add: excerpt, html, featuredImageId, categoryId, authorId',
    });
    const wrongKind = await as(marketing)
      .patch(`/api/v1/admin/cms/posts/blog/${first}`, {
        categoryId: press.body.id,
      })
      .expect(400);
    expect(wrongKind.body.code).toBe('INVALID_CATEGORY');
    await as(marketing)
      .patch(`/api/v1/admin/cms/posts/blog/${first}`, {
        excerpt: 'Beaches, cafes and the ECR drive.',
        html: `<h2>The drive</h2><p>${'word '.repeat(450)}</p>`,
        featuredImageId: hero.id,
        categoryId: guides.body.id,
        authorId: author.body.id,
        featured: true,
      })
      .expect(200);
    await as(marketing)
      .post(`/api/v1/admin/cms/posts/blog/${first}/status`, {
        status: 'review',
      })
      .expect(200);
    const published = await as(marketing)
      .post(`/api/v1/admin/cms/posts/blog/${first}/status`, {
        status: 'published',
      })
      .expect(200);
    expect(published.body).toMatchObject({
      status: 'published',
      displayStatus: 'published',
      readingMinutes: 3,
    });

    const detail = await http()
      .get('/api/v1/content/posts/blog/chennai-to-pondicherry')
      .expect(200);
    expect(detail.body).toMatchObject({
      title: 'Chennai to Pondicherry by road',
      featuredImage: { url: hero.url },
      category: { name: 'Travel guides', slug: 'travel-guides' },
      author: { name: 'GoCabxi Team', photo: { url: hero.url } },
      readingMinutes: 3,
      seo: {
        title: 'Chennai to Pondicherry by road',
        description: 'Beaches, cafes and the ECR drive.',
        robots: 'index,follow',
      },
      related: [],
    });
    const cats = await http()
      .get('/api/v1/content/categories/blog')
      .expect(200);
    expect(cats.body).toEqual([
      { name: 'Travel guides', slug: 'travel-guides', posts: 1 },
    ]);
  });

  it('schedules, filters, relates, duplicates and protects posts', async () => {
    const make = async (slug: string, extra: object = {}) =>
      (
        await as(marketing)
          .post('/api/v1/admin/cms/posts/blog', {
            slug,
            title: slug,
            excerpt: 'x',
            html: '<p>x</p>',
            featuredImageId: hero.id,
            categoryId: (
              await as(marketing).get('/api/v1/admin/cms/categories/blog')
            ).body[0].id,
            authorId: (await as(marketing).get('/api/v1/admin/cms/authors'))
              .body[0].id,
            ...extra,
          })
          .expect(201)
      ).body.id as string;
    const later = await make('coming-soon');
    const scheduled = await as(marketing)
      .post(`/api/v1/admin/cms/posts/blog/${later}/status`, {
        status: 'published',
        publishAt: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .expect(200);
    expect(scheduled.body.displayStatus).toBe('scheduled');
    await http().get('/api/v1/content/posts/blog/coming-soon').expect(404);
    const second = await make('ooty-in-monsoon', {
      tags: ['hills'],
      relatedPostIds: [first],
    });
    await as(marketing)
      .post(`/api/v1/admin/cms/posts/blog/${second}/status`, {
        status: 'published',
      })
      .expect(200);

    const all = await http()
      .get('/api/v1/content/posts/blog?pageSize=1')
      .expect(200);
    expect(all.body).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(all.body.items).toHaveLength(1);
    const hills = await http()
      .get('/api/v1/content/posts/blog?tag=hills')
      .expect(200);
    expect(hills.body.items.map((p: any) => p.slug)).toEqual([
      'ooty-in-monsoon',
    ]);
    const search = await http()
      .get('/api/v1/content/posts/blog?q=pondicherry')
      .expect(200);
    expect(search.body.items.map((p: any) => p.slug)).toEqual([
      'chennai-to-pondicherry',
    ]);
    const featured = await http()
      .get('/api/v1/content/posts/blog?featured=true')
      .expect(200);
    expect(featured.body.total).toBe(1);
    const related = await http()
      .get('/api/v1/content/posts/blog/ooty-in-monsoon')
      .expect(200);
    expect(related.body.related.map((p: any) => p.slug)).toEqual([
      'chennai-to-pondicherry',
    ]);

    const copy = await as(marketing)
      .post(`/api/v1/admin/cms/posts/blog/${first}/duplicate`)
      .expect(201);
    expect(copy.body).toMatchObject({
      slug: 'chennai-to-pondicherry-copy',
      status: 'draft',
      featured: false,
    });
    const copy2 = await as(marketing)
      .post(`/api/v1/admin/cms/posts/blog/${first}/duplicate`)
      .expect(201);
    expect(copy2.body.slug).toBe('chennai-to-pondicherry-copy-2');
    const dup = await as(marketing)
      .post('/api/v1/admin/cms/posts/blog', {
        slug: 'ooty-in-monsoon',
        title: 'x',
      })
      .expect(409);
    expect(dup.body.code).toBe('CMS_DUPLICATE');
    const live = await as(marketing)
      .delete(`/api/v1/admin/cms/posts/blog/${first}`)
      .expect(409);
    expect(live.body.code).toBe('POST_PUBLISHED');
    await as(marketing)
      .delete(`/api/v1/admin/cms/posts/blog/${copy2.body.id}`)
      .expect(204);
    const archived = await as(marketing)
      .post(`/api/v1/admin/cms/posts/blog/${second}/status`, {
        status: 'archived',
      })
      .expect(200);
    expect(archived.body.status).toBe('archived');
    await http().get('/api/v1/content/posts/blog/ooty-in-monsoon').expect(404);
    const back = await as(marketing)
      .post(`/api/v1/admin/cms/posts/blog/${second}/status`, {
        status: 'published',
      })
      .expect(409);
    expect(back.body.code).toBe('INVALID_POST_STATUS_CHANGE');
  });

  it('shows active banners in their dates, testimonials, routes and destinations', async () => {
    await as(marketing)
      .post('/api/v1/admin/cms/banners', {
        placement: 'home_hero',
        title: 'Live',
        imageId: hero.id,
        linkUrl: '/routes/chennai-to-bangalore',
        sortOrder: 1,
      })
      .expect(201);
    await as(marketing)
      .post('/api/v1/admin/cms/banners', {
        placement: 'home_hero',
        title: 'Ended',
        imageId: hero.id,
        startsAt: '2026-01-01T00:00:00Z',
        endsAt: '2026-02-01T00:00:00Z',
      })
      .expect(201);
    await as(marketing)
      .post('/api/v1/admin/cms/banners', {
        placement: 'home_hero',
        title: 'Off',
        imageId: hero.id,
        isActive: false,
      })
      .expect(201);
    const badLink = await as(marketing)
      .post('/api/v1/admin/cms/banners', {
        placement: 'home_hero',
        title: 'x',
        imageId: hero.id,
        linkUrl: 'javascript:alert(1)',
      })
      .expect(400);
    expect(badLink.body.code).toBe('VALIDATION_FAILED');
    const banners = await http()
      .get('/api/v1/content/banners?placement=home_hero')
      .expect(200);
    expect(banners.body).toEqual([
      expect.objectContaining({
        title: 'Live',
        image: expect.objectContaining({ url: hero.url }),
        linkUrl: '/routes/chennai-to-bangalore',
      }),
    ]);

    await as(marketing)
      .post('/api/v1/admin/cms/testimonials', {
        name: 'Priya S.',
        location: 'Chennai',
        rating: 5,
        quote: 'On time.',
      })
      .expect(201);
    await as(marketing)
      .post('/api/v1/admin/cms/testimonials', {
        name: 'x',
        rating: 6,
        quote: 'x',
      })
      .expect(400);
    expect(
      (await http().get('/api/v1/content/testimonials').expect(200)).body,
    ).toEqual([
      expect.objectContaining({ name: 'Priya S.', rating: 5, photo: null }),
    ]);

    const noEnds = await as(marketing)
      .post('/api/v1/admin/cms/places/route', {
        slug: 'chennai-to-bangalore',
        title: 'Chennai to Bangalore cab',
      })
      .expect(400);
    expect(noEnds.body.code).toBe('ROUTE_PLACES_REQUIRED');
    await as(marketing)
      .post('/api/v1/admin/cms/places/route', {
        slug: 'chennai-to-bangalore',
        title: 'Chennai to Bangalore cab',
        fromName: 'Chennai',
        toName: 'Bangalore',
        html: '<p>350 km<img src="x" onerror="alert(1)"></p>',
        imageId: hero.id,
      })
      .expect(201);
    await as(marketing)
      .post('/api/v1/admin/cms/places/destination', {
        slug: 'ooty',
        title: 'Ooty',
        seo: { robots: 'noindex,follow' },
      })
      .expect(201);
    const route = await http()
      .get('/api/v1/content/places/route/chennai-to-bangalore')
      .expect(200);
    expect(route.body).toMatchObject({
      fromName: 'Chennai',
      toName: 'Bangalore',
      html: '<p>350 km</p>',
      image: { url: hero.url },
    });
    expect(
      (await http().get('/api/v1/content/places/destination').expect(200)).body,
    ).toHaveLength(1);
  });

  it('gives SEO for paths and a sitemap of indexable pages only', async () => {
    await as(marketing)
      .post('/api/v1/admin/cms/seo', {
        path: '/',
        seo: { title: 'GoCabxi: outstation cabs', ogImageId: hero.id },
      })
      .expect(201);
    const home = await http().get('/api/v1/content/seo?path=/').expect(200);
    expect(home.body).toMatchObject({
      path: '/',
      title: 'GoCabxi: outstation cabs',
      ogImage: { url: hero.url },
    });
    await http().get('/api/v1/content/seo?path=/blog').expect(404);
    const sitemap = await http().get('/api/v1/content/sitemap').expect(200);
    expect(sitemap.body.map((s: any) => s.path)).toEqual([
      '/',
      '/about-us',
      '/blog/chennai-to-pondicherry',
      '/routes/chennai-to-bangalore',
    ]);
  });

  it('refuses to delete an image still in use', async () => {
    const used = await as(marketing)
      .delete(`/api/v1/admin/cms/images/${hero.id}`)
      .expect(409);
    expect(used.body.code).toBe('IMAGE_IN_USE');
    const spare = await image('spare');
    await as(marketing)
      .delete(`/api/v1/admin/cms/images/${spare.id}`)
      .expect(204);
    expect(
      storage.disk.keys().some((k) => k.startsWith(`cms/${spare.id}/`)),
    ).toBe(false);
    await http().get(spare.url).expect(404);
  });
});
