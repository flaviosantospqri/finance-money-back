import { BadRequestException, Body, Controller, ForbiddenException, Post } from '@nestjs/common';
import { ZohoMailService } from './zoho-mail.service.js';
import { DatabaseService } from '../database/database.service.js';
import { TenantContext } from '../tenancy/tenant-context.js';

type Communication = { recipients: string[]; subject: string; message: string };

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly mail: ZohoMailService, private readonly database: DatabaseService) {}

  @Post('communications')
  async sendCommunication(@Body() body: Communication): Promise<{ sent: number }> {
    const recipients = [...new Set((body?.recipients ?? []).map((email) => email.trim().toLowerCase()))];
    if (!recipients.length || recipients.length > 50 || recipients.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      throw new BadRequestException('Informe de 1 a 50 endereços de e-mail válidos.');
    }
    const subject = body.subject?.trim();
    const message = body.message?.trim();
    if (!subject || subject.length > 180 || !message || message.length > 10_000) {
      throw new BadRequestException('Assunto e mensagem são obrigatórios; limite de 180 e 10.000 caracteres.');
    }
    const { rows } = await this.database.query<{ email: string }>(`
      SELECT u.email FROM tenant_memberships m JOIN "user" u ON u.id = m.user_id
      WHERE m.tenant_id = $1 AND m.status = 'active' AND LOWER(u.email) = ANY($2::text[])
    `, [TenantContext.current(), recipients]);
    if (rows.length !== recipients.length) throw new ForbiddenException('Os destinatários precisam pertencer ao tenant ativo.');
    for (const to of recipients) await this.mail.send({ to, subject, text: message });
    return { sent: recipients.length };
  }
}
