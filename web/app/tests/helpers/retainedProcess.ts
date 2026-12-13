import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { expect } from '@playwright/test';

export function retainedProcess(binary: string, args: string[]) {
  const child = spawn(resolve(`../../build/${binary}`), args, { cwd: '../..', stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', data => { output += String(data); });
  child.stderr.on('data', data => { output += String(data); });
  const exited = new Promise<void>((done, fail) => {
    child.once('error', fail);
    child.once('exit', () => done());
  });
  void exited.catch(() => {});
  async function wait<T>(probe: () => Promise<T | undefined>) {
    let found: T | undefined;
    try {
      await expect.poll(async () => {
        if (!child.pid || child.exitCode !== null || child.signalCode !== null) return false;
        found = await probe();
        return found !== undefined;
      }, { timeout: 15_000, message: `${binary} readiness` }).toBe(true);
      return found!;
    } catch (error) {
      throw new Error(`${binary}: ${output}`, { cause: error });
    }
  }
  return {
    origin: () => wait(async () => output.match(/^http:\/\/127\.0\.0\.1:\d+$/m)?.[0]),
    ready: (url: string) => wait(async () => (await fetch(url).catch(() => undefined))?.ok || undefined),
    stop: async () => {
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5_000);
      try { await exited; } finally { clearTimeout(timer); }
    },
    log: () => output,
  };
}
