CREATE TYPE "booking_status" AS ENUM('pending_payment', 'payment_confirmed', 'confirmed', 'vendor_offered', 'vendor_accepted', 'driver_assigned', 'driver_reached', 'trip_started', 'trip_completed', 'invoice_generated', 'settled', 'cancelled');--> statement-breakpoint
CREATE TABLE "booking_status_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"booking_id" uuid NOT NULL,
	"from_status" "booking_status",
	"to_status" "booking_status" NOT NULL,
	"actor_user_id" uuid,
	"actor_type" varchar(20) NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"reference" varchar(20) NOT NULL UNIQUE,
	"customer_user_id" uuid NOT NULL,
	"quote_id" uuid NOT NULL UNIQUE,
	"service_type_id" uuid NOT NULL,
	"vehicle_category_id" uuid NOT NULL,
	"pickup_city_id" uuid NOT NULL,
	"drop_city_id" uuid,
	"pickup" jsonb NOT NULL,
	"drop" jsonb,
	"pickup_at" timestamp with time zone NOT NULL,
	"return_at" timestamp with time zone,
	"hours" integer,
	"passengers" integer NOT NULL,
	"distance_km" double precision NOT NULL,
	"passenger_name" varchar(150) NOT NULL,
	"passenger_mobile" varchar(20) NOT NULL,
	"passenger_email" varchar(255),
	"special_notes" text,
	"fare_snapshot" jsonb NOT NULL,
	"total_paise" integer NOT NULL,
	"status" "booking_status" DEFAULT 'pending_payment'::"booking_status" NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"idempotency_key" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bookings_total_non_negative" CHECK ("total_paise" >= 0)
);
--> statement-breakpoint
CREATE INDEX "booking_status_history_booking_idx" ON "booking_status_history" ("booking_id","created_at");--> statement-breakpoint
CREATE INDEX "bookings_customer_idx" ON "bookings" ("customer_user_id","pickup_at");--> statement-breakpoint
CREATE INDEX "bookings_status_idx" ON "bookings" ("status","pickup_at");--> statement-breakpoint
CREATE INDEX "bookings_pickup_at_idx" ON "bookings" ("pickup_at");--> statement-breakpoint
CREATE UNIQUE INDEX "bookings_customer_idempotency_unique" ON "bookings" ("customer_user_id","idempotency_key") WHERE "idempotency_key" is not null;--> statement-breakpoint
ALTER TABLE "booking_status_history" ADD CONSTRAINT "booking_status_history_booking_id_bookings_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "booking_status_history" ADD CONSTRAINT "booking_status_history_actor_user_id_users_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_customer_user_id_users_id_fkey" FOREIGN KEY ("customer_user_id") REFERENCES "users"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_quote_id_quotes_id_fkey" FOREIGN KEY ("quote_id") REFERENCES "quotes"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_service_type_id_service_types_id_fkey" FOREIGN KEY ("service_type_id") REFERENCES "service_types"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_vehicle_category_id_vehicle_categories_id_fkey" FOREIGN KEY ("vehicle_category_id") REFERENCES "vehicle_categories"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_pickup_city_id_cities_id_fkey" FOREIGN KEY ("pickup_city_id") REFERENCES "cities"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_drop_city_id_cities_id_fkey" FOREIGN KEY ("drop_city_id") REFERENCES "cities"("id") ON DELETE RESTRICT;