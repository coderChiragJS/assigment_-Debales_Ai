import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import * as dotenv from 'dotenv';
import * as express from 'express';
import * as path from 'path';

// Load environment variables
dotenv.config();

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Enforce rawBody capturing for HMAC signature checks
  app.use(
    express.json({
      verify: (req: any, res: any, buf: Buffer) => {
        req.rawBody = buf;
      },
    }),
  );

  // Serve web UI dashboard statically
  app.use(express.static(path.join(__dirname, '..', 'public')));

  const port = process.env.PORT || 3000;
  await app.listen(port);
  console.log(`Debales Webhook Engine running on: http://localhost:${port}`);
}
void bootstrap();
