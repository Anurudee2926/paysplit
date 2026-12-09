import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';
/** Opt a route out of the global JWT guard (health check, webhooks). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
