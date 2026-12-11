import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/**
 * Per-request information (request id, IP, user agent) that any service can
 * read without passing `req` around — used by the audit log.
 * AsyncLocalStorage keeps one "box" of data per incoming request.
 */
export interface RequestContextData {
  requestId: string;
  ip?: string;
  userAgent?: string;
}

const storage = new AsyncLocalStorage<RequestContextData>();

export const RequestContext = {
  get(): RequestContextData | undefined {
    return storage.getStore();
  },
};

/** Express middleware: opens the box for each request and sets X-Request-Id. */
export function requestContextMiddleware(req: Request, res: Response, next: NextFunction) {
  const incoming = req.header('x-request-id');
  const requestId = incoming && /^[\w-]{1,64}$/.test(incoming) ? incoming : randomUUID();
  res.setHeader('X-Request-Id', requestId);
  storage.run({ requestId, ip: req.ip, userAgent: req.header('user-agent')?.slice(0, 300) }, () => next());
}
