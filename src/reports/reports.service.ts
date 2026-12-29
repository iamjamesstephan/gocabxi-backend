import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { sql, type SQL } from 'drizzle-orm';
import { toRupees } from '../common/money.js';
import type { Database } from '../database/database.module.js';
import { rate, type Period } from './report-period.js';

type Row = Record<string, any>;

/** Grouping columns, by name (never taken from the request as SQL). */
const DAY = sql.raw(
  `to_char(b.created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD')`,
);
const ROUTE = sql.raw(
  `pc.name || ' → ' || coalesce(dc.name, b.drop ->> 'address', 'Local')`,
);
const BOOKING_GROUPS: Record<string, SQL> = {
  day: DAY,
  status: sql.raw('b.status::text'),
  service: sql.raw('st.name'),
  vehicle: sql.raw('vc.name'),
  route: ROUTE,
  city: sql.raw('pc.name'),
};
export const BOOKING_GROUP_KEYS = Object.keys(BOOKING_GROUPS);
export const REVENUE_GROUP_KEYS = ['day', 'service', 'route', 'vehicle'];

/** Joins that give a booking its names. */
const BOOKING_JOINS = sql.raw(`
  join service_types st on st.id = b.service_type_id
  join vehicle_categories vc on vc.id = b.vehicle_category_id
  join cities pc on pc.id = b.pickup_city_id
  left join cities dc on dc.id = b.drop_city_id`);

/** A captured payment (some may since be refunded). */
const CAPTURED = sql.raw(`('paid', 'partially_refunded', 'refunded')`);
const DOC_EXPIRY_DAYS = 30;

const money = (paise: unknown) => toRupees(Math.round(Number(paise ?? 0)));
const n = (v: unknown) => Number(v ?? 0);

/**
 * Dashboard figures and reports (SRS §27, ADM-001; Super Admin UI §1, §23;
 * Vendor UI §6). Money is in rupees; periods are Indian dates, both ends
 * included. Definitions are in the README.
 */
@Injectable()
export class ReportsService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  private async q(query: SQL): Promise<Row[]> {
    const result = (await this.db.execute(query)) as unknown as
      { rows?: Row[] } | Row[];
    return Array.isArray(result) ? result : (result.rows ?? []);
  }

  private async one(query: SQL): Promise<Row> {
    return (await this.q(query))[0] ?? {};
  }

  // --- Super Admin dashboard ---------------------------------------------------------

  async dashboard(p: Period) {
    const { start, end } = p;
    const [
      bookingsRow,
      trips,
      money_,
      vendorsRow,
      fleet,
      docs,
      support,
      payments,
    ] = await Promise.all([
      this.one(sql`
        select count(*) filter (where created_at >= ${start} and created_at < ${end})::int as total,
               count(*) filter (where status = 'pending_payment')::int as pending_payment,
               count(*) filter (where created_at >= ${start} and created_at < ${end}
                 and exists (select 1 from payments p where p.booking_id = bookings.id
                   and p.purpose = 'booking' and p.status in ${CAPTURED}))::int as confirmed,
               count(*) filter (where cancelled_at >= ${start} and cancelled_at < ${end})::int as cancelled
          from bookings`),
      this.one(sql`
        select count(*) filter (where status = 'started')::int as active,
               count(*) filter (where status in ('assigned', 'confirmed', 'en_route', 'arrived'))::int as upcoming,
               count(*) filter (where status = 'completed' and completed_at >= ${start} and completed_at < ${end})::int as completed,
               count(*) filter (where has_open_exception)::int as open_exceptions
          from trips`),
      this.revenueTotals(p),
      this.one(sql`
        select count(*) filter (where status = 'active')::int as active,
               count(*) filter (where status in ('submitted', 'under_review'))::int as pending_approval
          from vendors`),
      this.one(sql`
        select (select count(*) from drivers where status = 'active')::int as active_drivers,
               (select count(*) from drivers where status = 'active' and availability = 'available')::int as available_drivers,
               (select count(*) from drivers where availability = 'on_trip')::int as drivers_on_trip,
               (select count(*) from drivers where status = 'pending')::int as pending_drivers,
               (select count(*) from vehicles where status = 'active')::int as active_vehicles,
               (select count(*) from vehicles where status = 'pending')::int as pending_vehicles`),
      this.expiringDocuments(null),
      this.one(sql`
        select count(*) filter (where status not in ('resolved', 'closed'))::int as open,
               count(*) filter (where status in ('open', 'in_progress', 'waiting_on_customer')
                 and (resolution_due_at < now() or (first_responded_at is null and first_response_due_at < now())))::int as breached
          from support_tickets`),
      this.one(sql`
        select (select count(*) from payments where status = 'failed'
                  and created_at >= ${start} and created_at < ${end})::int as failed,
               (select count(*) from refunds where status in ('pending', 'failed'))::int as pending_refunds,
               (select coalesce(sum(amount_paise), 0) from refunds where status in ('pending', 'failed'))::float8 as pending_refunds_paise`),
    ]);
    return {
      period: { from: p.from, to: p.to },
      bookings: {
        total: n(bookingsRow.total),
        pendingPayment: n(bookingsRow.pending_payment),
        confirmed: n(bookingsRow.confirmed),
        cancelled: n(bookingsRow.cancelled),
      },
      trips: {
        active: n(trips.active),
        upcoming: n(trips.upcoming),
        completed: n(trips.completed),
        openExceptions: n(trips.open_exceptions),
      },
      revenue: money_,
      vendors: {
        active: n(vendorsRow.active),
        pendingApproval: n(vendorsRow.pending_approval),
      },
      drivers: {
        active: n(fleet.active_drivers),
        available: n(fleet.available_drivers),
        onTrip: n(fleet.drivers_on_trip),
        pendingVerification: n(fleet.pending_drivers),
        // Driver wallets are not part of the platform yet.
        lowWallet: null,
      },
      vehicles: {
        active: n(fleet.active_vehicles),
        pendingVerification: n(fleet.pending_vehicles),
      },
      documents: docs,
      support: { open: n(support.open), breached: n(support.breached) },
      payments: {
        failed: n(payments.failed),
        pendingRefunds: n(payments.pending_refunds),
        pendingRefundAmount: money(payments.pending_refunds_paise),
      },
    };
  }

  /** Money in the period: collected, refunded, invoiced, GST, commission, vendor payout. */
  private async revenueTotals(p: Period) {
    const { start, end } = p;
    const r = await this.one(sql`
      select
        (select coalesce(sum(amount_paise), 0) from payments
          where status in ${CAPTURED} and paid_at >= ${start} and paid_at < ${end})::float8 as collected,
        (select coalesce(sum(amount_paise), 0) from refunds
          where status = 'processed' and processed_at >= ${start} and processed_at < ${end})::float8 as refunded,
        (select coalesce(sum(cancellation_charge_paise), 0) from bookings
          where cancelled_at >= ${start} and cancelled_at < ${end})::float8 as cancellation_charges,
        (select count(*) from invoices where issued_at >= ${start} and issued_at < ${end})::int as invoices,
        (select coalesce(sum(total_paise), 0) from invoices where issued_at >= ${start} and issued_at < ${end})::float8 as invoiced,
        (select coalesce(sum(taxable_paise), 0) from invoices where issued_at >= ${start} and issued_at < ${end})::float8 as taxable,
        (select coalesce(sum(cgst_paise + sgst_paise + igst_paise), 0) from invoices
          where issued_at >= ${start} and issued_at < ${end})::float8 as tax,
        (select coalesce(sum(non_taxable_paise), 0) from invoices where issued_at >= ${start} and issued_at < ${end})::float8 as reimbursements,
        (select coalesce(sum((b.fare_snapshot -> 'fare' ->> 'discountPaise')::int), 0)
           from invoices i join bookings b on b.id = i.booking_id
          where i.issued_at >= ${start} and i.issued_at < ${end})::float8 as discounts,
        (select coalesce(sum(e.commission_paise), 0) from vendor_earnings e join invoices i on i.id = e.invoice_id
          where i.issued_at >= ${start} and i.issued_at < ${end} and e.status <> 'on_hold')::float8 as commission,
        (select coalesce(sum(e.payout_paise), 0) from vendor_earnings e join invoices i on i.id = e.invoice_id
          where i.issued_at >= ${start} and i.issued_at < ${end})::float8 as vendor_payout`);
    return {
      collected: money(r.collected),
      refunded: money(r.refunded),
      netCollected: money(n(r.collected) - n(r.refunded)),
      cancellationCharges: money(r.cancellation_charges),
      invoices: n(r.invoices),
      invoiced: money(r.invoiced),
      taxableValue: money(r.taxable),
      gst: money(r.tax),
      reimbursements: money(r.reimbursements),
      discounts: money(r.discounts),
      vendorPayout: money(r.vendor_payout),
      commission: money(r.commission),
    };
  }

  /** Active drivers' licences and active vehicles' papers expiring soon or already expired. */
  private async expiringDocuments(vendorId: string | null) {
    const scope = vendorId ? sql`and vendor_id = ${vendorId}` : sql``;
    const soon = sql`current_date + ${DOC_EXPIRY_DAYS}::int`;
    const r = await this.one(sql`
      select
        (select count(*) from drivers where status = 'active' ${scope} and license_expiry < current_date)::int
        + (select count(*) from vehicles where status = 'active' ${scope}
            and least(insurance_expiry, permit_expiry, fitness_expiry, coalesce(puc_expiry, 'infinity'::date)) < current_date)::int as expired,
        (select count(*) from drivers where status = 'active' ${scope}
            and license_expiry >= current_date and license_expiry < ${soon})::int
        + (select count(*) from vehicles where status = 'active' ${scope}
            and least(insurance_expiry, permit_expiry, fitness_expiry, coalesce(puc_expiry, 'infinity'::date)) >= current_date
            and least(insurance_expiry, permit_expiry, fitness_expiry, coalesce(puc_expiry, 'infinity'::date)) < ${soon})::int as expiring`);
    return { expired: n(r.expired), expiringWithin30Days: n(r.expiring) };
  }

  // --- Reports -------------------------------------------------------------------

  /** Booking count, status, route, service, vehicle and cancellation rate, by booking date. */
  async bookings(p: Period, groupBy = 'day') {
    const key = BOOKING_GROUPS[groupBy];
    if (!key)
      throw new BadRequestException(
        `groupBy must be one of ${BOOKING_GROUP_KEYS.join(', ')}`,
      );
    const rows = await this.q(sql`
      select ${key} as key,
             count(*)::int as bookings,
             count(*) filter (where b.status = 'cancelled')::int as cancelled,
             count(*) filter (where b.status in ('trip_completed', 'invoice_generated', 'settled'))::int as completed,
             count(*) filter (where b.status = 'pending_payment')::int as pending_payment
        from bookings b ${BOOKING_JOINS}
       where b.created_at >= ${p.start} and b.created_at < ${p.end}
       group by 1 order by 1`);
    const byStatus = await this.q(sql`
      select status::text as status, count(*)::int as n from bookings
       where created_at >= ${p.start} and created_at < ${p.end} group by 1 order by 1`);
    const total = rows.reduce((s, r) => s + n(r.bookings), 0);
    const cancelled = rows.reduce((s, r) => s + n(r.cancelled), 0);
    return {
      period: { from: p.from, to: p.to },
      groupBy,
      summary: {
        bookings: total,
        cancelled,
        cancellationRate: rate(cancelled, total),
        byStatus: Object.fromEntries(byStatus.map((s) => [s.status, n(s.n)])),
      },
      rows: rows.map((r) => ({
        [groupBy]: r.key,
        bookings: n(r.bookings),
        completed: n(r.completed),
        cancelled: n(r.cancelled),
        pendingPayment: n(r.pending_payment),
        cancellationRate: rate(n(r.cancelled), n(r.bookings)),
      })),
    };
  }

  /** Gross fare, discounts, tax and net, by invoice date; grouped by day, service, route or vehicle. */
  async revenue(p: Period, groupBy = 'day') {
    if (!REVENUE_GROUP_KEYS.includes(groupBy)) {
      throw new BadRequestException(
        `groupBy must be one of ${REVENUE_GROUP_KEYS.join(', ')}`,
      );
    }
    const key =
      groupBy === 'day'
        ? sql.raw(
            `to_char(i.issued_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD')`,
          )
        : BOOKING_GROUPS[groupBy];
    const rows = await this.q(sql`
      select ${key} as key,
             count(*)::int as invoices,
             sum(i.taxable_paise)::float8 as taxable,
             sum((b.fare_snapshot -> 'fare' ->> 'discountPaise')::int)::float8 as discounts,
             sum(i.cgst_paise + i.sgst_paise + i.igst_paise)::float8 as gst,
             sum(i.non_taxable_paise)::float8 as reimbursements,
             sum(i.total_paise)::float8 as invoiced,
             coalesce(sum(e.commission_paise) filter (where e.status <> 'on_hold'), 0)::float8 as commission,
             coalesce(sum(e.payout_paise), 0)::float8 as vendor_payout
        from invoices i
        join bookings b on b.id = i.booking_id ${BOOKING_JOINS}
        left join vendor_earnings e on e.invoice_id = i.id
       where i.issued_at >= ${p.start} and i.issued_at < ${p.end}
       group by 1 order by 1`);
    return {
      period: { from: p.from, to: p.to },
      groupBy,
      summary: await this.revenueTotals(p),
      rows: rows.map((r) => ({
        [groupBy]: r.key,
        invoices: n(r.invoices),
        // Fare before discount and GST.
        grossFare: money(n(r.taxable) + n(r.discounts)),
        discounts: money(r.discounts),
        taxableValue: money(r.taxable),
        gst: money(r.gst),
        reimbursements: money(r.reimbursements),
        invoiced: money(r.invoiced),
        vendorPayout: money(r.vendor_payout),
        commission: money(r.commission),
        averageFare: money(n(r.invoiced) / Math.max(1, n(r.invoices))),
      })),
    };
  }

  /** Offers, acceptance, completion, cancellation and payout per vendor. */
  async vendors(p: Period, vendorId?: string) {
    const only = vendorId
      ? sql`where v.id = ${vendorId}`
      : sql`where v.status <> 'draft'`;
    const rows = await this.q(sql`
      select v.id, v.code, v.display_name, v.status::text as status,
        coalesce(o.offers, 0)::int as offers, coalesce(o.accepted, 0)::int as accepted,
        coalesce(o.rejected, 0)::int as rejected, coalesce(o.expired, 0)::int as expired, coalesce(o.decided, 0)::int as decided,
        coalesce(o.within_time, 0)::int as within_time, o.avg_response_minutes::float8 as avg_response_minutes,
        coalesce(a.assigned, 0)::int as assigned, coalesce(a.completed, 0)::int as completed,
        coalesce(a.cancelled, 0)::int as cancelled, coalesce(a.reassigned_away, 0)::int as reassigned_away,
        coalesce(e.payout, 0)::float8 as payout, coalesce(e.commission, 0)::float8 as commission,
        rt.rating, coalesce(rt.ratings, 0)::int as ratings
      from vendors v
      left join (
        select vendor_id, count(*) as offers,
               count(*) filter (where status = 'accepted') as accepted,
               count(*) filter (where status = 'rejected') as rejected,
               count(*) filter (where status = 'expired') as expired,
               count(*) filter (where status in ('accepted', 'rejected', 'expired')) as decided,
               count(*) filter (where status in ('accepted', 'rejected') and responded_at <= respond_by) as within_time,
               avg(extract(epoch from responded_at - offered_at) / 60) filter (where status in ('accepted', 'rejected')) as avg_response_minutes
          from booking_offers where offered_at >= ${p.start} and offered_at < ${p.end} group by vendor_id
      ) o on o.vendor_id = v.id
      left join (
        select da.vendor_id, count(distinct da.booking_id) as assigned,
               count(distinct da.booking_id) filter (where t.status = 'completed' and da.is_active) as completed,
               count(distinct da.booking_id) filter (where b.status = 'cancelled') as cancelled,
               count(*) filter (where not da.is_active and b.status <> 'cancelled') as reassigned_away
          from driver_assignments da
          join bookings b on b.id = da.booking_id
          left join trips t on t.booking_id = da.booking_id
         where da.assigned_at >= ${p.start} and da.assigned_at < ${p.end}
         group by da.vendor_id
      ) a on a.vendor_id = v.id
      left join (
        select e.vendor_id, sum(e.payout_paise) as payout,
               sum(e.commission_paise) filter (where e.status <> 'on_hold') as commission
          from vendor_earnings e join invoices i on i.id = e.invoice_id
         where i.issued_at >= ${p.start} and i.issued_at < ${p.end} group by e.vendor_id
      ) e on e.vendor_id = v.id
      left join (
        select vendor_id, avg(stars)::float8 as rating, count(*)::int as ratings
          from trip_ratings
         where hidden_at is null and created_at >= ${p.start} and created_at < ${p.end}
         group by vendor_id
      ) rt on rt.vendor_id = v.id
      ${only}
      order by coalesce(o.offers, 0) desc, v.display_name`);
    return {
      period: { from: p.from, to: p.to },
      rows: rows.map((r) => {
        const responded = n(r.accepted) + n(r.rejected);
        return {
          vendorCode: r.code,
          vendor: r.display_name,
          status: r.status,
          offers: n(r.offers),
          accepted: n(r.accepted),
          rejected: n(r.rejected),
          expired: n(r.expired),
          // Withdrawn (booking cancelled) and still-open offers don't count.
          acceptanceRate: rate(n(r.accepted), n(r.decided)),
          rejectionRate: rate(n(r.rejected), responded),
          respondedInTime: rate(n(r.within_time), n(r.decided)),
          averageResponseMinutes:
            r.avg_response_minutes === null
              ? null
              : Math.round(n(r.avg_response_minutes) * 10) / 10,
          assigned: n(r.assigned),
          completed: n(r.completed),
          cancelled: n(r.cancelled),
          completionRate: rate(n(r.completed), n(r.assigned)),
          cancellationRate: rate(n(r.cancelled), n(r.assigned)),
          reassignedAway: n(r.reassigned_away),
          rating: r.rating === null ? null : Math.round(n(r.rating) * 10) / 10,
          ratings: n(r.ratings),
          payout: money(r.payout),
          commission: money(r.commission),
        };
      }),
    };
  }

  /** Trips, completion, cancellations and incidents per driver. */
  async drivers(p: Period, vendorId?: string) {
    const only = vendorId ? sql`where d.vendor_id = ${vendorId}` : sql``;
    const rows = await this.q(sql`
      select d.full_name, d.mobile, d.status::text as status, d.availability::text as availability,
             v.display_name as vendor,
             coalesce(a.assigned, 0)::int as assigned, coalesce(a.completed, 0)::int as completed,
             coalesce(a.cancelled, 0)::int as cancelled, coalesce(x.incidents, 0)::int as incidents,
             rt.rating, coalesce(rt.ratings, 0)::int as ratings,
             coalesce(a.km, 0)::float8 as km
        from drivers d
        join vendors v on v.id = d.vendor_id
        left join (
          select da.driver_id, count(distinct da.booking_id) as assigned,
                 count(distinct t.booking_id) filter (where t.status = 'completed' and t.driver_id = da.driver_id) as completed,
                 count(distinct da.booking_id) filter (where b.status = 'cancelled') as cancelled,
                 sum(t.actual_km) filter (where t.status = 'completed' and t.driver_id = da.driver_id) as km
            from driver_assignments da
            join bookings b on b.id = da.booking_id
            left join trips t on t.booking_id = da.booking_id
           where da.assigned_at >= ${p.start} and da.assigned_at < ${p.end}
           group by da.driver_id
        ) a on a.driver_id = d.id
        left join (
          select t.driver_id, count(*) as incidents from trip_events ev join trips t on t.id = ev.trip_id
           where ev.type = 'exception' and ev.created_at >= ${p.start} and ev.created_at < ${p.end}
           group by t.driver_id
        ) x on x.driver_id = d.id
      left join (
        select driver_id, avg(stars)::float8 as rating, count(*)::int as ratings
          from trip_ratings
         where hidden_at is null and created_at >= ${p.start} and created_at < ${p.end}
         group by driver_id
      ) rt on rt.driver_id = d.id
        ${only}
        order by coalesce(a.completed, 0) desc, d.full_name`);
    return {
      period: { from: p.from, to: p.to },
      rows: rows.map((r) => ({
        driver: r.full_name,
        mobile: r.mobile,
        vendor: r.vendor,
        status: r.status,
        availability: r.availability,
        assigned: n(r.assigned),
        completed: n(r.completed),
        cancelled: n(r.cancelled),
        completionRate: rate(n(r.completed), n(r.assigned)),
        incidents: n(r.incidents),
        km: Math.round(n(r.km)),
        // Customer ratings given in the period (hidden ones excluded).
        rating: r.rating === null ? null : Math.round(n(r.rating) * 10) / 10,
        ratings: n(r.ratings),
      })),
    };
  }

  /** Total, new and repeat customers, booking frequency and cancellation rate. */
  async customers(p: Period) {
    const { start, end } = p;
    const s = await this.one(sql`
      with c as (select distinct ur.user_id from user_roles ur join roles r on r.id = ur.role_id where r.key = 'customer'),
           b as (select customer_user_id, count(*) as bookings, count(*) filter (where status = 'cancelled') as cancelled
                   from bookings where created_at >= ${start} and created_at < ${end} group by 1)
      select (select count(*) from c)::int as total,
             (select count(*) from users u join c on c.user_id = u.id where u.created_at >= ${start} and u.created_at < ${end})::int as new,
             (select count(*) from b)::int as active,
             (select count(*) from b where bookings >= 2)::int as repeat,
             (select coalesce(sum(bookings), 0) from b)::int as bookings,
             (select coalesce(sum(cancelled), 0) from b)::int as cancelled`);
    const rows = await this.q(sql`
      select u.full_name, u.mobile, count(*)::int as bookings,
             count(*) filter (where b.status = 'cancelled')::int as cancelled,
             count(*) filter (where b.status in ('trip_completed', 'invoice_generated', 'settled'))::int as completed,
             coalesce(sum(i.total_paise), 0)::float8 as invoiced,
             min(b.created_at) as first_booking, max(b.created_at) as last_booking
        from bookings b join users u on u.id = b.customer_user_id
        left join invoices i on i.booking_id = b.id
       where b.created_at >= ${start} and b.created_at < ${end}
       group by u.id order by count(*) desc, u.full_name limit 500`);
    return {
      period: { from: p.from, to: p.to },
      summary: {
        totalCustomers: n(s.total),
        newCustomers: n(s.new),
        customersWhoBooked: n(s.active),
        repeatCustomers: n(s.repeat),
        repeatRate: rate(n(s.repeat), n(s.active)),
        bookingsPerCustomer: n(s.active)
          ? Math.round((n(s.bookings) / n(s.active)) * 100) / 100
          : null,
        cancellationRate: rate(n(s.cancelled), n(s.bookings)),
      },
      rows: rows.map((r) => ({
        customer: r.full_name,
        mobile: r.mobile,
        bookings: n(r.bookings),
        completed: n(r.completed),
        cancelled: n(r.cancelled),
        invoiced: money(r.invoiced),
        firstBooking: r.first_booking,
        lastBooking: r.last_booking,
      })),
    };
  }

  /** Volume, revenue, average fare and demand per route. */
  async routes(p: Period) {
    const rows = await this.q(sql`
      select ${ROUTE} as route, st.name as service,
             count(*)::int as bookings,
             count(*) filter (where b.status <> 'pending_payment' and b.status <> 'cancelled')::int as confirmed,
             count(*) filter (where b.status = 'cancelled')::int as cancelled,
             count(i.id)::int as invoiced_trips,
             coalesce(sum(i.total_paise), 0)::float8 as revenue,
             avg(b.distance_km)::float8 as avg_km,
             count(distinct b.customer_user_id)::int as customers
        from bookings b ${BOOKING_JOINS}
        left join invoices i on i.booking_id = b.id
       where b.created_at >= ${p.start} and b.created_at < ${p.end}
       group by 1, 2 order by count(*) desc, 1`);
    return {
      period: { from: p.from, to: p.to },
      rows: rows.map((r) => ({
        route: r.route,
        service: r.service,
        bookings: n(r.bookings),
        confirmed: n(r.confirmed),
        cancelled: n(r.cancelled),
        customers: n(r.customers),
        revenue: money(r.revenue),
        averageFare: n(r.invoiced_trips)
          ? money(n(r.revenue) / n(r.invoiced_trips))
          : null,
        averageKm: r.avg_km === null ? null : Math.round(n(r.avg_km)),
      })),
    };
  }

  /** Paid, failed, pending, refunded and partially refunded. */
  async payments(p: Period) {
    const { start, end } = p;
    const byStatus = await this.q(sql`
      select status::text as status, purpose, count(*)::int as n, coalesce(sum(amount_paise), 0)::float8 as amount
        from payments where created_at >= ${start} and created_at < ${end} group by 1, 2 order by 1, 2`);
    const refundsByStatus = await this.q(sql`
      select status::text as status, count(*)::int as n, coalesce(sum(amount_paise), 0)::float8 as amount
        from refunds where created_at >= ${start} and created_at < ${end} group by 1 order by 1`);
    const rows = await this.q(sql`
      select to_char(created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as day,
             count(*) filter (where status in ${CAPTURED})::int as paid,
             coalesce(sum(amount_paise) filter (where status in ${CAPTURED}), 0)::float8 as paid_amount,
             count(*) filter (where status = 'failed')::int as failed,
             count(*) filter (where status = 'initiated')::int as pending
        from payments where created_at >= ${start} and created_at < ${end} group by 1 order by 1`);
    const sum = (status: string) => byStatus.filter((s) => s.status === status);
    const total = (list: Row[]) => ({
      count: list.reduce((s, r) => s + n(r.n), 0),
      amount: money(list.reduce((s, r) => s + n(r.amount), 0)),
    });
    return {
      period: { from: p.from, to: p.to },
      summary: {
        paid: total(sum('paid')),
        partiallyRefunded: total(sum('partially_refunded')),
        refunded: total(sum('refunded')),
        failed: total(sum('failed')),
        pending: total(sum('initiated')),
        balancePayments: total(
          byStatus.filter(
            (s) =>
              s.purpose === 'balance' &&
              s.status !== 'failed' &&
              s.status !== 'initiated',
          ),
        ),
        refunds: Object.fromEntries(
          refundsByStatus.map((r) => [
            r.status,
            { count: n(r.n), amount: money(r.amount) },
          ]),
        ),
      },
      rows: rows.map((r) => ({
        day: r.day,
        paid: n(r.paid),
        paidAmount: money(r.paid_amount),
        failed: n(r.failed),
        pending: n(r.pending),
      })),
    };
  }

  /** Vendor payable, commission and settlement status. */
  async settlements(p: Period) {
    const totals = await this.q(sql`
      select status::text as status, count(*)::int as n, coalesce(sum(payout_paise), 0)::float8 as payout
        from vendor_earnings group by 1`);
    const batches = await this.q(sql`
      select status::text as status, count(*)::int as n, coalesce(sum(payout_paise), 0)::float8 as payout
        from vendor_settlements where created_at >= ${p.start} and created_at < ${p.end} group by 1`);
    const rows = await this.q(sql`
      select v.code, v.display_name,
             coalesce(sum(e.payout_paise) filter (where e.status = 'pending'), 0)::float8 as pending,
             count(*) filter (where e.status = 'on_hold')::int as on_hold,
             coalesce(sum(e.payout_paise) filter (where e.status = 'in_settlement'), 0)::float8 as in_settlement,
             coalesce(sum(e.payout_paise) filter (where e.status = 'settled'), 0)::float8 as settled,
             coalesce(sum(e.commission_paise) filter (where e.status <> 'on_hold'), 0)::float8 as commission,
             coalesce(sum(e.reimbursements_paise), 0)::float8 as reimbursements,
             (select max(s.paid_at) from vendor_settlements s where s.vendor_id = v.id and s.status = 'paid') as last_paid_at
        from vendor_earnings e join vendors v on v.id = e.vendor_id
       group by v.id order by v.display_name`);
    const of = (list: Row[], status: string) => {
      const r = list.find((x) => x.status === status);
      return { count: n(r?.n), amount: money(r?.payout) };
    };
    return {
      period: { from: p.from, to: p.to },
      summary: {
        // Everything to date: what is owed and what has been paid.
        earnings: {
          pending: of(totals, 'pending'),
          onHold: of(totals, 'on_hold'),
          inSettlement: of(totals, 'in_settlement'),
          settled: of(totals, 'settled'),
        },
        // Batches created in the period.
        settlements: {
          draft: of(batches, 'draft'),
          approved: of(batches, 'approved'),
          paid: of(batches, 'paid'),
          cancelled: of(batches, 'cancelled'),
        },
      },
      rows: rows.map((r) => ({
        vendorCode: r.code,
        vendor: r.display_name,
        payable: money(n(r.pending) + n(r.in_settlement)),
        pending: money(r.pending),
        onHoldTrips: n(r.on_hold),
        inSettlement: money(r.in_settlement),
        settled: money(r.settled),
        commission: money(r.commission),
        reimbursements: money(r.reimbursements),
        lastPaidAt: r.last_paid_at,
      })),
    };
  }

  /** Vendor SLA, allocation time, reassignment and rejection rates. */
  async operations(p: Period) {
    const { start, end } = p;
    const s = await this.one(sql`
      with paid as (
        select b.id, min(pay.paid_at) as paid_at from bookings b
          join payments pay on pay.booking_id = b.id and pay.purpose = 'booking' and pay.status in ${CAPTURED}
         where pay.paid_at >= ${start} and pay.paid_at < ${end}
         group by b.id
      ), firsts as (
        select paid.id, paid.paid_at,
               (select min(o.offered_at) from booking_offers o where o.booking_id = paid.id) as first_offer,
               (select min(da.assigned_at) from driver_assignments da where da.booking_id = paid.id) as first_assignment,
               (select count(*) from driver_assignments da where da.booking_id = paid.id) as assignments,
               (select count(*) from booking_offers o where o.booking_id = paid.id) as offers
          from paid
      )
      select count(*)::int as paid,
             count(*) filter (where first_assignment is not null)::int as allocated,
             avg(extract(epoch from first_offer - paid_at) / 60) filter (where first_offer is not null)::float8 as avg_offer_minutes,
             avg(extract(epoch from first_assignment - paid_at) / 60) filter (where first_assignment is not null)::float8 as avg_allocation_minutes,
             count(*) filter (where assignments > 1)::int as reassigned,
             count(*) filter (where offers > 1)::int as reoffered
        from firsts`);
    const o = await this.one(sql`
      select count(*)::int as offers,
             count(*) filter (where status = 'accepted')::int as accepted,
             count(*) filter (where status = 'rejected')::int as rejected,
             count(*) filter (where status = 'expired')::int as expired,
             count(*) filter (where status in ('accepted', 'rejected', 'expired'))::int as decided,
             count(*) filter (where status in ('accepted', 'rejected') and responded_at <= respond_by)::int as in_time,
             avg(extract(epoch from responded_at - offered_at) / 60) filter (where status in ('accepted', 'rejected'))::float8 as avg_response
        from booking_offers where offered_at >= ${start} and offered_at < ${end}`);
    const vendorRows = (await this.vendors(p)).rows.filter((r) => r.offers > 0);
    const round = (v: unknown) =>
      v === null || v === undefined ? null : Math.round(n(v) * 10) / 10;
    return {
      period: { from: p.from, to: p.to },
      summary: {
        paidBookings: n(s.paid),
        allocated: n(s.allocated),
        averageMinutesToFirstOffer: round(s.avg_offer_minutes),
        averageAllocationMinutes: round(s.avg_allocation_minutes),
        reassignmentRate: rate(n(s.reassigned), n(s.allocated)),
        reofferRate: rate(n(s.reoffered), n(s.paid)),
        offers: n(o.offers),
        vendorAcceptanceRate: rate(n(o.accepted), n(o.decided)),
        vendorRejectionRate: rate(n(o.rejected), n(o.accepted) + n(o.rejected)),
        offerExpiryRate: rate(n(o.expired), n(o.decided)),
        vendorSla: rate(n(o.in_time), n(o.decided)),
        averageVendorResponseMinutes: round(o.avg_response),
      },
      rows: vendorRows.map((r) => ({
        vendorCode: r.vendorCode,
        vendor: r.vendor,
        offers: r.offers,
        respondedInTime: r.respondedInTime,
        averageResponseMinutes: r.averageResponseMinutes,
        expired: r.expired,
        rejectionRate: r.rejectionRate,
        reassignedAway: r.reassignedAway,
      })),
    };
  }

  // --- Vendor dashboard ------------------------------------------------------------

  async vendorDashboard(vendorId: string, p: Period) {
    const { start, end } = p;
    const [b, fleet, money_, docs] = await Promise.all([
      this.one(sql`
        select
          (select count(*) from booking_offers where vendor_id = ${vendorId} and status = 'offered')::int as new_offers,
          (select count(*) from booking_offers o join bookings bk on bk.id = o.booking_id
            where o.vendor_id = ${vendorId} and o.status = 'accepted' and bk.status = 'vendor_accepted')::int as awaiting_driver,
          (select count(*) from booking_offers where vendor_id = ${vendorId} and status = 'accepted'
            and responded_at >= ${start} and responded_at < ${end})::int as accepted,
          (select count(*) from booking_offers where vendor_id = ${vendorId} and status = 'rejected'
            and responded_at >= ${start} and responded_at < ${end})::int as rejected,
          (select count(*) from booking_offers where vendor_id = ${vendorId}
            and offered_at >= ${start} and offered_at < ${end})::int as offers,
          (select count(*) from booking_offers where vendor_id = ${vendorId} and status in ('accepted', 'rejected', 'expired')
            and offered_at >= ${start} and offered_at < ${end})::int as decided,
          (select avg(stars) from trip_ratings where vendor_id = ${vendorId} and hidden_at is null
            and created_at >= ${start} and created_at < ${end})::float8 as rating,
          (select count(*) from trip_ratings where vendor_id = ${vendorId} and hidden_at is null
            and created_at >= ${start} and created_at < ${end})::int as ratings,
          (select count(*) from driver_assignments da join trips t on t.booking_id = da.booking_id
            where da.vendor_id = ${vendorId} and da.is_active and t.status in ('assigned', 'confirmed', 'en_route', 'arrived'))::int as upcoming,
          (select count(*) from driver_assignments da join trips t on t.booking_id = da.booking_id
            where da.vendor_id = ${vendorId} and da.is_active and t.status = 'started')::int as active,
          (select count(*) from driver_assignments da join trips t on t.booking_id = da.booking_id
            where da.vendor_id = ${vendorId} and da.is_active and t.status = 'completed'
              and t.completed_at >= ${start} and t.completed_at < ${end})::int as completed,
          (select count(distinct da.booking_id) from driver_assignments da join bookings bk on bk.id = da.booking_id
            where da.vendor_id = ${vendorId} and bk.status = 'cancelled'
              and bk.cancelled_at >= ${start} and bk.cancelled_at < ${end})::int as cancelled,
          (select count(distinct da.booking_id) from driver_assignments da
            where da.vendor_id = ${vendorId} and da.assigned_at >= ${start} and da.assigned_at < ${end})::int as assigned`),
      this.one(sql`
        select
          (select count(*) from drivers where vendor_id = ${vendorId} and status <> 'deactivated')::int as drivers,
          (select count(*) from drivers where vendor_id = ${vendorId} and status = 'active' and availability = 'available')::int as available,
          (select count(*) from drivers where vendor_id = ${vendorId} and availability = 'assigned')::int as assigned,
          (select count(*) from drivers where vendor_id = ${vendorId} and availability = 'on_trip')::int as on_trip,
          (select count(*) from drivers where vendor_id = ${vendorId} and status = 'active' and availability = 'offline')::int as offline,
          (select count(*) from drivers where vendor_id = ${vendorId} and status in ('suspended', 'rejected'))::int as blocked,
          (select count(*) from vehicles where vendor_id = ${vendorId} and status <> 'deactivated')::int as vehicles,
          (select count(*) from vehicles vh where vh.vendor_id = ${vendorId} and vh.status = 'active' and not vh.in_maintenance
            and not exists (select 1 from driver_assignments da join trips t on t.booking_id = da.booking_id
              where da.vehicle_id = vh.id and da.is_active and t.status not in ('completed', 'cancelled')))::int as vehicles_available,
          (select count(distinct da.vehicle_id) from driver_assignments da join trips t on t.booking_id = da.booking_id
            where da.vendor_id = ${vendorId} and da.is_active and t.status not in ('completed', 'cancelled'))::int as vehicles_assigned,
          (select count(*) from vehicles where vendor_id = ${vendorId} and in_maintenance)::int as maintenance`),
      this.one(sql`
        select coalesce(sum(payout_paise) filter (where status <> 'on_hold'), 0)::float8 as total,
               coalesce(sum(payout_paise) filter (where status in ('pending', 'in_settlement')), 0)::float8 as pending,
               count(*) filter (where status = 'on_hold')::int as on_hold,
               coalesce(sum(payout_paise) filter (where status = 'settled'), 0)::float8 as settled,
               coalesce(sum(e.payout_paise) filter (where i.issued_at >= ${start} and i.issued_at < ${end}), 0)::float8 as period
          from vendor_earnings e join invoices i on i.id = e.invoice_id where e.vendor_id = ${vendorId}`),
      this.expiringDocuments(vendorId),
    ]);
    const responded = n(b.accepted) + n(b.rejected);
    return {
      period: { from: p.from, to: p.to },
      bookings: {
        newOffers: n(b.new_offers),
        awaitingDriver: n(b.awaiting_driver),
        accepted: n(b.accepted),
        rejected: n(b.rejected),
        upcomingTrips: n(b.upcoming),
        activeTrips: n(b.active),
        completedTrips: n(b.completed),
        cancelled: n(b.cancelled),
      },
      fleet: {
        drivers: n(fleet.drivers),
        availableDrivers: n(fleet.available),
        assignedDrivers: n(fleet.assigned),
        driversOnTrip: n(fleet.on_trip),
        offlineDrivers: n(fleet.offline),
        blockedDrivers: n(fleet.blocked),
        vehicles: n(fleet.vehicles),
        availableVehicles: n(fleet.vehicles_available),
        assignedVehicles: n(fleet.vehicles_assigned),
        maintenanceVehicles: n(fleet.maintenance),
        documents: docs,
      },
      earnings: {
        total: money(money_.total),
        pendingSettlement: money(money_.pending),
        onHoldTrips: n(money_.on_hold),
        settled: money(money_.settled),
        thisPeriod: money(money_.period),
      },
      performance: {
        offers: n(b.offers),
        acceptanceRate: rate(n(b.accepted), n(b.decided)),
        rejectionRate: rate(n(b.rejected), responded),
        assignmentSuccessRate: rate(n(b.assigned), n(b.accepted)),
        cancellationRate: rate(n(b.cancelled), n(b.assigned)),
        completedTrips: n(b.completed),
        rating: b.rating === null ? null : Math.round(n(b.rating) * 10) / 10,
        ratings: n(b.ratings),
      },
    };
  }
}
