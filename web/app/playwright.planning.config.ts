import { defineConfig, devices } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { configureInstalledFonts } from './tests/helpers/fontconfig';

const chromium = process.env.CORTEX_CHROMIUM || execFileSync('which', ['chromium'], { encoding: 'utf8' }).trim();
const baseURL = 'http://127.0.0.1:15179';
configureInstalledFonts(chromium);

export default defineConfig({
  testDir: './tests', testMatch: ['planning-interview.spec.ts', 'adaptive5.spec.ts'], workers: 1, timeout: 30_000, reporter: 'list',
  use: { ...devices['Desktop Chrome'], baseURL, launchOptions: { executablePath: chromium }, screenshot: 'only-on-failure' },
  webServer: {
    command: 'pnpm exec vite --host 127.0.0.1 --port 15179 --strictPort', url: `${baseURL}/project/v2/jobs`, reuseExistingServer: false,
    env: { VITE_CORTEX_API_BASE: '/api' },
  },
});
