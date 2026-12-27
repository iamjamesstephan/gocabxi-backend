CREATE TYPE "trip_status" AS ENUM('assigned', 'confirmed', 'en_route', 'arrived', 'started', 'completed', 'cancelled');--> statement-breakpoint
CREATE TABLE "trip_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"trip_id" uuid NOT NULL,
	"type" varchar(40) NOT NULL,
	"latitude" double precision,
	"longitude" double precision,
	"note" text,
	"actor_user_id" uuid,
	"actor_type" varchar(20) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"booking_id" uuid NOT NULL UNIQUE,
	"driver_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"status" "trip_status" DEFAULT 'assigned'::"trip_status" NOT NULL,
	"start_otp" varchar(4) NOT NULL,
	"start_otp_attempts" integer DEFAULT 0 NOT NULL,
	"confirmed_at" timestamp with time zone,
	"en_route_at" timestamp with time zone,
	"arrived_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"start_odometer_km" integer,
	"end_odometer_km" integer,
	"actual_km" double precision,
	"waiting_minutes" integer,
	"toll_paise" integer,
	"parking_paise" integer,
	"other_expenses_paise" integer,
	"completion_notes" text,
	"has_open_exception" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "trip_events_trip_idx" ON "trip_events" ("trip_id","created_at");--> statement-breakpoint
CREATE INDEX "trips_driver_idx" ON "trips" ("driver_id","status");--> statement-breakpoint
CREATE INDEX "trips_exception_idx" ON "trips" ("has_open_exception") WHERE "has_open_exception";--> statement-breakpoint
ALTER TABLE "trip_events" ADD CONSTRAINT "trip_events_trip_id_trips_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "trip_events" ADD CONSTRAINT "trip_events_actor_user_id_users_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_booking_id_bookings_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_driver_id_drivers_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_vehicle_id_vehicles_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE RESTRICT;