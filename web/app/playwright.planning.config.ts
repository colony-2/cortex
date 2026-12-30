import { defineConfig, devices } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { configureInstalledFonts } from './tests/helpers/fontconfig';

const chromium = process.env.CORTEX_CHROMIUM || (process.env.CORTEX_PLAYWRIGHT_BROWSERS_PATH ? undefined
  : spawnSync('which', ['chromium'], { encoding: 'utf8' }).stdout?.trim() || undefined);
const baseURL = 'http://127.0.0.1:15179';
configureInstalledFonts(chromium);

export default defineConfig({
  testDir: './tests', testMatch: ['planning-interview.spec.ts', 'adaptive5.spec.ts'], workers: 1,
  timeout: process.env.CI ? 60_000 : 30_000, reporter: 'list',
  use: { ...devices['Desktop Chrome'], baseURL, launchOptions: { executablePath: chromium }, screenshot: 'only-on-failure' },
  webServer: {
    command: 'exec node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 15179 --strictPort', url: `${baseURL}/project/v2/jobs`, reuseExistingServer: false,
    env: { VITE_CORTEX_API_BASE: '/api' },
  },
});
