import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { BookingStatus } from './booking-status.js';
import {
  BOOKING_STATUSES,
  CancelBookingDto,
  ChangeBookingStatusDto,
  CreateBookingDto,
} from './bookings.dto.js';
import {
  BookingsService,
  type BookingFilter,
  type CancellationChargeMode,
} from './bookings.service.js';
import { Limits } from '../security/limits.js';

const FILTERS = ['upcoming', 'completed', 'cancelled'];

/** The signed-in customer's bookings (SRS §8 CUS-WEB-008..011). */
@ApiTags('bookings')
@ApiBearerAuth()
@Can.Anyone() // any signed-in user; every query is limited to their own bookings
@Controller({ path: 'bookings', version: '1' })
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  /** Books a quote option. Status starts at `pending_payment`. */
  @Limits.booking()
  @Post()
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Any unique string; a retry with the same key returns the same booking',
  })
  @ApiCreatedResponse({ description: 'Booked' })
  @ApiOkResponse({ description: 'Already booked with this Idempotency-Key' })
  @ApiConflictResponse({ description: 'This quote has already been booked' })
  async create(
    @CurrentUser() user: AuthUser,
    @Body() body: CreateBookingDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const key = idempotencyKey?.trim();
    if (key && key.length > 100) {
      throw new BadRequestException(
        'Idempotency-Key is at most 100 characters',
      );
    }
    const { booking, created } = await this.bookings.create(
      user,
      body,
      key || undefined,
    );
    res.status(created ? 201 : 200);
    return booking;
  }

  @Get()
  @ApiQuery({ name: 'filter', required: false, enum: FILTERS })
  list(@CurrentUser() user: AuthUser, @Query('filter') filter?: string) {
    if (filter && !FILTERS.includes(filter)) {
      throw new BadRequestException(
        `filter must be one of ${FILTERS.join(', ')}`,
      );
    }
    return this.bookings.listForCustomer(
      user.id,
      filter as BookingFilter | undefined,
    );
  }

  @Get(':reference')
  @ApiNotFoundResponse()
  get(@CurrentUser() user: AuthUser, @Param('reference') reference: string) {
    return this.bookings.getForCustomer(user.id, reference.toUpperCase());
  }

  /** What cancelling now would cost and refund; changes nothing. */
  @Get(':reference/cancellation')
  @ApiNotFoundResponse()
  cancellationQuote(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
  ) {
    return this.bookings.cancellationQuote(user.id, reference.toUpperCase());
  }

  /** Cancels before the trip starts; a paid booking is refunded less the policy charge. */
  @Limits.booking()
  @Post(':reference/cancel')
  @HttpCode(200)
  @ApiNotFoundResponse()
  @ApiConflictResponse({
    description: 'The booking can no longer be cancelled',
  })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: CancelBookingDto,
  ) {
    return this.bookings.cancelForCustomer(
      user,
      reference.toUpperCase(),
      body.reason,
    );
  }
}

/** Booking management for staff (SRS §23 ADM-002, ADM-004; BKG-011). */
@ApiTags('admin: bookings')
@ApiBearerAuth()
@Controller({ path: 'admin/bookings', version: '1' })
export class AdminBookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Get()
  @RequirePermission('bookings.view')
  @ApiQuery({ name: 'reference', required: false })
  @ApiQuery({
    name: 'mobile',
    required: false,
    description: 'Passenger mobile',
  })
  @ApiQuery({ name: 'status', required: false, enum: BOOKING_STATUSES })
  @ApiQuery({
    name: 'from',
    required: false,
    description: 'Pickup on or after (ISO)',
  })
  @ApiQuery({ name: 'to', required: false, description: 'Pickup before (ISO)' })
  search(
    @Query('reference') reference?: string,
    @Query('mobile') mobile?: string,
    @Query('status') status?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    if (status && !BOOKING_STATUSES.includes(status)) {
      throw new BadRequestException('Unknown status');
    }
    for (const [name, value] of [
      ['from', from],
      ['to', to],
    ] as const) {
      if (value && Number.isNaN(Date.parse(value))) {
        throw new BadRequestException(`${name} must be an ISO date`);
      }
    }
    return this.bookings.search({ reference, mobile, status, from, to });
  }

  @Get(':reference')
  @RequirePermission('bookings.view')
  @ApiNotFoundResponse()
  get(@Param('reference') reference: string) {
    return this.bookings.getForStaff(reference.toUpperCase());
  }

  /** Moves a booking along its lifecycle; a reason is required to cancel or go back. */
  @Post(':reference/status')
  @HttpCode(200)
  @RequirePermission('bookings.edit')
  @ApiNotFoundResponse()
  @ApiConflictResponse({
    description: 'Not an allowed change from the current status',
  })
  changeStatus(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: ChangeBookingStatusDto,
  ) {
    return this.bookings.changeStatus(
      user,
      reference.toUpperCase(),
      body.status as BookingStatus,
      body.reason,
      body.cancellationCharge as CancellationChargeMode | undefined,
    );
  }
}
