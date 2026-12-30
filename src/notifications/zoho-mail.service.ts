import { Injectable, ServiceUnavailableException } from '@nestjs/common';

type ZohoToken = { value: string; expiresAt: number; apiDomain: string };
type MailMessage = { to: string; subject: string; text: string; html?: string };

@Injectable()
export class ZohoMailService {
  private token: ZohoToken | undefined;

  private required(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) throw new ServiceUnavailableException(`Email delivery is not configured (${name}).`);
    return value;
  }

  async send(message: MailMessage): Promise<void> {
    if (process.env.EMAIL_NOTIFICATIONS_ENABLED !== 'true') {
      throw new ServiceUnavailableException('Email notifications are disabled.');
    }
    const accountId = this.required('ZOHO_MAIL_ACCOUNT_ID');
    const from = this.required('EMAIL_FROM');
    const token = await this.getToken();
    const response = await fetch(`${token.apiDomain}/api/accounts/${encodeURIComponent(accountId)}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Zoho-oauthtoken ${token.value}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        fromAddress: from,
        toAddress: message.to,
        subject: message.subject,
        content: message.html ?? message.text,
        mailFormat: message.html ? 'html' : 'plaintext',
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      // Do not include provider response bodies: they can contain addresses or token diagnostics.
      throw new ServiceUnavailableException(`Zoho Mail rejected the message (HTTP ${response.status}).`);
    }
  }

  private async getToken(): Promise<ZohoToken> {
    if (this.token && this.token.expiresAt > Date.now() + 30_000) return this.token;
    const accountsUrl = (process.env.ZOHO_ACCOUNTS_URL ?? 'https://accounts.zoho.com').replace(/\/$/, '');
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: this.required('ZOHO_OAUTH_CLIENT_ID'),
      client_secret: this.required('ZOHO_OAUTH_CLIENT_SECRET'),
      refresh_token: this.required('ZOHO_OAUTH_REFRESH_TOKEN'),
    });
    let response: Response;
    try {
      response = await fetch(`${accountsUrl}/oauth/v2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ServiceUnavailableException('Could not reach Zoho Accounts.');
    }
    if (!response.ok) throw new ServiceUnavailableException(`Zoho OAuth failed (HTTP ${response.status}).`);
    const data = await response.json() as { access_token?: string; expires_in?: number };
    if (!data.access_token) throw new ServiceUnavailableException('Zoho OAuth returned no access token.');
    const apiDomain = (process.env.ZOHO_MAIL_API_URL ?? 'https://mail.zoho.com').replace(/\/$/, '');
    if (!/^https:\/\//i.test(apiDomain)) throw new ServiceUnavailableException('Zoho returned an invalid API domain.');
    this.token = { value: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000, apiDomain };
    return this.token;
  }
}
