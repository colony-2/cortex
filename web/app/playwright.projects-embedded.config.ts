import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base,
  timeout: 90_000,
  projects: [{
    name: 'projects-embedded',
    testMatch: 'projects-embedded.spec.ts',
    use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:19085' },
  }],
  webServer: {
    command: 'exec ./build/cortex serve --addr 127.0.0.1:19085 --jobdb http://127.0.0.1:19084 --working-dir web/app/tests/fixtures/cell',
    url: 'http://127.0.0.1:19085/api/health',
    cwd: '../..',
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
