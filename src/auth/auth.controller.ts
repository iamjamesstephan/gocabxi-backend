import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { CurrentUser, Public, TokenService } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AuditService } from '../audit/audit.service.js';
import { maskMobile } from '../users/contact.js';
import type { AuthUser } from './auth-user.js';
import { AuthUsersService } from './auth-users.service.js';
import { LoginDto, RefreshTokenDto } from './auth.dto.js';
import { clientInfo } from './client-info.js';
import { CredentialsService } from './credentials.service.js';
import { LoginThrottleService } from './login-throttle.service.js';
import { Limits } from '../security/limits.js';

/** For logs: mobile numbers and the local part of emails are masked. */
function maskIdentifier(identifier: string): string {
  const value = identifier.trim();
  if (value.includes('@')) {
    const [local, domain] = value.split('@');
    return `${local.slice(0, 1)}***@${domain}`;
  }
  return maskMobile(value.replace(/[\s\-().]/g, ''));
}

@ApiTags('auth')
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(
    private readonly credentials: CredentialsService,
    private readonly tokens: TokenService,
    private readonly authUsers: AuthUsersService,
    private readonly throttle: LoginThrottleService,
    private readonly audit: AuditService,
  ) {}

  /** Staff sign-in with email or mobile number and password. */
  @Public()
  @Limits.signIn()
  @Post('login')
  @HttpCode(200)
  @ApiOkResponse({ description: 'Access token, refresh token and the user' })
  @ApiUnauthorizedResponse({ description: 'Invalid credentials' })
  @ApiTooManyRequestsResponse({ description: 'Too many failed attempts' })
  async login(
    @Body() body: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { ip, userAgent } = clientInfo(req);
    const wait = await this.throttle.retryAfter(body.identifier, ip);
    if (wait > 0) {
      res.setHeader('Retry-After', String(wait));
      throw new HttpException(
        'Too many failed sign-in attempts. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const check = await this.credentials.verify(body.identifier, body.password);
    if (!check.ok) {
      await this.throttle.recordFailure(body.identifier, ip);
      await this.audit.record({
        action: 'auth.login',
        module: 'auth',
        result: 'failure',
        entityType: check.userId ? 'user' : undefined,
        entityId: check.userId,
        ipAddress: ip,
        userAgent,
        metadata: {
          identifier: maskIdentifier(body.identifier),
          reason: check.reason,
        },
      });
      // Same answer whatever went wrong: no hint about which accounts exist.
      throw new UnauthorizedException('Invalid credentials');
    }

    await this.throttle.reset(body.identifier);
    const user = (await this.authUsers.findActiveById(check.userId))!;
    const issued = await this.tokens.issue(user.id, { method: 'password' });
    await this.audit.record({
      action: 'auth.login',
      module: 'auth',
      actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
      entityType: 'user',
      entityId: user.id,
      ipAddress: ip,
      userAgent,
      metadata: { method: 'password' },
    });
    return { tokenType: 'Bearer', ...issued, user };
  }

  /** Exchanges a refresh token for a new pair. Each refresh token works once. */
  @Public()
  @Limits.refresh()
  @Post('refresh')
  @HttpCode(200)
  @ApiOkResponse({ description: 'A new access token and refresh token' })
  @ApiUnauthorizedResponse({
    description: 'Unknown, expired or already used refresh token',
  })
  async refresh(@Body() body: RefreshTokenDto) {
    return {
      tokenType: 'Bearer',
      ...(await this.tokens.refresh(body.refreshToken)),
    };
  }

  /** Signs out this device: its refresh token stops working. */
  @Public()
  @Post('logout')
  @HttpCode(204)
  @ApiNoContentResponse()
  async logout(@Body() body: RefreshTokenDto): Promise<void> {
    await this.tokens.revoke(body.refreshToken);
  }

  /** Signs out every device of the current user. */
  @Post('logout-all')
  @Can.Anyone()
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiNoContentResponse()
  async logoutAll(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<void> {
    await this.tokens.revokeAll(user.id);
    const { ip, userAgent } = clientInfo(req);
    await this.audit.record({
      action: 'auth.logout_all',
      module: 'auth',
      actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
      entityType: 'user',
      entityId: user.id,
      ipAddress: ip,
      userAgent,
    });
  }

  /** The signed-in user, their roles and their permissions. */
  @Get('me')
  @Can.Anyone()
  @ApiBearerAuth()
  @ApiOkResponse({ description: 'The current user' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token' })
  async me(@CurrentUser() user: AuthUser) {
    return {
      ...user,
      permissions: await this.authUsers.permissionKeys(user.id),
    };
  }
}
