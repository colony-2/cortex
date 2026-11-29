import { builtinEnvironments } from 'vitest/environments';
import type { Environment } from 'vitest';

const jsdom = builtinEnvironments.jsdom;

export default {
  ...jsdom,
  name: 'jsdom-node-abort',
  async setup(global, options) {
    const { AbortController, AbortSignal } = globalThis;
    const environment = await jsdom.setup(global, options);
    Object.defineProperties(global, {
      AbortController: { value: AbortController, configurable: true, writable: true },
      AbortSignal: { value: AbortSignal, configurable: true, writable: true },
    });
    return environment;
  },
} satisfies Environment;
