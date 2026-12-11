import {
  BadRequestException,
  CallHandler,
  ConflictException,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  UnprocessableEntityException,
  applyDecorators,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiHeader } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { from, lastValueFrom, Observable, of } from 'rxjs';
import { serializeBigInt } from '../common/bigint.interceptor';
import { isUniqueViolation } from '../common/db-locks';
import { sha256 } from '../common/pii';
import { IdempotencyStatus, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const IDEMPOTENT_KEY = 'paysplit:idempotent';
const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Marks a POST as requiring an `Idempotency-Key` header. Repeating the same
 * request with the same key returns the first response instead of doing the
 * work again (safe retries after a timeout or a double tap).
 */
export const Idempotent = () =>
  applyDecorators(
    SetMetadata(IDEMPOTENT_KEY, true),
    ApiHeader({
      name: 'Idempotency-Key',
      required: true,
      description:
        'A unique value per action (e.g. a UUID, 8-128 chars). Re-sending the same key returns the stored response with `Idempotent-Replayed: true`.',
    }),
  );

/** Same JSON for the same data regardless of key order. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    if (!this.reflector.get<boolean>(IDEMPOTENT_KEY, context.getHandler())) return next.handle();

    const req = context.switchToHttp().getRequest<Request & { user?: { id: string } }>();
    const res = context.switchToHttp().getResponse<Response>();
    const key = req.header('idempotency-key');
    if (!key || !/^[A-Za-z0-9._:-]{8,128}$/.test(key)) {
      throw new BadRequestException('An Idempotency-Key header (8-128 letters, digits, . _ : -) is required.');
    }
    const userId = req.user!.id;
    const requestHash = sha256(`${req.method} ${req.originalUrl.split('?')[0]} ${stableStringify(req.body ?? {})}`);

    let recordId: string;
    try {
      recordId = (
        await this.prisma.idempotencyRecord.create({
          data: { userId, key, requestHash, expiresAt: new Date(Date.now() + TTL_MS) },
        })
      ).id;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const existing = await this.prisma.idempotencyRecord.findUnique({ where: { userId_key: { userId, key } } });
      if (!existing) throw new ConflictException('Request in progress, please retry.');
      if (existing.expiresAt < new Date()) {
        await this.prisma.idempotencyRecord.delete({ where: { id: existing.id } });
        return this.intercept(context, next);
      }
      if (existing.requestHash !== requestHash) {
        throw new UnprocessableEntityException('This Idempotency-Key was already used for a different request.');
      }
      if (existing.status !== IdempotencyStatus.COMPLETED) {
        throw new ConflictException('A request with this Idempotency-Key is still being processed.');
      }
      res.status(existing.responseStatus ?? 200);
      res.setHeader('Idempotent-Replayed', 'true');
      return of(existing.response);
    }

    // Run the handler, then store its response; on error, free the key so the client can retry.
    return from(
      (async () => {
        try {
          const body = await lastValueFrom(next.handle(), { defaultValue: undefined });
          const serialized = serializeBigInt(body) as Prisma.InputJsonValue;
          await this.prisma.idempotencyRecord.update({
            where: { id: recordId },
            data: {
              status: IdempotencyStatus.COMPLETED,
              response: serialized ?? Prisma.JsonNull,
              responseStatus: res.statusCode,
            },
          });
          return body;
        } catch (err) {
          await this.prisma.idempotencyRecord.delete({ where: { id: recordId } }).catch(() => undefined);
          throw err;
        }
      })(),
    );
  }
}
