import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from './../src/app.module';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Tenant } from './../src/database/schemas/tenant.schema';
import { WebhookEvent } from './../src/database/schemas/webhook-event.schema';
import { RedisService } from './../src/database/redis.service';
import * as crypto from 'crypto';
import * as express from 'express';

describe('Webhook Engine (e2e)', () => {
  let app: INestApplication;
  let tenantModel: Model<Tenant>;
  let eventModel: Model<WebhookEvent>;
  let redisService: RedisService;
  let httpServer: express.Application;

  const testTenantId = 'tenant_test_e2e';
  const testSecret = 'secret_e2e_test';

  beforeAll(async () => {
    jest.setTimeout(20000);
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();

    // Enforce rawBody capturing for HMAC signature checks in test environment
    app.use(
      express.json({
        verify: (req: any, _res: any, buf: Buffer) => {
          req.rawBody = buf;
        },
      }),
    );

    await app.init();

    tenantModel = app.get<Model<Tenant>>(getModelToken(Tenant.name));
    eventModel = app.get<Model<WebhookEvent>>(getModelToken(WebhookEvent.name));
    redisService = app.get<RedisService>(RedisService);
    httpServer = app.getHttpServer() as express.Application;

    await tenantModel.create({
      tenantId: testTenantId,
      name: 'E2E Testing Corp',
      webhookSecret: testSecret,
    });
  }, 45000);

  afterAll(async () => {
    // Cleanup
    await tenantModel.deleteMany({ tenantId: testTenantId });
    await eventModel.deleteMany({ tenantId: testTenantId });

    // Clear deduplication keys from redis
    const redis = redisService.getClient();
    const keys = await redis.keys(`webhook:dedup:${testTenantId}:*`);
    if (keys.length > 0) {
      await redis.del(...keys);
    }

    await app.close();
  }, 45000);

  it('/ (GET) - Hello World', () => {
    return request(httpServer).get('/').expect(200).expect('Hello World!');
  });

  describe('POST /api/webhooks/ingest', () => {
    const validPayload = { order_id: 'ord_123', total_price: 150 };
    const eventId = 'event_e2e_001';

    const getSignature = (payload: any, secret: string) => {
      return crypto
        .createHmac('sha256', secret)
        .update(JSON.stringify(payload))
        .digest('hex');
    };

    it('should reject requests with missing headers', async () => {
      const signature = getSignature(validPayload, testSecret);

      const response = await request(httpServer)
        .post('/api/webhooks/ingest')
        .set('x-tenant-id', testTenantId)
        .set('x-signature', signature)
        // missing event-id, source, event-type
        .send(validPayload);

      expect(response.status).toBe(400);
      expect(response.body.message).toContain('Missing required headers');
    });

    it('should reject requests with invalid signature', async () => {
      const badSignature = 'invalid_signature_hex';

      const response = await request(httpServer)
        .post('/api/webhooks/ingest')
        .set('x-tenant-id', testTenantId)
        .set('x-webhook-event-id', eventId)
        .set('x-webhook-source', 'shopify')
        .set('x-webhook-event-type', 'order.created')
        .set('x-signature', badSignature)
        .send(validPayload);

      expect(response.status).toBe(401);
      expect(response.body.message).toBe('Invalid HMAC signature');
    });

    it('should accept valid webhook and return 202 Accepted', async () => {
      const signature = getSignature(validPayload, testSecret);

      const response = await request(httpServer)
        .post('/api/webhooks/ingest')
        .set('x-tenant-id', testTenantId)
        .set('x-webhook-event-id', eventId)
        .set('x-webhook-source', 'shopify')
        .set('x-webhook-event-type', 'order.created')
        .set('x-signature', signature)
        .send(validPayload);

      expect(response.status).toBe(202);
      expect(response.body.status).toBe('enqueued');
      expect(response.body.message).toBe(
        'Webhook received and enqueued for processing',
      );

      // Verify db document exists
      const savedEvent = await eventModel.findOne({
        tenantId: testTenantId,
        eventId,
      });
      expect(savedEvent).toBeDefined();
      expect(savedEvent?.payload.order_id).toBe('ord_123');
    });

    it('should identify duplicate webhooks and ignore them', async () => {
      const signature = getSignature(validPayload, testSecret);

      // Resending same eventId
      const response = await request(httpServer)
        .post('/api/webhooks/ingest')
        .set('x-tenant-id', testTenantId)
        .set('x-webhook-event-id', eventId)
        .set('x-webhook-source', 'shopify')
        .set('x-webhook-event-type', 'order.created')
        .set('x-signature', signature)
        .send(validPayload);

      expect(response.status).toBe(202);
      expect(response.body.status).toBe('duplicate');
      expect(response.body.message).toBe(
        'Webhook received (duplicate ignored)',
      );
    });
  });

  describe('GET /api/webhooks/logs', () => {
    it('should enforce tenant isolation', async () => {
      // Fetching logs as another tenant should return empty list or not see our corporative data
      const otherTenantId = 'tenant_other_corp';
      const response = await request(httpServer)
        .get('/api/webhooks/logs')
        .set('x-tenant-id', otherTenantId)
        .send();

      expect(response.status).toBe(200);
      expect(Array.isArray(response.body)).toBe(true);

      // Should not see the logs of testTenantId
      const hasE2ELogs = (response.body as any[]).some(
        (log) => log.tenantId === testTenantId,
      );
      expect(hasE2ELogs).toBe(false);
    });
  });
});
