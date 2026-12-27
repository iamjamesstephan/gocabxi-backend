import { CurrentUser, Public } from '@nestjs/authentication';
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
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExcludeEndpoint,
  ApiProperty,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import type { Request } from 'express';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { PaymentsService } from './payments.service.js';
import { Limits } from '../security/limits.js';

const STATUSES = [
  'initiated',
  'paid',
  'failed',
  'refunded',
  'partially_refunded',
];

/** What Razorpay Checkout's success handler returns. */
export class VerifyPaymentDto {
  @ApiProperty({ example: 'order_N3xyz' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  razorpayOrderId!: string;

  @ApiProperty({ example: 'pay_N3abc' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  razorpayPaymentId!: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  razorpaySignature!: string;
}

/** Customer payment routes (SRS §19 PAY-*). Limited to the user's own bookings. */
@ApiTags('payments')
@ApiBearerAuth()
@Can.Anyone()
@Controller({ version: '1' })
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /** Creates (or reuses) a Razorpay order for the booking; returns Checkout options. */
  @Limits.payment()
  @Post('bookings/:reference/payments')
  start(@CurrentUser() user: AuthUser, @Param('reference') reference: string) {
    return this.payments.start(user, reference.toUpperCase());
  }

  @Get('bookings/:reference/payments')
  list(@CurrentUser() user: AuthUser, @Param('reference') reference: string) {
    return this.payments.listForBooking(user, reference.toUpperCase());
  }

  /** Send Checkout's success response here; the booking is confirmed if it verifies. */
  @Limits.payment()
  @Post('payments/verify')
  @HttpCode(200)
  verify(@CurrentUser() user: AuthUser, @Body() body: VerifyPaymentDto) {
    return this.payments.verifyCheckout(user, {
      orderId: body.razorpayOrderId,
      paymentId: body.razorpayPaymentId,
      signature: body.razorpaySignature,
    });
  }
}

/** Razorpay → server. Public; trusted only with a valid X-Razorpay-Signature. */
@Public()
@Limits.none()
@Controller({ path: 'payments/razorpay', version: '1' })
export class RazorpayWebhookController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('webhook')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  webhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-razorpay-signature') signature?: string,
    @Headers('x-razorpay-event-id') eventId?: string,
  ) {
    return this.payments.handleWebhook(req.rawBody, signature, eventId);
  }
}

@ApiTags('admin: payments')
@ApiBearerAuth()
@Controller({ path: 'admin/payments', version: '1' })
export class AdminPaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @RequirePermission('payments.view')
  @ApiQuery({ name: 'status', required: false, enum: STATUSES })
  @ApiQuery({
    name: 'reference',
    required: false,
    description: 'Booking reference',
  })
  search(
    @Query('status') status?: string,
    @Query('reference') reference?: string,
  ) {
    if (status && !STATUSES.includes(status)) {
      throw new BadRequestException('Unknown status');
    }
    return this.payments.search({ status, reference });
  }
}
