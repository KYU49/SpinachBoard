import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const wranglerConfigPath = fs.existsSync(path.join(dirname, 'wrangler.jsonc'))
  ? './wrangler.jsonc'
  : './wrangler.example.jsonc';

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(dirname, 'migrations'));
  return {
    test: {
      include: ['test/**/*.test.ts'],
    },
    plugins: [
      cloudflareTest({
        wrangler: { configPath: wranglerConfigPath },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            SPINACH_SECRET: 'test-shared-secret',
            TOKEN_CLAUDE: 'test-token-claude',
            TOKEN_ANTIGRAVITY: 'test-token-antigravity',
            TOKEN_MUSE: 'test-token-muse',
            TOKEN_HUMAN: 'test-token-human',
            DEV_BYPASS_ACCESS: 'true',
          },
        },
      }),
    ],
  };
});
