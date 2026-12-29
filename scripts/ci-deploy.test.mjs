import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { collectSensitiveMasks, resolveDeployTarget } from './ci-deploy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.join(__dirname, 'ci-deploy.mjs');

function mockJsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('collectSensitiveMasks masks account, db, subdomain, and parent domain only for 3+ labels', () => {
  const masks3 = collectSensitiveMasks({
    accountId: 'acc-123',
    databaseId: 'db-uuid-456',
    domain: 'board.example.com',
  });
  assert.deepEqual(
    masks3.sort(),
    ['acc-123', 'board.example.com', 'db-uuid-456', 'example.com'].sort()
  );

  const masks2 = collectSensitiveMasks({
    accountId: 'acc-123',
    databaseId: 'db-uuid-456',
    domain: 'example.com',
  });
  assert.deepEqual(masks2.sort(), ['acc-123', 'db-uuid-456', 'example.com'].sort());
  assert.equal(masks2.includes('com'), false);
});

test('resolveDeployTarget auto-discovers accountId, D1 UUID, and custom domain from API', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const pathname = new URL(url).pathname + new URL(url).search;
    calls.push(pathname);
    if (pathname === '/client/v4/accounts?per_page=50') {
      return mockJsonResponse({ success: true, result: [{ id: 'acc-only' }] });
    }
    if (pathname === '/client/v4/accounts/acc-only/d1/database') {
      return mockJsonResponse({
        success: true,
        result: [{ name: 'other-db', uuid: '0000' }, { name: 'spinach-board', uuid: 'db-auto-uuid' }],
      });
    }
    if (pathname === '/client/v4/accounts/acc-only/workers/domains/records?service=spinach-board') {
      return mockJsonResponse({
        success: true,
        result: [
          { environment: 'staging', hostname: 'stg.example.com' },
          { environment: 'production', hostname: 'board.example.com' },
        ],
      });
    }
    return mockJsonResponse({ success: false, errors: [{ message: `unexpected ${pathname}` }] }, 404);
  };

  const target = await resolveDeployTarget({
    env: { CLOUDFLARE_API_TOKEN: 'cf-test-tok' },
    fetchImpl,
  });
  assert.deepEqual(target, {
    accountId: 'acc-only',
    databaseId: 'db-auto-uuid',
    domain: 'board.example.com',
  });
  assert.equal(calls.length, 3);
});

test('resolveDeployTarget respects explicit overrides without calling API', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    throw new Error('should not call fetch');
  };

  const target = await resolveDeployTarget({
    env: {
      CLOUDFLARE_API_TOKEN: 'cf-test-tok',
      CLOUDFLARE_ACCOUNT_ID: 'acc-explicit',
      D1_DATABASE_ID: 'db-explicit',
      BOARD_DOMAIN: 'https://board.example.org/',
    },
    fetchImpl,
  });
  assert.deepEqual(target, {
    accountId: 'acc-explicit',
    databaseId: 'db-explicit',
    domain: 'board.example.org',
  });
  assert.equal(calls, 0);
});

test('resolveDeployTarget disambiguates multiple accounts by finding spinach-board D1 DB', async () => {
  const fetchImpl = async (url) => {
    const pathname = new URL(url).pathname + new URL(url).search;
    if (pathname === '/client/v4/accounts?per_page=50') {
      return mockJsonResponse({ success: true, result: [{ id: 'acc-1' }, { id: 'acc-2' }] });
    }
    if (pathname === '/client/v4/accounts/acc-1/d1/database') {
      return mockJsonResponse({ success: true, result: [{ name: 'unrelated', uuid: 'u1' }] });
    }
    if (pathname === '/client/v4/accounts/acc-2/d1/database') {
      return mockJsonResponse({ success: true, result: [{ name: 'spinach-board', uuid: 'u2-spinach' }] });
    }
    if (pathname === '/client/v4/accounts/acc-2/workers/domains/records?service=spinach-board') {
      return mockJsonResponse({
        success: true,
        result: [{ environment: 'production', hostname: 'board2.example.net' }],
      });
    }
    return mockJsonResponse({ success: false, errors: [{ message: `unexpected ${pathname}` }] }, 404);
  };

  const target = await resolveDeployTarget({
    env: { CLOUDFLARE_API_TOKEN: 'cf-test-tok' },
    fetchImpl,
  });
  assert.deepEqual(target, {
    accountId: 'acc-2',
    databaseId: 'u2-spinach',
    domain: 'board2.example.net',
  });
});

test('resolveDeployTarget fails closed if custom domain is missing and BOARD_DOMAIN is unset', async () => {
  const fetchImpl = async (url) => {
    const pathname = new URL(url).pathname + new URL(url).search;
    if (pathname === '/client/v4/accounts?per_page=50') {
      return mockJsonResponse({ success: true, result: [{ id: 'acc-1' }] });
    }
    if (pathname === '/client/v4/accounts/acc-1/d1/database') {
      return mockJsonResponse({ success: true, result: [{ name: 'spinach-board', uuid: 'db-1' }] });
    }
    if (pathname === '/client/v4/accounts/acc-1/workers/domains/records?service=spinach-board') {
      return mockJsonResponse({ success: true, result: [] });
    }
    return mockJsonResponse({ success: false }, 404);
  };

  await assert.rejects(
    () =>
      resolveDeployTarget({
        env: { CLOUDFLARE_API_TOKEN: 'cf-test-tok' },
        fetchImpl,
      }),
    /BOARD_DOMAIN/
  );
});

test('ci-deploy.mjs --skip-if-no-token exits 0 cleanly when token is unset', () => {
  const cleanEnv = { ...process.env };
  delete cleanEnv.CLOUDFLARE_API_TOKEN;
  const res = spawnSync(process.execPath, [scriptPath, '--skip-if-no-token'], {
    encoding: 'utf8',
    env: cleanEnv,
  });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /skipping deploy/i);
});
