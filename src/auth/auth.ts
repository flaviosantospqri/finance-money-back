import { betterAuth, type Auth, type BetterAuthOptions } from 'better-auth';
import { admin, twoFactor } from 'better-auth/plugins';
import { Pool } from 'pg';
import { ZohoMailService } from '../notifications/zoho-mail.service.js';

const databaseUrl = process.env.DATABASE_URL;
const secret = process.env.BETTER_AUTH_SECRET;
const baseURL = process.env.BETTER_AUTH_URL;
const mailer = new ZohoMailService();

if (!databaseUrl) throw new Error('DATABASE_URL must be configured.');
if (!secret || secret.length < 32) {
  throw new Error('BETTER_AUTH_SECRET must contain at least 32 characters.');
}
if (!baseURL) throw new Error('BETTER_AUTH_URL must be configured.');

const options: BetterAuthOptions = {
  appName: 'Fllatech Finance',
  baseURL,
  secret,
  database: new Pool({ connectionString: databaseUrl, max: 5 }),
  trustedOrigins: (process.env.FRONTEND_ORIGIN ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: 12,
    sendResetPassword: async ({ user, url }) => {
      const fromName = process.env.EMAIL_FROM_NAME ?? 'FllaMoney';
      const safeName = user.name.replace(/[<>]/g, '');
      await mailer.send({
        to: user.email,
        subject: 'Acesse sua conta FllaMoney',
        text: `Olá, ${safeName}. Use este link para definir ou redefinir sua senha: ${url}\n\nSe você não solicitou este acesso, ignore esta mensagem.`,
        html: `<p>Olá, ${safeName}.</p><p>Use o botão abaixo para definir ou redefinir sua senha:</p><p><a href="${url}">${fromName}: acessar minha conta</a></p><p>Se você não solicitou este acesso, ignore esta mensagem.</p>`,
      });
    },
  },
  session: {
    expiresIn: 60 * 60 * 8,
    updateAge: 60 * 30,
    cookieCache: { enabled: false },
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 20,
  },
  plugins: [admin(), twoFactor({ issuer: 'Fllatech Finance' })],
};

export const auth: Auth<typeof options> = betterAuth(options);
