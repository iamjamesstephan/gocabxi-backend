CREATE TYPE "driver_availability" AS ENUM('offline', 'available', 'assigned', 'on_trip');--> statement-breakpoint
CREATE TYPE "fleet_status" AS ENUM('pending', 'active', 'rejected', 'suspended', 'deactivated');--> statement-breakpoint
CREATE TABLE "driver_vehicles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"driver_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "drivers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"vendor_id" uuid NOT NULL,
	"user_id" uuid NOT NULL UNIQUE,
	"full_name" varchar(150) NOT NULL,
	"mobile" varchar(20) NOT NULL,
	"email" varchar(255),
	"date_of_birth" date,
	"gender" varchar(20),
	"address" text,
	"city_id" uuid,
	"emergency_contact_name" varchar(150),
	"emergency_contact_mobile" varchar(20),
	"gov_id_type" varchar(30),
	"gov_id_number" varchar(30),
	"license_number" varchar(20) NOT NULL,
	"license_category" varchar(20) NOT NULL,
	"license_issue_date" date,
	"license_expiry" date NOT NULL,
	"status" "fleet_status" DEFAULT 'pending'::"fleet_status" NOT NULL,
	"status_reason" text,
	"availability" "driver_availability" DEFAULT 'offline'::"driver_availability" NOT NULL,
	"verified_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fleet_status_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"entity_type" varchar(10) NOT NULL,
	"entity_id" uuid NOT NULL,
	"from_status" "fleet_status",
	"to_status" "fleet_status" NOT NULL,
	"actor_user_id" uuid,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vehicles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"vendor_id" uuid NOT NULL,
	"registration_number" varchar(15) NOT NULL UNIQUE,
	"make" varchar(60) NOT NULL,
	"model" varchar(60) NOT NULL,
	"vehicle_category_id" uuid NOT NULL,
	"fuel_type" varchar(20) NOT NULL,
	"seating_capacity" integer NOT NULL,
	"manufacturing_year" integer,
	"color" varchar(30),
	"has_ac" boolean DEFAULT true NOT NULL,
	"insurance_expiry" date NOT NULL,
	"permit_expiry" date NOT NULL,
	"fitness_expiry" date NOT NULL,
	"puc_expiry" date,
	"status" "fleet_status" DEFAULT 'pending'::"fleet_status" NOT NULL,
	"status_reason" text,
	"in_maintenance" boolean DEFAULT false NOT NULL,
	"verified_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vehicles_seating_positive" CHECK ("seating_capacity" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "driver_vehicles_active_unique" ON "driver_vehicles" ("driver_id","vehicle_id") WHERE "ended_at" is null;--> statement-breakpoint
CREATE INDEX "driver_vehicles_vehicle_idx" ON "driver_vehicles" ("vehicle_id");--> statement-breakpoint
CREATE INDEX "drivers_vendor_idx" ON "drivers" ("vendor_id","status");--> statement-breakpoint
CREATE INDEX "drivers_license_expiry_idx" ON "drivers" ("license_expiry");--> statement-breakpoint
CREATE UNIQUE INDEX "drivers_license_unique" ON "drivers" ("license_number");--> statement-breakpoint
CREATE INDEX "fleet_status_history_entity_idx" ON "fleet_status_history" ("entity_type","entity_id","created_at");--> statement-breakpoint
CREATE INDEX "vehicles_vendor_idx" ON "vehicles" ("vendor_id","status");--> statement-breakpoint
ALTER TABLE "driver_vehicles" ADD CONSTRAINT "driver_vehicles_driver_id_drivers_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "driver_vehicles" ADD CONSTRAINT "driver_vehicles_vehicle_id_vehicles_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "driver_vehicles" ADD CONSTRAINT "driver_vehicles_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_vendor_id_vendors_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_city_id_cities_id_fkey" FOREIGN KEY ("city_id") REFERENCES "cities"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "fleet_status_history" ADD CONSTRAINT "fleet_status_history_actor_user_id_users_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_vendor_id_vendors_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_vehicle_category_id_vehicle_categories_id_fkey" FOREIGN KEY ("vehicle_category_id") REFERENCES "vehicle_categories"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;