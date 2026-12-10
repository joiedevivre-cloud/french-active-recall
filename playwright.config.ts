// Browser E2E for Simulation orale. The Supabase backend is replaced by an
// in-memory mock (e2e/mockBackend.ts) -- no real project, key or network.
// Uses the locally installed Chrome, so no browser download is needed.
import { defineConfig } from '@playwright/test';

const PORT = 5179;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}/french-active-recall/`,
    channel: 'chrome',
    headless: true,
    locale: 'ko-KR',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `npx vite --port ${PORT} --strictPort --mode e2e`,
    url: `http://localhost:${PORT}/french-active-recall/`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      VITE_SUPABASE_URL: 'http://e2e-supabase.test',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'e2e-anon-key',
    },
  },
});
