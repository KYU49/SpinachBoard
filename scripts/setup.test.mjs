import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { isWranglerAuthenticated, normalizeDomainInput, updateWranglerConfig } from './setup.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const wranglerTemplate = fs.readFileSync(path.join(rootDir, 'wrangler.example.jsonc'), 'utf8').replace(/\r\n/g, '\n');

function parseJsonc(text) {
  return JSON.parse(text.replace(/^\s*\/\/.*$/gm, ''));
}

test('updateWranglerConfig updates LF wrangler.jsonc cleanly', () => {
  const updated = updateWranglerConfig(wranglerTemplate, {
    databaseId: '11111111-2222-3333-4444-555555555555',
    domain: 'board.example.com',
  });
  assert.ok(!updated.includes('\r\n'));
  const parsed = parseJsonc(updated);
  assert.equal(parsed.d1_databases[0].database_id, '11111111-2222-3333-4444-555555555555');
  assert.equal(parsed.vars.BOARD_DOMAIN, 'board.example.com');
  assert.deepEqual(parsed.routes, [{ pattern: 'board.example.com', custom_domain: true }]);
});

test('updateWranglerConfig preserves Windows CRLF and never inserts comma after CR', () => {
  const crlfTemplate = wranglerTemplate.replace(/\n/g, '\r\n');
  const updated = updateWranglerConfig(crlfTemplate, {
    databaseId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    domain: 'board.example.com',
  });
  assert.ok(updated.includes('\r\n'));
  assert.ok(!updated.includes('\r,'));
  assert.ok(!/(?<!\r)\n/.test(updated));
  const parsed = parseJsonc(updated);
  assert.equal(parsed.d1_databases[0].database_id, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
  assert.equal(parsed.vars.BOARD_DOMAIN, 'board.example.com');
  assert.deepEqual(parsed.routes, [{ pattern: 'board.example.com', custom_domain: true }]);
});

test('updateWranglerConfig is idempotent when routes are already uncommented', () => {
  const first = updateWranglerConfig(wranglerTemplate, {
    databaseId: '11111111-2222-3333-4444-555555555555',
    domain: 'first.example.com',
  });
  const second = updateWranglerConfig(first, {
    databaseId: null,
    domain: 'second.example.com',
  });
  const parsed = parseJsonc(second);
  assert.equal(parsed.d1_databases[0].database_id, '11111111-2222-3333-4444-555555555555');
  assert.equal(parsed.vars.BOARD_DOMAIN, 'second.example.com');
  assert.deepEqual(parsed.routes, [{ pattern: 'second.example.com', custom_domain: true }]);
});

test('isWranglerAuthenticated handles ENOENT, non-zero, exit-0 unauth, and valid auth', () => {
  assert.equal(isWranglerAuthenticated({ error: new Error('ENOENT'), status: null, stdout: '', stderr: '' }), false);
  assert.equal(isWranglerAuthenticated({ status: 1, stdout: '', stderr: 'boom' }), false);
  assert.equal(
    isWranglerAuthenticated({
      status: 0,
      stdout: 'You are not authenticated. Please run `wrangler login`.',
      stderr: '',
    }),
    false
  );
  assert.equal(
    isWranglerAuthenticated({
      status: 0,
      stdout: 'Getting User settings...\n👋 You are logged in with an OAuth Token, associated with the email user@example.com.',
      stderr: '',
    }),
    true
  );
});

test('setup.mjs --help exits 0 without touching network or files', () => {
  const res = spawnSync(process.execPath, [path.join(rootDir, 'scripts', 'setup.mjs'), '--help'], {
    cwd: rootDir,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /SpinachBoard/);
});

test('normalizeDomainInput handles fallback, URL stripping, and invalid inputs', () => {
  assert.equal(normalizeDomainInput('', null), null);
  assert.equal(normalizeDomainInput('', 'board.example.com'), 'board.example.com');
  assert.equal(normalizeDomainInput('   ', 'board.example.com'), 'board.example.com');
  assert.equal(normalizeDomainInput('https://spinach.example.com/'), 'spinach.example.com');
  assert.equal(normalizeDomainInput('http://spinach.example.com///'), 'spinach.example.com');
  assert.equal(normalizeDomainInput('bad..domain'), null);
  assert.equal(normalizeDomainInput('no-dot'), null);
  assert.equal(normalizeDomainInput('http://bad/path/here'), null);
});
