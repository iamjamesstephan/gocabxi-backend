import { CurrentUser } from '@nestjs/authentication';
import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { vendorScope } from '../access/data-scope.js';
import { UserPermissionsService } from '../access/user-permissions.service.js';
import { RequirePermission } from '../access/permission.policy.js';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import { InjectDrizzle } from '@nestjs/drizzle';
import type { Database } from '../database/database.module.js';
import { VendorsService } from '../vendors/vendors.service.js';
import { parsePeriod, toCsv } from './report-period.js';
import {
  BOOKING_GROUP_KEYS,
  REVENUE_GROUP_KEYS,
  ReportsService,
} from './reports.service.js';

export const REPORTS = [
  'bookings',
  'revenue',
  'vendors',
  'drivers',
  'customers',
  'routes',
  'payments',
  'settlements',
  'operations',
] as const;

/** Platform-wide figures: vendor users hold reports.view for their own reports only. */
function platformOnly(user: AuthUser) {
  if (vendorScope(user) !== 'all') {
    throw new ForbiddenException('Platform reports are for GoCabxi staff');
  }
}

const PeriodQueries =
  () => (target: object, key: string, descriptor: PropertyDescriptor) => {
    ApiQuery({
      name: 'from',
      required: false,
      description: 'Indian date, included (default: 29 days before to)',
      example: '2026-12-01',
    })(target, key, descriptor);
    ApiQuery({
      name: 'to',
      required: false,
      description: 'Indian date, included (default: today)',
      example: '2026-12-31',
    })(target, key, descriptor);
  };

/** Super Admin dashboard (Super Admin UI §1, ADM-001). */
@ApiTags('admin: reports')
@ApiBearerAuth()
@Controller({ version: '1' })
export class AdminReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly userPermissions: UserPermissionsService,
    @InjectDrizzle() private readonly db: Database,
  ) {}

  /** Period figures (bookings, trips, money) and current counts (vendors, fleet, tickets, refunds). */
  @Get('admin/dashboard')
  @RequirePermission('dashboard.view')
  @PeriodQueries()
  dashboard(
    @CurrentUser() user: AuthUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    platformOnly(user);
    return this.reports.dashboard(parsePeriod(from, to));
  }

  /**
   * One of: bookings, revenue, vendors, drivers, customers, routes, payments,
   * settlements, operations. `format=csv` downloads the rows (needs
   * reports.export; audited).
   */
  @Get('admin/reports/:report')
  @RequirePermission('reports.view')
  @PeriodQueries()
  @ApiQuery({
    name: 'groupBy',
    required: false,
    description: `bookings: ${BOOKING_GROUP_KEYS.join(', ')}; revenue: ${REVENUE_GROUP_KEYS.join(', ')}`,
  })
  @ApiQuery({ name: 'format', required: false, enum: ['json', 'csv'] })
  async report(
    @CurrentUser() user: AuthUser,
    @Param('report') report: string,
    @Res({ passthrough: true }) res: Response,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('groupBy') groupBy?: string,
    @Query('format') format?: string,
  ) {
    platformOnly(user);
    if (!(REPORTS as readonly string[]).includes(report)) {
      throw new BadRequestException(
        `report must be one of ${REPORTS.join(', ')}`,
      );
    }
    if (format && format !== 'json' && format !== 'csv')
      throw new BadRequestException('format must be json or csv');
    if (
      format === 'csv' &&
      !(await this.userPermissions.has(user.id, 'reports.export'))
    ) {
      throw new ForbiddenException(
        'Exporting reports needs the reports.export permission',
      );
    }
    const period = parsePeriod(from, to);
    const result = await this.run(report, period, groupBy);
    if (format !== 'csv') return result;

    await recordAudit(this.db, {
      action: 'reports.export',
      module: 'reports',
      actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
      entityType: 'report',
      entityId: report,
      metadata: {
        from: period.from,
        to: period.to,
        groupBy: groupBy ?? null,
        rows: result.rows.length,
      },
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="gocabxi-${report}-${period.from}-to-${period.to}.csv"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    // BOM so Excel reads ₹ and Tamil names correctly.
    return '\uFEFF' + toCsv(result.rows as Record<string, unknown>[]);
  }

  private run(
    report: string,
    p: ReturnType<typeof parsePeriod>,
    groupBy?: string,
  ) {
    switch (report) {
      case 'bookings':
        return this.reports.bookings(p, groupBy);
      case 'revenue':
        return this.reports.revenue(p, groupBy);
      case 'vendors':
        return this.reports.vendors(p);
      case 'drivers':
        return this.reports.drivers(p);
      case 'customers':
        return this.reports.customers(p);
      case 'routes':
        return this.reports.routes(p);
      case 'payments':
        return this.reports.payments(p);
      case 'settlements':
        return this.reports.settlements(p);
      default:
        return this.reports.operations(p);
    }
  }
}

/** The vendor's own dashboard and reports (Vendor UI §6). */
@ApiTags('vendor portal: dashboard')
@ApiBearerAuth()
@Controller({ path: 'vendor', version: '1' })
export class VendorReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly vendors: VendorsService,
  ) {}

  /** Bookings, fleet, earnings and performance. */
  @Get('dashboard')
  @RequirePermission('dashboard.view')
  @PeriodQueries()
  dashboard(
    @CurrentUser() user: AuthUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.reports.vendorDashboard(
      this.vendors.vendorIdOf(user),
      parsePeriod(from, to),
    );
  }

  /** Per-driver trips, completion and incidents for the vendor's own drivers. */
  @Get('reports/drivers')
  @RequirePermission('reports.view')
  @PeriodQueries()
  drivers(
    @CurrentUser() user: AuthUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.reports.drivers(
      parsePeriod(from, to),
      this.vendors.vendorIdOf(user),
    );
  }

  /** The vendor's own offers, acceptance, completion and payout. */
  @Get('reports/performance')
  @RequirePermission('reports.view')
  @PeriodQueries()
  performance(
    @CurrentUser() user: AuthUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.reports.vendors(
      parsePeriod(from, to),
      this.vendors.vendorIdOf(user),
    );
  }
}
