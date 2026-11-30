import { defineConfig } from '@playwright/test';
import config from './playwright.composer.config';
import type { FixtureProjectOptions } from './tests/helpers/cells';

const apiPort = 18081;
const apiURL = `http://127.0.0.1:${apiPort}`;

// Exercise native multipart persistence and input bindings against the SQLite test API.
export default defineConfig<FixtureProjectOptions>({
  ...config,
  use: { ...config.use, baseURL: 'http://127.0.0.1:15176', fixtureProjectApiURL: apiURL },
  testMatch: 'new-goal-attachments.spec.ts',
  outputDir: '/tmp/cortex-composer-runtime-results',
  webServer: [{
    command: `bash scripts/go.sh run ./server/cmd/uitestserver --addr 127.0.0.1:${apiPort} --working-dir web/app/tests/fixtures/cell`,
    url: `${apiURL}/api/health`, cwd: '../..', timeout: 180_000, reuseExistingServer: false,
  }, {
    command: 'exec node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 15176 --strictPort',
    env: { CORTEX_API_URL: apiURL, VITE_CORTEX_API_BASE: '/api' },
    url: 'http://127.0.0.1:15176', reuseExistingServer: false,
  }],
});
