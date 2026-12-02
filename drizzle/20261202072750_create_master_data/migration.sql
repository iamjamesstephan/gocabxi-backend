CREATE TABLE "cities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" varchar(100) NOT NULL,
	"state" varchar(100) NOT NULL,
	"country_code" varchar(2) DEFAULT 'IN' NOT NULL,
	"latitude" double precision,
	"longitude" double precision,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cities_latitude_range" CHECK ("latitude" is null or "latitude" between -90 and 90),
	CONSTRAINT "cities_longitude_range" CHECK ("longitude" is null or "longitude" between -180 and 180)
);
--> statement-breakpoint
CREATE TABLE "city_service_types" (
	"city_id" uuid,
	"service_type_id" uuid,
	CONSTRAINT "city_service_types_pkey" PRIMARY KEY("city_id","service_type_id")
);
--> statement-breakpoint
CREATE TABLE "service_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"key" varchar(50) NOT NULL UNIQUE,
	"name" varchar(100) NOT NULL,
	"description" text,
	"min_lead_minutes" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vehicle_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" varchar(100) NOT NULL,
	"examples" text,
	"seating_capacity" integer NOT NULL,
	"luggage_capacity" integer DEFAULT 0 NOT NULL,
	"has_ac" boolean DEFAULT true NOT NULL,
	"fuel_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"image_url" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vehicle_categories_seating_positive" CHECK ("seating_capacity" > 0),
	CONSTRAINT "vehicle_categories_luggage_non_negative" CHECK ("luggage_capacity" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "cities_name_state_unique" ON "cities" (lower("name"),lower("state"),"country_code");--> statement-breakpoint
CREATE INDEX "city_service_types_service_idx" ON "city_service_types" ("service_type_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vehicle_categories_name_unique" ON "vehicle_categories" (lower("name"));--> statement-breakpoint
ALTER TABLE "city_service_types" ADD CONSTRAINT "city_service_types_city_id_cities_id_fkey" FOREIGN KEY ("city_id") REFERENCES "cities"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "city_service_types" ADD CONSTRAINT "city_service_types_service_type_id_service_types_id_fkey" FOREIGN KEY ("service_type_id") REFERENCES "service_types"("id") ON DELETE RESTRICT;