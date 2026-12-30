CREATE TABLE "cms_authors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" varchar(120) NOT NULL,
	"slug" varchar(80) NOT NULL UNIQUE,
	"bio" text,
	"photo_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cms_banners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"placement" varchar(40) NOT NULL,
	"title" varchar(150) NOT NULL,
	"subtitle" varchar(300),
	"image_id" uuid NOT NULL,
	"mobile_image_id" uuid,
	"link_url" varchar(500),
	"cta_label" varchar(40),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cms_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"kind" varchar(10) NOT NULL,
	"name" varchar(80) NOT NULL,
	"slug" varchar(80) NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cms_images" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"key" varchar(200) NOT NULL UNIQUE,
	"content_type" varchar(50) NOT NULL,
	"size_bytes" integer NOT NULL,
	"alt" varchar(200),
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cms_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" varchar(80) NOT NULL UNIQUE,
	"draft" jsonb NOT NULL,
	"live" jsonb,
	"published_at" timestamp with time zone,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cms_places" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"kind" varchar(12) NOT NULL,
	"slug" varchar(120) NOT NULL,
	"title" varchar(200) NOT NULL,
	"from_name" varchar(100),
	"to_name" varchar(100),
	"summary" text,
	"html" text DEFAULT '' NOT NULL,
	"image_id" uuid,
	"seo" jsonb DEFAULT '{}' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cms_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"kind" varchar(10) NOT NULL,
	"slug" varchar(120) NOT NULL,
	"title" varchar(200) NOT NULL,
	"excerpt" text,
	"html" text DEFAULT '' NOT NULL,
	"featured_image_id" uuid,
	"category_id" uuid,
	"author_id" uuid,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"featured" boolean DEFAULT false NOT NULL,
	"status" varchar(10) DEFAULT 'draft' NOT NULL,
	"publish_at" timestamp with time zone,
	"reading_minutes" integer DEFAULT 1 NOT NULL,
	"media_type" varchar(20),
	"source" varchar(120),
	"external_url" varchar(500),
	"related_post_ids" jsonb DEFAULT '[]' NOT NULL,
	"seo" jsonb DEFAULT '{}' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cms_seo" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"path" varchar(200) NOT NULL UNIQUE,
	"seo" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cms_testimonials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" varchar(120) NOT NULL,
	"location" varchar(120),
	"rating" integer NOT NULL,
	"quote" text NOT NULL,
	"photo_id" uuid,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "cms_banners_placement_idx" ON "cms_banners" ("placement","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "cms_categories_slug_unique" ON "cms_categories" ("kind","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "cms_places_slug_unique" ON "cms_places" ("kind","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "cms_posts_slug_unique" ON "cms_posts" ("kind","slug");--> statement-breakpoint
CREATE INDEX "cms_posts_listing_idx" ON "cms_posts" ("kind","status","publish_at");--> statement-breakpoint
ALTER TABLE "cms_authors" ADD CONSTRAINT "cms_authors_photo_id_cms_images_id_fkey" FOREIGN KEY ("photo_id") REFERENCES "cms_images"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "cms_banners" ADD CONSTRAINT "cms_banners_image_id_cms_images_id_fkey" FOREIGN KEY ("image_id") REFERENCES "cms_images"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "cms_banners" ADD CONSTRAINT "cms_banners_mobile_image_id_cms_images_id_fkey" FOREIGN KEY ("mobile_image_id") REFERENCES "cms_images"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "cms_images" ADD CONSTRAINT "cms_images_uploaded_by_users_id_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "cms_pages" ADD CONSTRAINT "cms_pages_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "cms_places" ADD CONSTRAINT "cms_places_image_id_cms_images_id_fkey" FOREIGN KEY ("image_id") REFERENCES "cms_images"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "cms_posts" ADD CONSTRAINT "cms_posts_featured_image_id_cms_images_id_fkey" FOREIGN KEY ("featured_image_id") REFERENCES "cms_images"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "cms_posts" ADD CONSTRAINT "cms_posts_category_id_cms_categories_id_fkey" FOREIGN KEY ("category_id") REFERENCES "cms_categories"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "cms_posts" ADD CONSTRAINT "cms_posts_author_id_cms_authors_id_fkey" FOREIGN KEY ("author_id") REFERENCES "cms_authors"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "cms_posts" ADD CONSTRAINT "cms_posts_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "cms_posts" ADD CONSTRAINT "cms_posts_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "cms_testimonials" ADD CONSTRAINT "cms_testimonials_photo_id_cms_images_id_fkey" FOREIGN KEY ("photo_id") REFERENCES "cms_images"("id") ON DELETE RESTRICT;