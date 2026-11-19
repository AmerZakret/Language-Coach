import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response, NextFunction } from 'express';
import type { ServerResponse } from 'node:http';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import {
  COMMUNITY_IMAGE_NAME,
  CommunityImageStorage,
} from './community-image.storage';

export function configureCommunityUploadServing(
  app: NestExpressApplication,
): void {
  const images = app.get(CommunityImageStorage);
  if (images.shared()) return; // JWT-protected exact-reference Nest route; never static/S3 fallback.
  let references: Connection | undefined;
  try {
    references = app.get<Connection>(getConnectionToken());
  } catch {
    references = undefined; // No authoritative reference source means no bytes.
  }
  app.use(
    '/uploads',
    async (req: Request, res: Response, next: NextFunction) => {
      res.setHeader('Cache-Control', 'private, no-store');
      const match = /^\/community\/([^/]+)$/.exec(req.path);
      if (
        !['GET', 'HEAD'].includes(req.method) ||
        !match ||
        !COMMUNITY_IMAGE_NAME.test(match[1])
      )
        return res.sendStatus(404);
      try {
        const url = `/uploads${req.path}`;
        // Retention is not serving permission. Frozen receipts protect bytes,
        // while only a current feed reference grants the existing public read.
        if (
          !references?.db ||
          !(await references.db.collection('communityposts').findOne(
            { imageUrl: url },
            {
              projection: { _id: 1 },
              timeoutMS: 5000,
              readPreference: 'primary',
              readConcern: { level: 'majority' },
            },
          ))
        )
          return res.sendStatus(404);
        await images.assertServeable(url);
      } catch {
        return res.sendStatus(404);
      }
      next();
    },
  );
  app.useStaticAssets(images.root, {
    prefix: '/uploads',
    index: false,
    dotfiles: 'deny',
    setHeaders: (res: ServerResponse) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
    },
  });
}
