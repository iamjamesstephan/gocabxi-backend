import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import {
  CompleteTripDto,
  LocationDto,
  OpsCompleteTripDto,
  StartTripDto,
  TripExceptionDto,
  TripReasonDto,
} from './trips.dto.js';
import { TripsService } from './trips.service.js';

const TRIP_STATUSES = [
  'assigned',
  'confirmed',
  'en_route',
  'arrived',
  'started',
  'completed',
  'cancelled',
];

/** Trip steps in the driver app (DRV-APP-003..011). Only the assigned driver. */
@ApiTags('driver app')
@ApiBearerAuth()
@Can.Anyone()
@Controller({ path: 'driver/trips/:reference', version: '1' })
export class DriverTripStepsController {
  constructor(private readonly trips: TripsService) {}

  @Get()
  get(@CurrentUser() user: AuthUser, @Param('reference') reference: string) {
    return this.trips.driverView(user, reference.toUpperCase());
  }

  /** Acknowledges the assignment (DRV-APP-003). */
  @Post('confirm')
  @HttpCode(200)
  confirm(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
  ) {
    return this.trips.confirm(user, reference.toUpperCase());
  }

  @Post('en-route')
  @HttpCode(200)
  enRoute(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: LocationDto,
  ) {
    return this.trips.enRoute(user, reference.toUpperCase(), body);
  }

  /** Reached the pickup: the customer is told the driver has arrived. */
  @Post('arrived')
  @HttpCode(200)
  arrived(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: LocationDto,
  ) {
    return this.trips.arrived(user, reference.toUpperCase(), body);
  }

  /** Starts with the customer's 4-digit code; 5 wrong codes lock it for Operations. */
  @Post('start')
  @HttpCode(200)
  start(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: StartTripDto,
  ) {
    return this.trips.start(user, reference.toUpperCase(), body);
  }

  /** Ends the trip with odometer or km, waiting and expenses. */
  @Post('complete')
  @HttpCode(200)
  complete(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: CompleteTripDto,
  ) {
    return this.trips.complete(user, reference.toUpperCase(), body);
  }

  /** Breakdown, delay, customer issue, accident: flagged for Operations. */
  @Post('exception')
  @HttpCode(200)
  exception(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: TripExceptionDto,
  ) {
    return this.trips.reportException(user, reference.toUpperCase(), body);
  }
}

/** Trip monitoring and intervention by Operations (ADM-001, SRS §18 Exception). */
@ApiTags('admin: trips')
@ApiBearerAuth()
@Controller({ version: '1' })
export class AdminTripsController {
  constructor(private readonly trips: TripsService) {}

  @Get('admin/trips')
  @RequirePermission('dispatch.view')
  @ApiQuery({ name: 'status', required: false, enum: TRIP_STATUSES })
  @ApiQuery({ name: 'openException', required: false, type: Boolean })
  list(
    @Query('status') status?: string,
    @Query('openException') openException?: string,
  ) {
    if (status && !TRIP_STATUSES.includes(status))
      throw new BadRequestException('Unknown status');
    return this.trips.list({ status, openException: openException === 'true' });
  }

  @Get('admin/bookings/:reference/trip')
  @RequirePermission('dispatch.view')
  get(@Param('reference') reference: string) {
    return this.trips.getForStaff(reference.toUpperCase());
  }

  @Post('admin/bookings/:reference/trip/resolve-exception')
  @HttpCode(200)
  @RequirePermission('bookings.edit')
  resolve(
    @Param('reference') reference: string,
    @Body() body: TripReasonDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.trips.resolveException(
      reference.toUpperCase(),
      user,
      body.reason,
    );
  }

  /** Starts without the customer's code (e.g. after confirming by phone). */
  @Post('admin/bookings/:reference/trip/start')
  @HttpCode(200)
  @RequirePermission('bookings.edit')
  start(
    @Param('reference') reference: string,
    @Body() body: TripReasonDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.trips.opsStart(reference.toUpperCase(), user, body.reason);
  }

  @Post('admin/bookings/:reference/trip/complete')
  @HttpCode(200)
  @RequirePermission('bookings.edit')
  complete(
    @Param('reference') reference: string,
    @Body() body: OpsCompleteTripDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.trips.opsComplete(reference.toUpperCase(), user, body);
  }
}
