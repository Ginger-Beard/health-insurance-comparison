import { defineConfig, devices } from '@playwright/test';

// End-to-end tests run against the static export (`npm run build` -> out/), served by a tiny
// static server on 127.0.0.1:4173. The same server mounts .next-demo/ (built with
// NEXT_PUBLIC_BASE_PATH=/demo by tests/e2e/build-demo.mjs) under /demo/ for the base-path test.
const PORT = 4173;

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: [['list'], ['html', { open: 'never' }]],
  outputDir: 'test-results',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    acceptDownloads: true,
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 900 } } },
    {
      name: 'phone',
      // Pixel 7 sized viewport on Chromium (no default-browser switch).
      use: { ...devices['Pixel 7'] },
    },
  ],
  webServer: {
    command: `node tests/e2e/serve.mjs --port ${PORT} --root out --mount /demo=.next-demo`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
