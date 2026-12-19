import { defineConfig, devices } from '@playwright/test';
import { accessSync, constants } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { accountUIBuildEnvironment } from './tests/helpers/uiBuild.ts';
import { configureInstalledFonts } from './tests/helpers/fontconfig.ts';
import type { FixtureProjectOptions } from './tests/helpers/cells.ts';

function executableOnPath(name: string): string | undefined {
  return (process.env.PATH ?? '').split(path.delimiter)
    .map(directory => path.resolve(directory, name))
    .find(candidate => {
      try {
        accessSync(candidate, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
}

// CI explicitly installs Playwright's browser and encoder in this directory.
// Otherwise use a complete system pair (as provided by c2), or Playwright's cache.
const chromium = process.env.CORTEX_PLAYWRIGHT_BROWSERS_PATH
  ? undefined
  : executableOnPath('chromium');
const ffmpeg = chromium ? executableOnPath('ffmpeg') : undefined;
configureInstalledFonts(chromium);
if (chromium && ffmpeg) {
  // Playwright 1.61.1 has no public FFmpeg path option. Point its registry at
  // the declared executable without downloading or modifying the browser cache.
  // Recheck this adapter when updating Playwright in pnpm-lock.yaml.
  const require = createRequire(import.meta.url);
  const playwrightRequire = createRequire(require.resolve('playwright/package.json'));
  const { registry: { registry } } = playwrightRequire('playwright-core/lib/coreBundle');
  const videoEncoder = registry.findExecutable('ffmpeg');
  videoEncoder.executablePath = () => ffmpeg;
  videoEncoder.executablePathOrDie = () => ffmpeg;
}

const webURL = 'http://127.0.0.1:15173';
const apiURL = 'http://127.0.0.1:18081';
const jobdbPort = 18082;
const fixtureProjectApiURL = `http://127.0.0.1:${jobdbPort}`;

export default defineConfig<FixtureProjectOptions>({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  // Preserve assertion details even when later teardown never reaches the summary.
  reporter: [['list', { printFailuresInline: !!process.env.CI }], ['html', { open: 'never' }]],
  // Compound journeys include full navigations, responsive layouts and dialogs.
  // Allow their total on constrained CI workers; action/assertion limits below
  // still catch a stalled interaction after 15 seconds.
  timeout: process.env.CI ? 60_000 : 30_000,
  expect: {
    timeout: 15000 // 15s default timeout for expect assertions
  },
  use: {
    baseURL: webURL,
    fixtureProjectApiURL: apiURL,
    trace: 'on-first-retry',
    headless: true,
    launchOptions: chromium && ffmpeg ? { executablePath: chromium } : {},
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 15000, // 15s default timeout for actions like click, fill, etc.
    navigationTimeout: 15000 // 15s default timeout for page navigation
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: ['job-id-copy.spec.ts', 'job-conversation-runtime.spec.ts', 'recipe-input.spec.ts', 'artifact-viewer.spec.ts', 'markup-preview.spec.ts', 'html-preview-security.spec.ts', 'markup-retained.spec.ts', 'review-changes.spec.ts', 'projects-embedded.spec.ts', 'restart-source.spec.ts', 'planning-interview.spec.ts'],
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'review-development',
      testMatch: 'recipe-input.spec.ts',
      grep: /multi-format review viewers/,
      use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:15174', fixtureProjectApiURL },
    },
    {
      name: 'production',
      testMatch: ['api-integration.spec.ts', 'recipe-input.spec.ts', 'admin.spec.ts', 'account-menu.spec.ts', 'projects.spec.ts'],
      use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:18083', fixtureProjectApiURL },
    },
    {
      // Produce pending history with the previous pin, answer through Cortex,
      // then continue/restart with the new worker from the current module graph.
      name: 'previous-worker',
      workers: 1,
      testMatch: 'recipe-input.spec.ts',
      grep: /answers recipe input and resumes|preserves feedback and attachment|rejects late answers/,
      use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:18089', fixtureProjectApiURL: 'http://127.0.0.1:18088' },
    },
    {
      name: 'goals-runtime',
      testMatch: 'goals.spec.ts', grep: /AR-018,019/,
      use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:18083', fixtureProjectApiURL },
    },
  ],
  webServer: [
    {
      command: `bash scripts/go.sh run ./server/cmd/uitestserver --jobdb-only --sqlite --addr 127.0.0.1:${jobdbPort}`,
      port: jobdbPort,
      reuseExistingServer: false,
      timeout: 180_000,
      cwd: '../..',
    },
    {
      command: 'make build test-worker previous-worker previous-jobdb && bash scripts/go.sh build -o build/cortex-ui-test-server ./server/cmd/uitestserver && exec ./build/cortex serve --addr 127.0.0.1:18083 --working-dir web/app/tests/fixtures/cell',
      url: 'http://127.0.0.1:18083/api/health',
      env: { ...accountUIBuildEnvironment, C2J_JOBDB: '', JOBDB_URL: '', CORTEX_TENANT_ID: '' },
      reuseExistingServer: false,
      timeout: 180_000,
      cwd: '../..',
    },
    {
      command: 'bash scripts/go.sh run ./server/cmd/uitestserver --addr 127.0.0.1:18081 --working-dir web/app/tests/fixtures/cell',
      url: `${apiURL}/api/health`,
      reuseExistingServer: false,
      timeout: 180_000,
      cwd: '../..',
    },
    {
      command: 'exec node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 15173 --strictPort',
      url: webURL,
      env: { ...accountUIBuildEnvironment, CORTEX_API_URL: apiURL, VITE_CORTEX_API_BASE: '/api' },
      reuseExistingServer: false,
      timeout: 120_000,
      cwd: '.',
    },
    {
      command: 'exec node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 15174 --strictPort',
      url: 'http://127.0.0.1:15174',
      env: { CORTEX_API_URL: 'http://127.0.0.1:18083', VITE_CORTEX_API_BASE: '/api' },
      reuseExistingServer: false,
      timeout: 120_000,
      cwd: '.',
    },
  ],
});
