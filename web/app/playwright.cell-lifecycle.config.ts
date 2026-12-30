import { defineConfig } from '@playwright/test';
import base from './playwright.config';

const baseURL = 'http://127.0.0.1:18097';

export default defineConfig({
  ...base,
  testDir: './tests-local',
  testMatch: 'cell-lifecycle-http.spec.ts',
  projects: [{ name: 'local-jobdb' }],
  workers: 1,
  use: { ...base.use, baseURL },
  webServer: {
    command: './build/cortex-ui-test-server --cell-lifecycle --addr 127.0.0.1:18097 --working-dir web/app/tests/fixtures/cell',
    cwd: '../..',
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
