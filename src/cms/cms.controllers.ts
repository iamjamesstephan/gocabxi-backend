import { CurrentUser, Public } from '@nestjs/authentication';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { MAX_FILE_BYTES, type UploadedBytes } from '../files/files.service.js';
import { CmsAdminService } from './cms-admin.service.js';
import {
  PLACE_KINDS,
  POST_KINDS,
  type PlaceKind,
  type PostKind,
} from './cms-content.js';
import { CmsImagesService } from './cms-images.service.js';
import { CmsPublicService } from './cms-public.service.js';
import {
  AuthorDto,
  BannerDto,
  CategoryDto,
  CreatePostDto,
  ImageAltDto,
  PlaceDto,
  PostStatusDto,
  SavePageDto,
  SeoEntryDto,
  TestimonialDto,
  UpdateAuthorDto,
  UpdateBannerDto,
  UpdateCategoryDto,
  UpdatePageDto,
  UpdateSectionDto,
  UpdatePlaceDto,
  UpdatePostDto,
  UpdateTestimonialDto,
} from './cms.dto.js';

function postKind(kind: string): PostKind {
  if (!(POST_KINDS as readonly string[]).includes(kind))
    throw new BadRequestException('kind must be blog or media');
  return kind as PostKind;
}
function placeKind(kind: string): PlaceKind {
  if (!(PLACE_KINDS as readonly string[]).includes(kind))
    throw new BadRequestException('kind must be route or destination');
  return kind as PlaceKind;
}
/** A validated DTO as plain values. */
const fields = (dto: object): Record<string, unknown> =>
  Object.assign<Record<string, unknown>, object>({}, dto);

const POST_KIND = { name: 'kind', enum: POST_KINDS };
const PLACE_KIND = { name: 'kind', enum: PLACE_KINDS };

/** Website content for Admin and Marketing (Super Admin UI §26). */
@ApiTags('admin: cms')
@ApiBearerAuth()
@Controller({ path: 'admin/cms', version: '1' })
export class AdminCmsController {
  constructor(
    private readonly cms: CmsAdminService,
    private readonly images: CmsImagesService,
  ) {}

  // --- Images ------------------------------------------------------------------

  @Get('images')
  @RequirePermission('cms.view')
  listImages() {
    return this.images.list();
  }

  /** JPEG, PNG or WebP up to 5 MB. Public once used: don't upload private material. */
  @Post('images')
  @RequirePermission('cms.create')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1 } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        alt: { type: 'string', example: 'Sedan on the ECR at sunrise' },
      },
    },
  })
  uploadImage(
    @CurrentUser() user: AuthUser,
    @Body() body: ImageAltDto,
    @UploadedFile() file?: UploadedBytes,
  ) {
    return this.images.upload(user, file, body.alt);
  }

  @Patch('images/:id')
  @RequirePermission('cms.edit')
  setAlt(@Param('id', ParseUUIDPipe) id: string, @Body() body: ImageAltDto) {
    return this.images.setAlt(id, body.alt);
  }

  @Delete('images/:id')
  @HttpCode(204)
  @RequirePermission('cms.delete')
  async removeImage(@Param('id', ParseUUIDPipe) id: string) {
    await this.images.remove(id);
  }

  // --- Pages -------------------------------------------------------------------

  @Get('pages')
  @RequirePermission('cms.view')
  pages() {
    return this.cms.pages();
  }

  /** Draft and live versions. */
  @Get('pages/:slug')
  @RequirePermission('cms.view')
  page(@Param('slug') slug: string) {
    return this.cms.page(slug);
  }

  /** Saves the draft; creates the page the first time. */
  @Put('pages/:slug')
  @RequirePermission('cms.edit')
  savePage(
    @CurrentUser() user: AuthUser,
    @Param('slug') slug: string,
    @Body() body: SavePageDto,
  ) {
    return this.cms.savePage(user, slug, body);
  }

  /** Title, effective date, details (address, phones, stats...) or SEO. */
  @Patch('pages/:slug')
  @RequirePermission('cms.edit')
  updatePage(
    @CurrentUser() user: AuthUser,
    @Param('slug') slug: string,
    @Body() body: UpdatePageDto,
  ) {
    return this.cms.updatePage(user, slug, body);
  }

  /** One section's title or text. */
  @Patch('pages/:slug/sections/:key')
  @RequirePermission('cms.edit')
  updateSection(
    @CurrentUser() user: AuthUser,
    @Param('slug') slug: string,
    @Param('key') key: string,
    @Body() body: UpdateSectionDto,
  ) {
    return this.cms.updateSection(user, slug, key, body);
  }

  @Post('pages/:slug/publish')
  @HttpCode(200)
  @RequirePermission('cms.edit')
  publishPage(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    return this.cms.publishPage(user, slug);
  }

  @Post('pages/:slug/unpublish')
  @HttpCode(200)
  @RequirePermission('cms.edit')
  unpublishPage(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    return this.cms.unpublishPage(user, slug);
  }

  @Delete('pages/:slug')
  @HttpCode(204)
  @RequirePermission('cms.delete')
  async deletePage(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    await this.cms.deletePage(user, slug);
  }

  // --- Posts (blog and media) ---------------------------------------------------

  @Get('posts/:kind')
  @RequirePermission('cms.view')
  @ApiParam(POST_KIND)
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['draft', 'review', 'scheduled', 'published', 'archived'],
  })
  @ApiQuery({ name: 'q', required: false })
  posts(
    @Param('kind') kind: string,
    @Query('status') status?: string,
    @Query('q') q?: string,
  ) {
    return this.cms.posts(postKind(kind), { status, q });
  }

  /** Also the preview: drafts included. */
  @Get('posts/:kind/:id')
  @RequirePermission('cms.view')
  @ApiParam(POST_KIND)
  post(@Param('kind') kind: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.cms.post(postKind(kind), id);
  }

  @Post('posts/:kind')
  @RequirePermission('cms.create')
  @ApiParam(POST_KIND)
  createPost(
    @CurrentUser() user: AuthUser,
    @Param('kind') kind: string,
    @Body() body: CreatePostDto,
  ) {
    return this.cms.createPost(user, postKind(kind), body);
  }

  @Patch('posts/:kind/:id')
  @RequirePermission('cms.edit')
  @ApiParam(POST_KIND)
  updatePost(
    @CurrentUser() user: AuthUser,
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdatePostDto,
  ) {
    return this.cms.updatePost(user, postKind(kind), id, body);
  }

  /** Review, publish (or schedule with a future publishAt), unpublish, archive. */
  @Post('posts/:kind/:id/status')
  @HttpCode(200)
  @RequirePermission('cms.edit')
  @ApiParam(POST_KIND)
  setStatus(
    @CurrentUser() user: AuthUser,
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PostStatusDto,
  ) {
    return this.cms.setStatus(user, postKind(kind), id, body);
  }

  @Post('posts/:kind/:id/duplicate')
  @RequirePermission('cms.create')
  @ApiParam(POST_KIND)
  duplicate(
    @CurrentUser() user: AuthUser,
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.cms.duplicate(user, postKind(kind), id);
  }

  @Delete('posts/:kind/:id')
  @HttpCode(204)
  @RequirePermission('cms.delete')
  @ApiParam(POST_KIND)
  async deletePost(
    @CurrentUser() user: AuthUser,
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.cms.deletePost(user, postKind(kind), id);
  }

  // --- Categories ----------------------------------------------------------------

  @Get('categories/:kind')
  @RequirePermission('cms.view')
  @ApiParam(POST_KIND)
  categories(@Param('kind') kind: string) {
    return this.cms.list('categories', { kind: postKind(kind) });
  }

  @Post('categories/:kind')
  @RequirePermission('cms.create')
  @ApiParam(POST_KIND)
  createCategory(@Param('kind') kind: string, @Body() body: CategoryDto) {
    return this.cms.create('categories', {
      ...fields(body),
      kind: postKind(kind),
    });
  }

  @Patch('categories/:kind/:id')
  @RequirePermission('cms.edit')
  @ApiParam(POST_KIND)
  updateCategory(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateCategoryDto,
  ) {
    return this.cms.update('categories', id, fields(body));
  }

  /** Refused while posts use it. */
  @Delete('categories/:kind/:id')
  @HttpCode(204)
  @RequirePermission('cms.delete')
  @ApiParam(POST_KIND)
  async removeCategory(@Param('id', ParseUUIDPipe) id: string) {
    await this.cms.remove('categories', id);
  }

  // --- Places (popular routes and destinations) -----------------------------------

  @Get('places/:kind')
  @RequirePermission('cms.view')
  @ApiParam(PLACE_KIND)
  places(@Param('kind') kind: string) {
    return this.cms.list('places', { kind: placeKind(kind) });
  }

  @Post('places/:kind')
  @RequirePermission('cms.create')
  @ApiParam(PLACE_KIND)
  createPlace(@Param('kind') kind: string, @Body() body: PlaceDto) {
    return this.cms.createPlace(placeKind(kind), fields(body));
  }

  @Patch('places/:kind/:id')
  @RequirePermission('cms.edit')
  @ApiParam(PLACE_KIND)
  updatePlace(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdatePlaceDto,
  ) {
    return this.cms.update('places', id, fields(body));
  }

  @Delete('places/:kind/:id')
  @HttpCode(204)
  @RequirePermission('cms.delete')
  @ApiParam(PLACE_KIND)
  async removePlace(@Param('id', ParseUUIDPipe) id: string) {
    await this.cms.remove('places', id);
  }

  // --- Authors, banners, testimonials, SEO -------------------------------------

  @Get('authors')
  @RequirePermission('cms.view')
  authors() {
    return this.cms.list('authors');
  }
  @Post('authors')
  @RequirePermission('cms.create')
  createAuthor(@Body() body: AuthorDto) {
    return this.cms.create('authors', fields(body));
  }
  @Patch('authors/:id')
  @RequirePermission('cms.edit')
  updateAuthor(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateAuthorDto,
  ) {
    return this.cms.update('authors', id, fields(body));
  }
  @Delete('authors/:id')
  @HttpCode(204)
  @RequirePermission('cms.delete')
  async removeAuthor(@Param('id', ParseUUIDPipe) id: string) {
    await this.cms.remove('authors', id);
  }

  @Get('banners')
  @RequirePermission('cms.view')
  @ApiQuery({ name: 'placement', required: false })
  banners(@Query('placement') placement?: string) {
    return this.cms.list('banners', { placement });
  }
  @Post('banners')
  @RequirePermission('cms.create')
  createBanner(@Body() body: BannerDto) {
    return this.cms.create('banners', fields(body));
  }
  @Patch('banners/:id')
  @RequirePermission('cms.edit')
  updateBanner(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateBannerDto,
  ) {
    return this.cms.update('banners', id, fields(body));
  }
  @Delete('banners/:id')
  @HttpCode(204)
  @RequirePermission('cms.delete')
  async removeBanner(@Param('id', ParseUUIDPipe) id: string) {
    await this.cms.remove('banners', id);
  }

  @Get('testimonials')
  @RequirePermission('cms.view')
  testimonials() {
    return this.cms.list('testimonials');
  }
  @Post('testimonials')
  @RequirePermission('cms.create')
  createTestimonial(@Body() body: TestimonialDto) {
    return this.cms.create('testimonials', fields(body));
  }
  @Patch('testimonials/:id')
  @RequirePermission('cms.edit')
  updateTestimonial(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateTestimonialDto,
  ) {
    return this.cms.update('testimonials', id, fields(body));
  }
  @Delete('testimonials/:id')
  @HttpCode(204)
  @RequirePermission('cms.delete')
  async removeTestimonial(@Param('id', ParseUUIDPipe) id: string) {
    await this.cms.remove('testimonials', id);
  }

  @Get('seo')
  @RequirePermission('cms.view')
  seoEntries() {
    return this.cms.list('seo');
  }
  @Post('seo')
  @RequirePermission('cms.create')
  createSeo(@Body() body: SeoEntryDto) {
    return this.cms.create('seo', fields(body));
  }
  @Patch('seo/:id')
  @RequirePermission('cms.edit')
  updateSeo(@Param('id', ParseUUIDPipe) id: string, @Body() body: SeoEntryDto) {
    return this.cms.update('seo', id, fields(body));
  }
  @Delete('seo/:id')
  @HttpCode(204)
  @RequirePermission('cms.delete')
  async removeSeo(@Param('id', ParseUUIDPipe) id: string) {
    await this.cms.remove('seo', id as string);
  }
}

const PUBLIC_CACHE = 'public, max-age=60';

/** The website's content: published only, no sign-in. */
@ApiTags('website content')
@Public()
@Controller({ path: 'content', version: '1' })
export class ContentController {
  constructor(
    private readonly content: CmsPublicService,
    private readonly images: CmsImagesService,
  ) {}

  /** e.g. about-us, terms-and-conditions, refund-policy, privacy-policy, contact-us, careers. */
  @Get('pages/:slug')
  @Header('Cache-Control', PUBLIC_CACHE)
  page(@Param('slug') slug: string) {
    return this.content.page(slug);
  }

  @Get('posts/:kind')
  @Header('Cache-Control', PUBLIC_CACHE)
  @ApiParam(POST_KIND)
  @ApiQuery({ name: 'category', required: false, description: 'Category slug' })
  @ApiQuery({ name: 'tag', required: false })
  @ApiQuery({ name: 'q', required: false, description: 'Search' })
  @ApiQuery({ name: 'featured', required: false, type: Boolean })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'pageSize', required: false, example: 12 })
  posts(
    @Param('kind') kind: string,
    @Query('category') category?: string,
    @Query('tag') tag?: string,
    @Query('q') q?: string,
    @Query('featured') featured?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const p = page === undefined ? 1 : Number(page);
    const size = pageSize === undefined ? 12 : Number(pageSize);
    if (!Number.isInteger(p) || p < 1)
      throw new BadRequestException('page must be 1 or more');
    if (!Number.isInteger(size) || size < 1 || size > 50)
      throw new BadRequestException('pageSize must be 1-50');
    if (q && q.length > 100)
      throw new BadRequestException('q must be at most 100 characters');
    return this.content.posts(postKind(kind), {
      category,
      tag,
      q: q?.trim() || undefined,
      featured: featured === 'true',
      page: p,
      pageSize: size,
    });
  }

  @Get('posts/:kind/:slug')
  @Header('Cache-Control', PUBLIC_CACHE)
  @ApiParam(POST_KIND)
  post(@Param('kind') kind: string, @Param('slug') slug: string) {
    return this.content.post(postKind(kind), slug);
  }

  @Get('categories/:kind')
  @Header('Cache-Control', PUBLIC_CACHE)
  @ApiParam(POST_KIND)
  categories(@Param('kind') kind: string) {
    return this.content.categories(postKind(kind));
  }

  @Get('banners')
  @Header('Cache-Control', PUBLIC_CACHE)
  @ApiQuery({ name: 'placement', required: true, example: 'home_hero' })
  banners(@Query('placement') placement?: string) {
    if (!placement) throw new BadRequestException('placement is required');
    return this.content.banners(placement);
  }

  @Get('testimonials')
  @Header('Cache-Control', PUBLIC_CACHE)
  testimonials() {
    return this.content.testimonials();
  }

  @Get('places/:kind')
  @Header('Cache-Control', PUBLIC_CACHE)
  @ApiParam(PLACE_KIND)
  places(@Param('kind') kind: string) {
    return this.content.places(placeKind(kind));
  }

  @Get('places/:kind/:slug')
  @Header('Cache-Control', PUBLIC_CACHE)
  @ApiParam(PLACE_KIND)
  place(@Param('kind') kind: string, @Param('slug') slug: string) {
    return this.content.place(placeKind(kind), slug);
  }

  @Get('seo')
  @Header('Cache-Control', PUBLIC_CACHE)
  @ApiQuery({ name: 'path', required: true, example: '/' })
  seo(@Query('path') path?: string) {
    if (!path) throw new BadRequestException('path is required');
    return this.content.seoFor(path);
  }

  /** Paths for sitemap.xml. */
  @Get('sitemap')
  @Header('Cache-Control', PUBLIC_CACHE)
  sitemap() {
    return this.content.sitemap();
  }

  /** The image file, cached for a year. */
  @Get('images/:file')
  image(
    @Param('file') file: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.images.serve(file, req, res);
  }
}
