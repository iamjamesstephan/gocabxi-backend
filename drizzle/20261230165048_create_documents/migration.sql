CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"owner_type" varchar(10) NOT NULL,
	"vendor_id" uuid NOT NULL,
	"driver_id" uuid,
	"vehicle_id" uuid,
	"type" varchar(40) NOT NULL,
	"document_number" varchar(60),
	"issue_date" date,
	"expiry_date" date,
	"files" jsonb NOT NULL,
	"status" varchar(10) DEFAULT 'pending' NOT NULL,
	"rejection_reason" text,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documents_owner" CHECK (("owner_type" = 'vendor' and "driver_id" is null and "vehicle_id" is null)
        or ("owner_type" = 'driver' and "driver_id" is not null and "vehicle_id" is null)
        or ("owner_type" = 'vehicle' and "vehicle_id" is not null and "driver_id" is null))
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "photo_key" varchar(200);--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN "photo_key" varchar(200);--> statement-breakpoint
CREATE INDEX "documents_vendor_idx" ON "documents" ("vendor_id","owner_type");--> statement-breakpoint
CREATE INDEX "documents_driver_idx" ON "documents" ("driver_id");--> statement-breakpoint
CREATE INDEX "documents_vehicle_idx" ON "documents" ("vehicle_id");--> statement-breakpoint
CREATE INDEX "documents_status_idx" ON "documents" ("status","created_at");--> statement-breakpoint
CREATE INDEX "documents_expiry_idx" ON "documents" ("expiry_date");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_vendor_id_vendors_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_driver_id_drivers_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_vehicle_id_vehicles_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_verified_by_users_id_fkey" FOREIGN KEY ("verified_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_uploaded_by_users_id_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE SET NULL;