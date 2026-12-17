import { defineConfig } from 'vite';
import { resolveUIBuild } from './build-info';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

export default defineConfig({
  plugins: [react(), {
    name: 'cortex-project-home',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if ((request.method === 'GET' || request.method === 'HEAD') && request.url?.split('?')[0] === '/') {
          response.writeHead(302, { Location: '/project/c2/' }).end();
        } else next();
      });
    },
  }],
  define: { __CORTEX_UI_BUILD__: JSON.stringify(resolveUIBuild(process.env)) },
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: process.env.CORTEX_API_URL || 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    chunkSizeWarningLimit: 5000,
    rollupOptions: {
      output: {
        // Simpler chunking strategy - put all vendors in one chunk to avoid load order issues
        manualChunks(id) {
          if (id.includes('node_modules')) {
            // Everything else in vendor chunk
            return 'vendor';
          }
        }
      }
    }
  },
  resolve: {
    alias: {
      '@colony2/shared': resolve(__dirname, '../shared/src'),
      'vitest-environment-jsdom-node-abort': resolve(__dirname, 'src/test/jsdom-node-abort.ts'),
    },
    dedupe: ['react', 'react-dom', '@ant-design/icons', 'antd']
  },
  optimizeDeps: {
    include: ['@ant-design/icons', 'antd']
  },
  test: {
    // Run render-heavy jsdom/Ant Design suites serially on shared workers so
    // concurrent rendering does not exhaust individual tests' timeout budgets.
    maxWorkers: 1,
    // Compound UI journeys need headroom on shared CI workers. Assertion waits
    // remain unchanged so stalled interactions still fail promptly.
    testTimeout: process.env.CI ? 15_000 : 5_000,
    env: { VITE_CORTEX_API_BASE: 'http://localhost:8080/api' },
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    exclude: ['tests/**', 'tests-local/**', 'node_modules/**', 'dist/**']
  }
});
