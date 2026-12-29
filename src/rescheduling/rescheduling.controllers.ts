import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsBoolean,
  IsEmail,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { Limits } from '../security/limits.js';
import { ReschedulingService } from './rescheduling.service.js';

export class RescheduleDto {
  @ApiProperty({ example: '2026-12-31T07:00:00+05:30' })
  @IsISO8601({ strict: true })
  pickupAt!: string;

  @ApiPropertyOptional({
    example: '2027-01-02T20:00:00+05:30',
    description:
      'Round trips only. Default: moved by as much as the pickup moved.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  returnAt?: string;

  @ApiPropertyOptional({ example: 'Flight moved to the morning' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class StaffRescheduleDto extends RescheduleDto {
  @ApiProperty({ example: 'Customer called: flight delayed' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  declare reason: string;

  @ApiPropertyOptional({
    description: 'Keep the booked fare instead of pricing the new time',
  })
  @IsOptional()
  @IsBoolean()
  keepFare?: boolean;
}

export class EditBookingDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  passengerName?: string;

  @ApiPropertyOptional({ example: '+919876543210' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  passengerMobile?: string;

  @ApiPropertyOptional({ description: 'Empty to remove' })
  @IsOptional()
  @ValidateIf((o: EditBookingDto) => o.passengerEmail !== '')
  @IsEmail()
  @MaxLength(255)
  passengerEmail?: string;

  @ApiPropertyOptional({ example: 'Flight AI 540, lands 06:40' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  specialNotes?: string;
}

export class StaffEditBookingDto extends EditBookingDto {
  @ApiPropertyOptional({ description: 'Up to the vehicle’s seats' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  passengers?: number;

  @ApiProperty({ example: 'Customer asked by phone' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

/** The customer reschedules or updates their own booking (SRS CAN-005, CAN-006). */
@ApiTags('bookings')
@ApiBearerAuth()
@Can.Anyone() // limited to the user's own bookings
@Controller({ path: 'bookings', version: '1' })
export class ReschedulingController {
  constructor(private readonly service: ReschedulingService) {}

  /** The new fare, refund or amount due for a new time; changes nothing. */
  @Get(':reference/reschedule')
  @ApiQuery({ name: 'pickupAt', example: '2026-12-31T07:00:00+05:30' })
  @ApiQuery({ name: 'returnAt', required: false })
  @ApiNotFoundResponse()
  preview(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Query('pickupAt') pickupAt: string,
    @Query('returnAt') returnAt?: string,
  ) {
    return this.service.preview(
      { type: 'customer', user },
      reference.toUpperCase(),
      { pickupAt, returnAt },
    );
  }

  /**
   * Moves the pickup time, up to the cut-off before pickup. A lower fare is
   * refunded; a higher one is payable now or with the final fare.
   */
  @Limits.booking()
  @Post(':reference/reschedule')
  @HttpCode(200)
  @ApiNotFoundResponse()
  @ApiConflictResponse({
    description:
      'Past the cut-off, too many reschedules, or the trip is under way',
  })
  reschedule(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: RescheduleDto,
  ) {
    return this.service.reschedule(
      { type: 'customer', user },
      reference.toUpperCase(),
      body,
    );
  }

  /** Passenger name, mobile, email and notes, until the trip starts. */
  @Patch(':reference')
  @ApiNotFoundResponse()
  edit(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: EditBookingDto,
  ) {
    return this.service.editDetails(
      { type: 'customer', user },
      reference.toUpperCase(),
      body,
    );
  }

  /** Times and details changed since booking. */
  @Get(':reference/changes')
  @ApiNotFoundResponse()
  changes(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
  ) {
    return this.service.changes(
      { type: 'customer', user },
      reference.toUpperCase(),
    );
  }
}

/** Operations reschedule and modify bookings, with a reason (SRS ADM-004). */
@ApiTags('admin: bookings')
@ApiBearerAuth()
@Controller({ path: 'admin/bookings', version: '1' })
export class AdminReschedulingController {
  constructor(private readonly service: ReschedulingService) {}

  @Get(':reference/reschedule')
  @RequirePermission('bookings.view')
  @ApiQuery({ name: 'pickupAt', example: '2026-12-31T07:00:00+05:30' })
  @ApiQuery({ name: 'returnAt', required: false })
  preview(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Query('pickupAt') pickupAt: string,
    @Query('returnAt') returnAt?: string,
  ) {
    return this.service.preview(
      { type: 'staff', user },
      reference.toUpperCase(),
      { pickupAt, returnAt },
    );
  }

  /** Any time before the driver sets off; no cut-off or limit. */
  @Post(':reference/reschedule')
  @HttpCode(200)
  @RequirePermission('bookings.edit')
  reschedule(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: StaffRescheduleDto,
  ) {
    return this.service.reschedule(
      { type: 'staff', user },
      reference.toUpperCase(),
      body,
    );
  }

  /** Passenger details, notes and passenger count, until the trip starts. */
  @Patch(':reference')
  @RequirePermission('bookings.edit')
  edit(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Body() body: StaffEditBookingDto,
  ) {
    return this.service.editDetails(
      { type: 'staff', user },
      reference.toUpperCase(),
      body,
    );
  }

  @Get(':reference/changes')
  @RequirePermission('bookings.view')
  changes(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
  ) {
    return this.service.changes(
      { type: 'staff', user },
      reference.toUpperCase(),
    );
  }
}
