CREATE TABLE "trip_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"trip_id" uuid NOT NULL,
	"stage" varchar(20) NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"accuracy_m" double precision,
	"speed_kmh" double precision,
	"heading" double precision,
	"recorded_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "last_latitude" double precision;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "last_longitude" double precision;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "last_heading" double precision;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "last_speed_kmh" double precision;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "last_location_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "trip_locations_trip_idx" ON "trip_locations" ("trip_id","recorded_at");--> statement-breakpoint
CREATE INDEX "trip_locations_received_idx" ON "trip_locations" ("received_at");--> statement-breakpoint
ALTER TABLE "trip_locations" ADD CONSTRAINT "trip_locations_trip_id_trips_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE;