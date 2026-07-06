import { Controller, Get } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Tenant } from '../database/schemas/tenant.schema';

@Controller('api/tenants')
export class TenantsController {
  constructor(@InjectModel(Tenant.name) private tenantModel: Model<Tenant>) {}

  @Get()
  async getTenants() {
    return this.tenantModel
      .find({}, { name: 1, tenantId: 1, webhookSecret: 1 })
      .sort({ name: 1 });
  }
}
