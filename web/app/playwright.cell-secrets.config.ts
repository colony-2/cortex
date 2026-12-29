import { defineConfig } from '@playwright/test';
import base from './playwright.config';

const baseURL = 'http://127.0.0.1:18096';

export default defineConfig({
  ...base,
  testDir: './tests-local',
  testMatch: 'cell-secrets-http.spec.ts',
  projects: [{ name: 'local-sqlite' }],
  workers: 1,
  use: { ...base.use, baseURL },
  webServer: {
    command: './build/cortex-ui-test-server --cell-secrets --addr 127.0.0.1:18096 --working-dir web/app/tests/fixtures/cell',
    cwd: '../..',
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
