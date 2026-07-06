import {
  CanActivate,
  ExecutionContext,
  Injectable,
  BadRequestException,
  UnauthorizedException,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Tenant } from '../database/schemas/tenant.schema';
import * as crypto from 'crypto';

@Injectable()
export class SignatureGuard implements CanActivate {
  constructor(@InjectModel(Tenant.name) private tenantModel: Model<Tenant>) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();

    const tenantId = request.headers['x-tenant-id'];
    if (!tenantId) {
      throw new BadRequestException('x-tenant-id header is required');
    }

    const signature = request.headers['x-signature'];
    if (!signature) {
      throw new BadRequestException('x-signature header is required');
    }

    // Load Tenant to get the secret
    const tenant = await this.tenantModel.findOne({ tenantId });
    if (!tenant) {
      throw new NotFoundException(`Tenant with ID "${tenantId}" not found`);
    }

    const rawBody = request.rawBody as Buffer;
    if (!rawBody) {
      throw new BadRequestException('Request body is empty or unreadable');
    }

    // Verify signature
    const secret = tenant.webhookSecret;
    const hmacHex = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest('hex');

    const hmacBase64 = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest('base64');

    const safeCompare = (a: string, b: any) => {
      if (typeof b !== 'string') return false;
      const bufA = Buffer.from(a);
      const bufB = Buffer.from(b);
      if (bufA.length !== bufB.length) {
        return false;
      }
      return crypto.timingSafeEqual(bufA, bufB);
    };

    const isValid =
      safeCompare(hmacHex, signature) || safeCompare(hmacBase64, signature);

    if (!isValid) {
      throw new UnauthorizedException('Invalid HMAC signature');
    }

    // Attach tenant to request for controllers to use
    request.tenant = tenant;
    return true;
  }
}
