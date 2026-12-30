import { defineConfig } from '@playwright/test';
import base from './playwright.config';

const baseURL = 'http://127.0.0.1:18095';

export default defineConfig({
  ...base,
  testDir: './tests-local',
  testMatch: 'cell-config-http.spec.ts',
  projects: [{ name: 'local-sqlite' }],
  workers: 1,
  use: { ...base.use, baseURL },
  webServer: [
    {
      command: 'exec ./build/cortex-ui-test-server --cell-config-jobdb --addr 127.0.0.1:18097',
      cwd: '../..',
      port: 18097,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'exec ./build/cortex serve --addr 127.0.0.1:18095 --jobdb http://127.0.0.1:18097 --working-dir web/app/tests/fixtures/cell',
      cwd: '../..',
      url: `${baseURL}/api/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
