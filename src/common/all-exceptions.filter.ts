import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';

const PRISMA_ERRORS: Record<string, { status: number; message: string }> = {
  P2002: { status: HttpStatus.CONFLICT, message: 'A record with these details already exists.' },
  P2025: { status: HttpStatus.NOT_FOUND, message: 'Record not found.' },
  P2003: { status: HttpStatus.BAD_REQUEST, message: 'A referenced record does not exist.' },
};

/** Turns database errors into proper 4xx responses and hides internals on 5xx. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();

    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      return res
        .status(exception.getStatus())
        .json(typeof body === 'string' ? { statusCode: exception.getStatus(), message: body } : body);
    }

    const code = (exception as { code?: string } | null)?.code;
    const mapped = code ? PRISMA_ERRORS[code] : undefined;
    if (mapped) {
      return res
        .status(mapped.status)
        .json({ statusCode: mapped.status, message: mapped.message });
    }

    this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    return res
      .status(HttpStatus.INTERNAL_SERVER_ERROR)
      .json({ statusCode: 500, message: 'Internal server error' });
  }
}
