import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response, NextFunction } from 'express';

export function configureCommunityUploadServing(
  app: NestExpressApplication,
): void {
  // Apply to guard failures and unmatched paths too. Only the authenticated
  // controller serves bytes from this namespace.
  app.use('/uploads', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
}
