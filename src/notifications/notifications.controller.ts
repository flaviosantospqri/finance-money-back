import { BadRequestException, Body, Controller, Post } from '@nestjs/common';
import { ZohoMailService } from './zoho-mail.service.js';

type Communication = { recipients: string[]; subject: string; message: string };

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly mail: ZohoMailService) {}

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
    for (const to of recipients) await this.mail.send({ to, subject, text: message });
    return { sent: recipients.length };
  }
}
