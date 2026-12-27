import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { ERROR_CODE_PATTERNS, ERROR_CODES } from './error-codes.js';

/** Used when a message has no code of its own. */
const BY_STATUS: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  422: 'UNPROCESSABLE',
  429: 'TOO_MANY_REQUESTS',
  500: 'INTERNAL_ERROR',
  503: 'SERVICE_UNAVAILABLE',
};

/** The stable code for an error message (see error-codes.ts). */
export function errorCode(status: number, message: unknown): string {
  if (Array.isArray(message)) return 'VALIDATION_FAILED';
  if (typeof message === 'string') {
    const exact = ERROR_CODES[message];
    if (exact) return exact;
    for (const [, pattern, code] of ERROR_CODE_PATTERNS) {
      if (pattern.test(message)) return code;
    }
  }
  return (
    BY_STATUS[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST')
  );
}

/**
 * Every error response has a machine-readable `code` next to Nest's usual
 * `statusCode`, `message` and `error`, so apps can react to it without
 * matching on the wording. Unexpected errors are logged and answered with a
 * generic 500 that reveals nothing about the server.
 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return;

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const raw = exception.getResponse();
      const body: Record<string, unknown> =
        typeof raw === 'string'
          ? { statusCode: status, message: raw }
          : { statusCode: status, ...(raw as Record<string, unknown>) };
      if (typeof body.code !== 'string') {
        body.code = errorCode(status, body.message);
      }
      res.status(status).json(body);
      return;
    }

    this.logger.error(
      exception instanceof Error
        ? (exception.stack ?? exception.message)
        : String(exception),
    );
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: 500,
      message: 'Internal server error',
      code: 'INTERNAL_ERROR',
    });
  }
}
