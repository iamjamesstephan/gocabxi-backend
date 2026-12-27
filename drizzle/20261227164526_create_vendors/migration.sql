CREATE TYPE "vendor_status" AS ENUM('draft', 'submitted', 'under_review', 'approved', 'rejected', 'active', 'suspended', 'deactivated');--> statement-breakpoint
CREATE TABLE "vendor_cities" (
	"vendor_id" uuid,
	"city_id" uuid,
	CONSTRAINT "vendor_cities_pkey" PRIMARY KEY("vendor_id","city_id")
);
--> statement-breakpoint
CREATE TABLE "vendor_commercial_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"vendor_id" uuid NOT NULL,
	"model" varchar(20) NOT NULL,
	"commission_bp" integer,
	"fixed_payout_paise" integer,
	"minimum_payout_paise" integer DEFAULT 0 NOT NULL,
	"notes" text,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_until" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_commercial_terms_model" CHECK (("model" = 'commission' and "commission_bp" between 0 and 10000)
        or ("model" = 'fixed_payout' and "fixed_payout_paise" >= 0)),
	CONSTRAINT "vendor_commercial_terms_effective_order" CHECK ("effective_until" is null or "effective_until" > "effective_from")
);
--> statement-breakpoint
CREATE TABLE "vendor_service_types" (
	"vendor_id" uuid,
	"service_type_id" uuid,
	CONSTRAINT "vendor_service_types_pkey" PRIMARY KEY("vendor_id","service_type_id")
);
--> statement-breakpoint
CREATE TABLE "vendor_status_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"vendor_id" uuid NOT NULL,
	"from_status" "vendor_status",
	"to_status" "vendor_status" NOT NULL,
	"actor_user_id" uuid,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_vehicle_categories" (
	"vendor_id" uuid,
	"vehicle_category_id" uuid,
	CONSTRAINT "vendor_vehicle_categories_pkey" PRIMARY KEY("vendor_id","vehicle_category_id")
);
--> statement-breakpoint
CREATE TABLE "vendors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"code" varchar(20) NOT NULL UNIQUE,
	"display_name" varchar(150) NOT NULL,
	"legal_name" varchar(200),
	"business_type" varchar(40),
	"contact_name" varchar(150) NOT NULL,
	"mobile" varchar(20) NOT NULL,
	"email" varchar(255),
	"alternate_mobile" varchar(20),
	"website" varchar(255),
	"years_in_business" integer,
	"address" jsonb,
	"billing_address" jsonb,
	"pan" varchar(10),
	"gstin" varchar(15),
	"registration_number" varchar(50),
	"bank" jsonb,
	"driver_capacity" integer,
	"vehicle_capacity" integer,
	"status" "vendor_status" DEFAULT 'draft'::"vendor_status" NOT NULL,
	"status_reason" text,
	"submitted_at" timestamp with time zone,
	"approved_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "vendor_cities_city_idx" ON "vendor_cities" ("city_id");--> statement-breakpoint
CREATE INDEX "vendor_commercial_terms_vendor_idx" ON "vendor_commercial_terms" ("vendor_id","effective_from");--> statement-breakpoint
CREATE INDEX "vendor_status_history_vendor_idx" ON "vendor_status_history" ("vendor_id","created_at");--> statement-breakpoint
CREATE INDEX "vendors_status_idx" ON "vendors" ("status");--> statement-breakpoint
CREATE INDEX "vendors_mobile_idx" ON "vendors" ("mobile");--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_vendor_id_vendors_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_vendor_id_vendors_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "vendor_cities" ADD CONSTRAINT "vendor_cities_vendor_id_vendors_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "vendor_cities" ADD CONSTRAINT "vendor_cities_city_id_cities_id_fkey" FOREIGN KEY ("city_id") REFERENCES "cities"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "vendor_commercial_terms" ADD CONSTRAINT "vendor_commercial_terms_vendor_id_vendors_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "vendor_commercial_terms" ADD CONSTRAINT "vendor_commercial_terms_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "vendor_service_types" ADD CONSTRAINT "vendor_service_types_vendor_id_vendors_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "vendor_service_types" ADD CONSTRAINT "vendor_service_types_service_type_id_service_types_id_fkey" FOREIGN KEY ("service_type_id") REFERENCES "service_types"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "vendor_status_history" ADD CONSTRAINT "vendor_status_history_vendor_id_vendors_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "vendor_status_history" ADD CONSTRAINT "vendor_status_history_actor_user_id_users_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "vendor_vehicle_categories" ADD CONSTRAINT "vendor_vehicle_categories_vendor_id_vendors_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "vendor_vehicle_categories" ADD CONSTRAINT "vendor_vehicle_categories_C2lJwVOcox3i_fkey" FOREIGN KEY ("vehicle_category_id") REFERENCES "vehicle_categories"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;