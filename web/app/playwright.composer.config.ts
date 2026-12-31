import { defineConfig } from '@playwright/test';
import config from './playwright.relationships.config';
import { configureInstalledFonts } from './tests/helpers/fontconfig';

const usePlaywrightHeadlessShell = process.platform === 'darwin' && Boolean(process.env.CORTEX_PLAYWRIGHT_BROWSERS_PATH);
const launchOptions = { ...config.use?.launchOptions, ...(usePlaywrightHeadlessShell ? { executablePath: undefined } : {}) };

configureInstalledFonts(launchOptions.executablePath);

export default defineConfig({
  ...config,
  use: { ...config.use, launchOptions },
  // Paste, mode switching and retries form one journey on shared CI workers.
  // Keep the existing action/assertion budgets while allowing the whole flow.
  timeout: 60_000,
  testMatch: 'new-goal-composer.spec.ts',
  outputDir: process.env.CORTEX_COMPOSER_TEST_OUTPUT || '/tmp/cortex-composer-browser-results',
});
