import { Public, TokenService } from '@nestjs/authentication';
import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AuditService } from '../audit/audit.service.js';
import { maskMobile, normalizeMobile } from '../users/contact.js';
import { AuthUsersService } from './auth-users.service.js';
import { clientInfo } from './client-info.js';
import { OtpRequestDto, OtpVerifyDto } from './otp.dto.js';
import {
  OTP_RESEND_SECONDS,
  OTP_TTL_SECONDS,
  OtpRateLimitError,
  OtpService,
} from './otp.service.js';
import { Limits } from '../security/limits.js';

/**
 * Mobile OTP sign-in for customers, drivers and vendor users. Platform staff
 * sign in with a password: for their numbers no code is sent, and the answer
 * is the same as for anyone else, so it doesn't reveal staff numbers.
 */
@Public()
@ApiTags('auth')
@Controller({ path: 'auth/otp', version: '1' })
export class OtpController {
  private readonly logger = new Logger('Otp');

  constructor(
    private readonly otp: OtpService,
    private readonly authUsers: AuthUsersService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
  ) {}

  /** Sends a 6-digit code by SMS. */
  @Post('request')
  @HttpCode(200)
  @ApiOkResponse({
    description: 'Code sent (if this number may sign in by OTP)',
  })
  @ApiBadRequestResponse({
    description: 'Not a mobile number with country code',
  })
  @ApiTooManyRequestsResponse({
    description: 'Asked too often; see Retry-After',
  })
  @ApiServiceUnavailableResponse({ description: 'The SMS could not be sent' })
  async request(
    @Body() body: OtpRequestDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const mobile = this.mobileOrThrow(body.mobile);
    const { ip } = clientInfo(req);
    const account = await this.authUsers.findByMobile(mobile);
    const send = !account || this.mayUseOtp(account);

    try {
      await this.otp.request(mobile, ip, { send });
    } catch (error) {
      if (error instanceof OtpRateLimitError) {
        res.setHeader('Retry-After', String(error.retryAfter));
        throw new HttpException(
          'Too many OTP requests. Try again later.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      this.logger.error(
        `OTP request for ${maskMobile(mobile)} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException(
        'Could not send the OTP. Try again shortly.',
      );
    }
    return {
      message: 'If this number can sign in with OTP, a code has been sent.',
      expiresIn: OTP_TTL_SECONDS,
      resendAfter: OTP_RESEND_SECONDS,
    };
  }

  /**
   * Checks the code and signs in. A number with no account becomes a new
   * customer (`isNewUser: true`); `fullName` is used for that account.
   */
  @Limits.signIn()
  @Post('verify')
  @HttpCode(200)
  @ApiOkResponse({ description: 'Access token, refresh token and the user' })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired code' })
  async verify(@Body() body: OtpVerifyDto, @Req() req: Request) {
    const mobile = this.mobileOrThrow(body.mobile);
    const { ip, userAgent } = clientInfo(req);
    const fail = async (reason: string, userId?: string) => {
      await this.audit.record({
        action: 'auth.login',
        module: 'auth',
        result: 'failure',
        entityType: userId ? 'user' : undefined,
        entityId: userId,
        ipAddress: ip,
        userAgent,
        metadata: { method: 'otp', mobile: maskMobile(mobile), reason },
      });
      return new UnauthorizedException('Invalid or expired code');
    };

    let check;
    try {
      check = await this.otp.verify(mobile, body.code);
    } catch (error) {
      this.logger.error(
        `OTP check failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException('Try again shortly.');
    }
    if (!check.ok) throw await fail(check.reason);

    const account = await this.authUsers.findByMobile(mobile);
    if (account && !this.mayUseOtp(account)) {
      throw await fail('not_allowed', account.userId);
    }
    const userId =
      account?.userId ??
      (await this.authUsers.createCustomer(
        mobile,
        body.fullName?.trim() ?? '',
      ));

    await this.authUsers.recordOtpSignIn(userId);
    const user = (await this.authUsers.findActiveById(userId))!;
    const issued = await this.tokens.issue(user.id, { method: 'otp' });
    await this.audit.record({
      action: 'auth.login',
      module: 'auth',
      actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
      entityType: 'user',
      entityId: user.id,
      ipAddress: ip,
      userAgent,
      metadata: { method: 'otp', newUser: !account },
    });
    return { tokenType: 'Bearer', ...issued, user, isNewUser: !account };
  }

  private mayUseOtp(account: { status: string; scopes: string[] }): boolean {
    return account.status === 'active' && !account.scopes.includes('platform');
  }

  private mobileOrThrow(input: string): string {
    const mobile = normalizeMobile(input);
    if (!mobile) {
      throw new BadRequestException(
        'mobile must include the country code, e.g. +919876543210',
      );
    }
    return mobile;
  }
}
