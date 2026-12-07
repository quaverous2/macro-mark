import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 12_000 },
  use: { browserName: 'chromium', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: [
    {
      command: 'node dist/server/main.mjs',
      env: { PORT: '4311', HOST: '127.0.0.1', DATA_FILE: '/tmp/macro-mark-e2e.json' },
      url: 'http://127.0.0.1:4311/deployment.json',
      reuseExistingServer: false,
    },
    {
      command: 'node e2e/static-server.mjs',
      url: 'http://127.0.0.1:4312/macro-mark/',
      reuseExistingServer: false,
    },
  ],
});
