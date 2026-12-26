/// <reference types="@cloudflare/vitest-plugin/types" />
import type { D1Migration } from '@cloudflare/vitest-plugin';
import type { Env as SpinachEnv } from '../src/types';

declare global {
  namespace Cloudflare {
    interface Env extends SpinachEnv {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

export {};
