import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { HePaidError } from './hepaid.client';

/** Turns a provider error into a clean HTTP error for our API clients (no internals leaked). */
export function toHttpError(err: unknown): HttpException {
  if (err instanceof HttpException) return err;
  if (err instanceof HePaidError) {
    if (err.code === 'not_configured') return new ServiceUnavailableException(err.message);
    if (err.retryable) {
      return new BadGatewayException({
        statusCode: 502,
        message: 'The payment provider is temporarily unavailable. Please try again.',
        providerCode: err.code,
      });
    }
    if (err.code === 'invalid_recipient') {
      return new BadRequestException('No bank account matches that bank code and account number.');
    }
    return new UnprocessableEntityException({
      statusCode: 422,
      message: err.message,
      providerCode: err.code,
    });
  }
  return new BadGatewayException('Unexpected error from the payment provider.');
}
