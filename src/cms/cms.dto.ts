import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PartialType,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { MEDIA_TYPES, POST_STATUSES, ROBOTS, SLUG } from './cms-content.js';

const SLUG_MESSAGE = 'slug must be lower-case words joined by hyphens';
const URL = { protocols: ['https', 'http'], require_protocol: true };
/** Internal website links start with `/`. */
const LINK = /^(https?:\/\/|\/)[^\s]*$/;

export class SeoDto {
  @ApiPropertyOptional({ example: 'Chennai to Bangalore cabs | GoCabxi' })
  @IsOptional()
  @IsString()
  @MaxLength(70)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(170)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  focusKeyword?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  @ArrayMaxSize(20)
  keywords?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl(URL)
  @MaxLength(500)
  canonicalUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  ogTitle?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  ogDescription?: string;

  @ApiPropertyOptional({ description: 'An uploaded CMS image' })
  @IsOptional()
  @IsUUID()
  ogImageId?: string;

  @ApiPropertyOptional({ enum: ROBOTS, default: 'index,follow' })
  @IsOptional()
  @IsIn(ROBOTS)
  robots?: (typeof ROBOTS)[number];

  @ApiPropertyOptional({ example: 'Article' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  schemaType?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  inSitemap?: boolean;
}

export class PageSectionDto {
  @ApiProperty({ example: 'mission' })
  @Matches(SLUG, {
    message: 'section key must be lower-case words joined by hyphens',
  })
  @MaxLength(60)
  key!: string;

  @ApiPropertyOptional({ example: 'Our Mission' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  title?: string;

  @ApiProperty({
    example: '<p>Safe, fair-priced travel across Tamil Nadu.</p>',
  })
  @IsString()
  @MaxLength(100_000)
  html!: string;
}

export class SavePageDto {
  @ApiProperty({ example: 'About GoCabxi' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  title!: string;

  @ApiPropertyOptional({
    example: '2027-01-01',
    description: 'Terms and policies',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'effectiveDate must be a date (YYYY-MM-DD)',
  })
  effectiveDate?: string;

  @ApiProperty({ type: [PageSectionDto] })
  @ValidateNested({ each: true })
  @Type(() => PageSectionDto)
  @ArrayMaxSize(40)
  sections!: PageSectionDto[];

  @ApiPropertyOptional({
    description: 'Structured extras, e.g. contact numbers, stats, CTA',
    example: {
      supportPhone: '+914400000000',
      stats: [{ label: 'Cities', value: '25+' }],
    },
  })
  @IsOptional()
  @IsObject()
  data?: Record<string, unknown>;

  @ApiPropertyOptional({ type: SeoDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SeoDto)
  seo?: SeoDto;
}

/** Any of: title, effective date, details, SEO. Sections are edited one at a time. */
export class UpdatePageDto extends PartialType(
  OmitType(SavePageDto, ['sections'] as const),
) {}

export class UpdateSectionDto {
  @ApiPropertyOptional({ example: 'Our Mission' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  title?: string;

  @ApiPropertyOptional({
    example: '<p>Safe, fair-priced travel across Tamil Nadu.</p>',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100_000)
  html?: string;
}

export class CreatePostDto {
  @ApiProperty({ example: 'chennai-to-pondicherry-road-trip' })
  @Matches(SLUG, { message: SLUG_MESSAGE })
  @MaxLength(120)
  slug!: string;

  @ApiProperty({ example: 'A weekend road trip from Chennai to Pondicherry' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  excerpt?: string;

  @ApiPropertyOptional({
    description: 'Editor HTML; scripts and unsafe tags are removed',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300_000)
  html?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  featuredImageId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  authorId?: string;

  @ApiPropertyOptional({ type: [String], example: ['road trip', 'weekend'] })
  @IsOptional()
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  @ArrayMaxSize(20)
  tags?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  featured?: boolean;

  @ApiPropertyOptional({ enum: MEDIA_TYPES, description: 'Media items' })
  @IsOptional()
  @IsIn(MEDIA_TYPES)
  mediaType?: (typeof MEDIA_TYPES)[number];

  @ApiPropertyOptional({
    example: 'The Hindu',
    description: 'Media items: publisher',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  source?: string;

  @ApiPropertyOptional({ description: 'Media items: the original article' })
  @IsOptional()
  @IsUrl(URL)
  @MaxLength(500)
  externalUrl?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsUUID('all', { each: true })
  @ArrayMaxSize(6)
  relatedPostIds?: string[];

  @ApiPropertyOptional({ type: SeoDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SeoDto)
  seo?: SeoDto;
}

export class UpdatePostDto extends PartialType(CreatePostDto) {}

export class PostStatusDto {
  @ApiProperty({ enum: POST_STATUSES })
  @IsIn(POST_STATUSES)
  status!: (typeof POST_STATUSES)[number];

  @ApiPropertyOptional({
    description: 'When publishing: a future time schedules it. Default now.',
    example: '2027-01-10T09:00:00+05:30',
  })
  @IsOptional()
  @IsISO8601()
  publishAt?: string;
}

export class CategoryDto {
  @ApiProperty({ example: 'Travel guides' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name!: string;

  @ApiProperty({ example: 'travel-guides' })
  @Matches(SLUG, { message: SLUG_MESSAGE })
  @MaxLength(80)
  slug!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}
export class UpdateCategoryDto extends PartialType(CategoryDto) {}

export class AuthorDto {
  @ApiProperty({ example: 'GoCabxi Team' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'gocabxi-team' })
  @Matches(SLUG, { message: SLUG_MESSAGE })
  @MaxLength(80)
  slug!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  bio?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  photoId?: string;
}
export class UpdateAuthorDto extends PartialType(AuthorDto) {}

export class BannerDto {
  @ApiProperty({ example: 'home_hero' })
  @Matches(/^[a-z0-9_]+$/, {
    message: 'placement must be lower-case words joined by underscores',
  })
  @MaxLength(40)
  placement!: string;

  @ApiProperty({ example: 'Outstation cabs at fair fares' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  title!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  subtitle?: string;

  @ApiProperty()
  @IsUUID()
  imageId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  mobileImageId?: string;

  @ApiPropertyOptional({ example: '/routes/chennai-to-bangalore' })
  @IsOptional()
  @Matches(LINK, { message: 'linkUrl must start with https://, http:// or /' })
  @MaxLength(500)
  linkUrl?: string;

  @ApiPropertyOptional({ example: 'Book now' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  ctaLabel?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  startsAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  endsAt?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
export class UpdateBannerDto extends PartialType(BannerDto) {}

export class TestimonialDto {
  @ApiProperty({ example: 'Priya S.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Chennai' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  location?: string;

  @ApiProperty({ example: 5, minimum: 1, maximum: 5 })
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @ApiProperty({ example: 'On time and the driver was courteous.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  quote!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  photoId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
export class UpdateTestimonialDto extends PartialType(TestimonialDto) {}

export class PlaceDto {
  @ApiProperty({ example: 'chennai-to-bangalore' })
  @Matches(SLUG, { message: SLUG_MESSAGE })
  @MaxLength(120)
  slug!: string;

  @ApiProperty({ example: 'Chennai to Bangalore cab' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ example: 'Chennai', description: 'Routes' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  fromName?: string;

  @ApiPropertyOptional({ example: 'Bangalore', description: 'Routes' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  toName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  summary?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100_000)
  html?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  imageId?: string;

  @ApiPropertyOptional({ type: SeoDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SeoDto)
  seo?: SeoDto;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
export class UpdatePlaceDto extends PartialType(PlaceDto) {}

export class SeoEntryDto {
  @ApiProperty({ example: '/', description: 'Website path' })
  @Matches(/^\/[a-z0-9\-/]*$/, {
    message: 'path must be a website path like / or /blog',
  })
  @MaxLength(200)
  path!: string;

  @ApiProperty({ type: SeoDto })
  @ValidateNested()
  @Type(() => SeoDto)
  seo!: SeoDto;
}

export class ImageAltDto {
  @ApiPropertyOptional({ example: 'Sedan on the ECR at sunrise' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  alt?: string;
}
