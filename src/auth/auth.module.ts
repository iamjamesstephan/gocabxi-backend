import { AuthenticationModule } from '@nestjs/authentication';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { accessTokenKey } from './access-token-key.js';
import { AuthUsersService } from './auth-users.service.js';
import { AuthController } from './auth.controller.js';
import { CredentialsService } from './credentials.service.js';
import { JwtAuth } from './jwt-auth.provider.js';
import { LoginThrottleService } from './login-throttle.service.js';
import { OtpController } from './otp.controller.js';
import { OtpService } from './otp.service.js';
import { RefreshTokenStoreProvider } from './refresh-token.store.js';
import { RefreshTokenAuditor } from './refresh-token.auditor.js';

/**
 * Sign-in with bearer tokens. Importing AuthenticationModule installs a global
 * guard: every route needs a valid access token unless marked `@Public()`.
 */
@Module({
  imports: [
    AuthenticationModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        accessToken: {
          key: accessTokenKey(config.get<string>('JWT_SECRET')),
          ttl: '15m',
          issuer: 'gocabxi-api',
        },
        refreshToken: { ttl: '30d', absoluteTtl: '90d' },
      }),
    }),
  ],
  controllers: [AuthController, OtpController],
  providers: [
    AuthUsersService,
    CredentialsService,
    JwtAuth,
    LoginThrottleService,
    OtpService,
    RefreshTokenStoreProvider,
    RefreshTokenAuditor,
  ],
  exports: [AuthUsersService],
})
export class AuthModule {}
