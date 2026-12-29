import { betterAuth, type Auth, type BetterAuthOptions } from 'better-auth';
import { admin, twoFactor } from 'better-auth/plugins';
import { Pool } from 'pg';

const databaseUrl = process.env.DATABASE_URL;
const secret = process.env.BETTER_AUTH_SECRET;
const baseURL = process.env.BETTER_AUTH_URL;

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
