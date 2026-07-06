import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Tenant } from './schemas/tenant.schema';
import { AutomationRule } from './schemas/automation-rule.schema';

@Injectable()
export class DatabaseSeeder implements OnApplicationBootstrap {
  constructor(
    @InjectModel(Tenant.name) private tenantModel: Model<Tenant>,
    @InjectModel(AutomationRule.name) private ruleModel: Model<AutomationRule>,
  ) {}

  async onApplicationBootstrap() {
    await this.seedTenants();
    await this.seedRules();
  }

  async seedTenants() {
    const count = await this.tenantModel.countDocuments();
    if (count > 0) {
      console.log('Database already has tenants, skipping seeding.');
      return;
    }

    console.log('Seeding tenants...');
    await this.tenantModel.create([
      {
        tenantId: 'tenant_acme',
        name: 'Acme Corp (Shopify Merchant)',
        webhookSecret: 'shopify_secret_acme',
      },
      {
        tenantId: 'tenant_bolt',
        name: 'Bolt SaaS Platform',
        webhookSecret: 'saas_secret_bolt',
      },
      {
        tenantId: 'tenant_enterprise',
        name: 'Enterprise Retail LLC',
        webhookSecret: 'enterprise_secret_123',
      },
    ]);
    console.log('Tenants seeded successfully.');
  }

  async seedRules() {
    const count = await this.ruleModel.countDocuments();
    if (count > 0) {
      console.log('Database already has rules, skipping seeding.');
      return;
    }

    console.log('Seeding automation rules...');
    await this.ruleModel.create([
      {
        tenantId: 'tenant_acme',
        name: 'High Value Shopify Orders (> $500)',
        source: 'shopify',
        eventType: 'order.created',
        conditions: [
          {
            field: 'payload.total_price',
            operator: 'gt',
            value: 500,
          },
        ],
        actions: [
          {
            id: 'action_acme_slack',
            type: 'slack',
            config: {
              channel: '#vip-sales-alerts',
              messageTemplate:
                'High-value Shopify Order created! ID: {{payload.order_id}}, Amount: ${{payload.total_price}}',
            },
          },
          {
            id: 'action_acme_crm_sync',
            type: 'webhook',
            config: {
              url: 'http://127.0.0.1:3000/api/webhooks/mock-receiver',
              timeoutMs: 5000,
            },
          },
        ],
        isActive: true,
      },
      {
        tenantId: 'tenant_bolt',
        name: 'Failed Stripe Charge Email Alert',
        source: 'stripe',
        eventType: 'charge.failed',
        conditions: [
          {
            field: 'payload.amount',
            operator: 'gt',
            value: 0,
          },
        ],
        actions: [
          {
            id: 'action_bolt_billing_email',
            type: 'email',
            config: {
              to: 'billing@bolt-saas.com',
              subject:
                'Urgent: Payment Failed for Customer {{payload.customer_id}}',
              bodyTemplate:
                'Customer {{payload.customer_id}} charge of ${{payload.amount}} failed. Reason: {{payload.failure_reason}}',
            },
          },
        ],
        isActive: true,
      },
    ]);
    console.log('Automation rules seeded successfully.');
  }
}
