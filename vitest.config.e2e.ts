import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

const e2eDatabaseUrl = process.env.TEST_DATABASE_URL?.trim();
if (!e2eDatabaseUrl) {
  throw new Error('Set TEST_DATABASE_URL to an isolated database before running E2E tests.');
}
if (process.env.DATABASE_URL && process.env.DATABASE_URL === e2eDatabaseUrl) {
  throw new Error('E2E tests must not run against the application DATABASE_URL.');
}
process.env.DATABASE_URL = e2eDatabaseUrl;

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
  },
});
