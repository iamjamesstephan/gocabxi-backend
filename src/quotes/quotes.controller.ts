import { Public } from '@nestjs/authentication';
import {
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Redis } from 'ioredis';
import { clientInfo } from '../auth/client-info.js';
import { REDIS } from '../redis/redis.module.js';
import { CreateQuoteDto } from './quotes.dto.js';
import { QuotesService } from './quotes.service.js';

/** Quotes per IP per minute. */
export const QUOTES_PER_MINUTE = 30;

/**
 * Fare quotes for the booking flow (SRS §8.1: guests may get a quote; sign-in
 * is needed to book). Public, rate-limited per IP.
 */
@Public()
@ApiTags('quotes')
@Controller({ path: 'quotes', version: '1' })
export class QuotesController {
  private readonly logger = new Logger('Quotes');

  constructor(
    private readonly quotes: QuotesService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Every available vehicle with its fare for a trip, cheapest first. */
  @Post()
  @ApiCreatedResponse({ description: 'The quote with one option per vehicle' })
  @ApiBadRequestResponse({ description: 'Trip details invalid or not served' })
  @ApiTooManyRequestsResponse({
    description: 'Too many quotes; see Retry-After',
  })
  async create(
    @Body() body: CreateQuoteDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { ip } = clientInfo(req);
    if (ip) await this.throttle(ip, res);
    return this.quotes.create(body, ip);
  }

  @Get(':id')
  @ApiNotFoundResponse()
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.quotes.get(id);
  }

  /** Fails open if Redis is down: quoting matters more than the limit. */
  private async throttle(ip: string, res: Response) {
    const key = `quotes:rate:${ip}`;
    let count: number;
    try {
      count = await this.redis.incr(key);
      if (count === 1) await this.redis.expire(key, 60);
    } catch (error) {
      this.logger.warn(
        `Quote rate limit unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    if (count > QUOTES_PER_MINUTE) {
      const ttl = await this.redis.ttl(key).catch(() => 60);
      res.setHeader('Retry-After', String(Math.max(ttl, 1)));
      throw new HttpException(
        'Too many quote requests. Try again shortly.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}
