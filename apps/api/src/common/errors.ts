import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { ApiError, ErrorCode } from '@jumlisha/shared';
import type { Response } from 'express';

const STATUS: Record<ErrorCode, number> = {
  wrong_sign_in: HttpStatus.UNAUTHORIZED,
  paused: HttpStatus.TOO_MANY_REQUESTS,
  wrong_code: HttpStatus.BAD_REQUEST,
  code_expired: HttpStatus.GONE,
  too_many_codes: HttpStatus.TOO_MANY_REQUESTS,
  weak_password: HttpStatus.BAD_REQUEST,
  phone_in_use: HttpStatus.CONFLICT,
  email_in_use: HttpStatus.CONFLICT,
  invitation_used: HttpStatus.GONE,
  invitation_expired: HttpStatus.GONE,
  not_allowed: HttpStatus.FORBIDDEN,
  not_signed_in: HttpStatus.UNAUTHORIZED,
  invalid: HttpStatus.BAD_REQUEST,
  barcode_invalid: HttpStatus.BAD_REQUEST,
  barcode_in_use: HttpStatus.CONFLICT,
  category_name_in_use: HttpStatus.CONFLICT,
  default_category: HttpStatus.CONFLICT,
  not_found: HttpStatus.NOT_FOUND,
  server_fault: HttpStatus.INTERNAL_SERVER_ERROR,
};

/** An answer the app understands. The body is always an ApiError. */
export class ApiException extends HttpException {
  constructor(
    readonly body: ApiError,
    status: number = STATUS[body.code],
  ) {
    super(body, status);
  }
}

/** A person row broke a unique rule: the email or the phone is already someone's. */
export function takenRefusal(error: unknown): never {
  const failure = error as { code?: string; constraint?: string };
  if (failure.code === '23505' && failure.constraint === 'person_email_key') throw fail('email_in_use');
  if (failure.code === '23505' && failure.constraint === 'person_phone_key') throw fail('phone_in_use');
  throw error;
}

export const fail = (code: ErrorCode, status?: number): ApiException => new ApiException({ code }, status);

/** Every error leaves the server as an ApiError, and never with details of the inside. */
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (error instanceof ApiException) {
      response.status(error.getStatus()).json(error.body);
      return;
    }
    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    if (error instanceof HttpException) status = error.getStatus();
    else console.error('Request failed:', error);
    const code: ErrorCode =
      status >= 500 ? 'server_fault'
      : status === HttpStatus.UNAUTHORIZED ? 'not_signed_in'
      : status === HttpStatus.FORBIDDEN ? 'not_allowed'
      : 'invalid';
    response.status(status).json({ code } satisfies ApiError);
  }
}
