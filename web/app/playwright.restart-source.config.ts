import { defineConfig, devices } from '@playwright/test';
import config from './playwright.config';

export default defineConfig({
  ...config,
  testMatch: 'restart-source.spec.ts',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  projects: [{ name: 'restart-source', use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:18087' } }],
  webServer: [
    {
      command: 'bash scripts/go.sh run ./server/cmd/uitestserver --jobdb-only --sqlite --restart-source --addr 127.0.0.1:18086',
      port: 18086, cwd: '../..', reuseExistingServer: false, timeout: 180_000,
    },
    {
      command: 'make build && exec ./build/cortex serve --addr 127.0.0.1:18087 --jobdb http://127.0.0.1:18086 --working-dir web/app/tests/fixtures/cell',
      url: 'http://127.0.0.1:18087/api/health', cwd: '../..', reuseExistingServer: false, timeout: 180_000,
    },
  ],
});
