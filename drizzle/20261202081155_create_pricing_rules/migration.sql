CREATE TYPE "charge_policy" AS ENUM('included', 'excluded', 'actual');--> statement-breakpoint
CREATE TYPE "driver_allowance_mode" AS ENUM('included', 'charged', 'excluded');--> statement-breakpoint
CREATE TYPE "pricing_method" AS ENUM('per_km', 'fixed', 'package');--> statement-breakpoint
CREATE TABLE "pricing_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" varchar(150) NOT NULL,
	"service_type_id" uuid NOT NULL,
	"vehicle_category_id" uuid NOT NULL,
	"city_id" uuid,
	"destination_city_id" uuid,
	"method" "pricing_method" NOT NULL,
	"base_fare_paise" integer DEFAULT 0 NOT NULL,
	"per_km_paise" integer DEFAULT 0 NOT NULL,
	"included_km" integer DEFAULT 0 NOT NULL,
	"extra_km_paise" integer DEFAULT 0 NOT NULL,
	"min_km_per_day" integer DEFAULT 0 NOT NULL,
	"package_hours" integer,
	"extra_hour_paise" integer DEFAULT 0 NOT NULL,
	"driver_allowance_mode" "driver_allowance_mode" DEFAULT 'included'::"driver_allowance_mode" NOT NULL,
	"driver_allowance_paise" integer DEFAULT 0 NOT NULL,
	"night_charge_paise" integer DEFAULT 0 NOT NULL,
	"night_start" time DEFAULT '22:00' NOT NULL,
	"night_end" time DEFAULT '06:00' NOT NULL,
	"waiting_free_minutes" integer DEFAULT 0 NOT NULL,
	"waiting_per_minute_paise" integer DEFAULT 0 NOT NULL,
	"toll_policy" "charge_policy" DEFAULT 'excluded'::"charge_policy" NOT NULL,
	"toll_paise" integer DEFAULT 0 NOT NULL,
	"parking_policy" "charge_policy" DEFAULT 'excluded'::"charge_policy" NOT NULL,
	"parking_paise" integer DEFAULT 0 NOT NULL,
	"permit_policy" "charge_policy" DEFAULT 'excluded'::"charge_policy" NOT NULL,
	"permit_paise" integer DEFAULT 0 NOT NULL,
	"minimum_fare_paise" integer DEFAULT 0 NOT NULL,
	"tax_rate_bp" integer DEFAULT 500 NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_until" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pricing_rules_amounts_non_negative" CHECK ("base_fare_paise" >= 0 and "per_km_paise" >= 0 and "included_km" >= 0
        and "extra_km_paise" >= 0 and "min_km_per_day" >= 0 and "extra_hour_paise" >= 0
        and "driver_allowance_paise" >= 0 and "night_charge_paise" >= 0
        and "waiting_free_minutes" >= 0 and "waiting_per_minute_paise" >= 0
        and "toll_paise" >= 0 and "parking_paise" >= 0 and "permit_paise" >= 0
        and "minimum_fare_paise" >= 0),
	CONSTRAINT "pricing_rules_tax_rate_range" CHECK ("tax_rate_bp" between 0 and 10000),
	CONSTRAINT "pricing_rules_destination_needs_city" CHECK ("destination_city_id" is null or "city_id" is not null),
	CONSTRAINT "pricing_rules_effective_order" CHECK ("effective_until" is null or "effective_until" > "effective_from"),
	CONSTRAINT "pricing_rules_package_hours" CHECK ("method" <> 'package' or ("package_hours" is not null and "package_hours" > 0))
);
--> statement-breakpoint
CREATE INDEX "pricing_rules_lookup_idx" ON "pricing_rules" ("service_type_id","vehicle_category_id","city_id","destination_city_id");--> statement-breakpoint
ALTER TABLE "pricing_rules" ADD CONSTRAINT "pricing_rules_service_type_id_service_types_id_fkey" FOREIGN KEY ("service_type_id") REFERENCES "service_types"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "pricing_rules" ADD CONSTRAINT "pricing_rules_vehicle_category_id_vehicle_categories_id_fkey" FOREIGN KEY ("vehicle_category_id") REFERENCES "vehicle_categories"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "pricing_rules" ADD CONSTRAINT "pricing_rules_city_id_cities_id_fkey" FOREIGN KEY ("city_id") REFERENCES "cities"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "pricing_rules" ADD CONSTRAINT "pricing_rules_destination_city_id_cities_id_fkey" FOREIGN KEY ("destination_city_id") REFERENCES "cities"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "pricing_rules" ADD CONSTRAINT "pricing_rules_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;