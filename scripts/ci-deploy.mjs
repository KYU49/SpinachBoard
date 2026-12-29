#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { normalizeDomainInput, updateWranglerConfig } from './setup.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const wranglerExamplePath = path.join(rootDir, 'wrangler.example.jsonc');
const ciConfigPath = path.join(rootDir, 'wrangler.ci.jsonc');
const wranglerCliPath = path.join(rootDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

const WORKER_NAME = 'spinach-board';
const DB_NAME = 'spinach-board';

function printHelp() {
  console.log(`SpinachBoard CI デプロイスクリプト

使い方:
  node scripts/ci-deploy.mjs [--dry-run] [--skip-if-no-token] [--help]

必須環境変数:
  CLOUDFLARE_API_TOKEN   Workers Scripts Edit / Workers Routes Edit / Account Settings Read / D1 Edit

任意環境変数（未指定時は Cloudflare API から自動検出）:
  CLOUDFLARE_ACCOUNT_ID  Cloudflare アカウント ID
  D1_DATABASE_ID         D1 データベース (${DB_NAME}) の UUID
  BOARD_DOMAIN           公開先カスタムドメイン（例: board.example.com）
`);
}

export function collectSensitiveMasks({ accountId, databaseId, domain }) {
  const masks = new Set();
  for (const raw of [accountId, databaseId, domain]) {
    const val = String(raw ?? '').trim();
    if (val) masks.add(val);
  }
  const cleanDomain = String(domain ?? '').trim();
  if (cleanDomain) {
    const labels = cleanDomain.split('.').filter(Boolean);
    if (labels.length >= 3) {
      masks.add(labels.slice(1).join('.'));
    }
  }
  return [...masks];
}

export async function cfApiGet(token, apiPath, fetchImpl = fetch) {
  const url = `https://api.cloudflare.com/client/v4${apiPath}`;
  const resp = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  });

  let data = null;
  try {
    data = await resp.json();
  } catch {
    data = null;
  }

  if (!resp.ok || data?.success === false) {
    const messages = Array.isArray(data?.errors)
      ? data.errors
          .map((err) => {
            const code = err?.code !== undefined ? `[${err.code}] ` : '';
            return `${code}${err?.message ?? 'Unknown error'}`;
          })
          .join('; ')
      : '';
    const detail = messages ? `: ${messages}` : '';
    throw new Error(`Cloudflare API GET ${apiPath} failed (HTTP ${resp.status})${detail}`);
  }

  return data?.result;
}

function findSpinachDb(list) {
  if (!Array.isArray(list)) return null;
  const match = list.find(
    (item) =>
      item?.name === DB_NAME &&
      ((typeof item?.uuid === 'string' && item.uuid.trim()) ||
        (typeof item?.id === 'string' && item.id.trim()))
  );
  if (!match) return null;
  return (match.uuid || match.id).trim();
}

export async function resolveDeployTarget({ env, fetchImpl = fetch }) {
  const token = env.CLOUDFLARE_API_TOKEN?.trim();
  if (!token) {
    throw new Error('CLOUDFLARE_API_TOKEN is required.');
  }

  let accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim() || '';
  let databaseId = env.D1_DATABASE_ID?.trim() || '';

  if (!accountId) {
    const accounts = await cfApiGet(token, '/accounts?per_page=50', fetchImpl);
    if (!Array.isArray(accounts) || accounts.length === 0) {
      throw new Error(
        'No Cloudflare accounts were returned for this token. Ensure Account Settings: Read permission is granted, or set CLOUDFLARE_ACCOUNT_ID.'
      );
    }
    if (accounts.length === 1 && typeof accounts[0]?.id === 'string' && accounts[0].id.trim()) {
      accountId = accounts[0].id.trim();
    } else {
      const matches = [];
      for (const acc of accounts) {
        if (typeof acc?.id !== 'string' || !acc.id.trim()) continue;
        const candidateId = acc.id.trim();
        const dbs = await cfApiGet(
          token,
          `/accounts/${encodeURIComponent(candidateId)}/d1/database`,
          fetchImpl
        );
        const foundDbId = findSpinachDb(dbs);
        if (foundDbId) {
          matches.push({ accountId: candidateId, databaseId: foundDbId });
        }
      }
      if (matches.length === 1) {
        accountId = matches[0].accountId;
        if (!databaseId) {
          databaseId = matches[0].databaseId;
        }
      } else {
        throw new Error(
          matches.length === 0
            ? `Could not uniquely identify which Cloudflare account owns D1 database "${DB_NAME}". Set CLOUDFLARE_ACCOUNT_ID explicitly.`
            : `Multiple Cloudflare accounts contain a D1 database named "${DB_NAME}". Set CLOUDFLARE_ACCOUNT_ID explicitly.`
        );
      }
    }
  }

  if (!databaseId) {
    const dbs = await cfApiGet(
      token,
      `/accounts/${encodeURIComponent(accountId)}/d1/database`,
      fetchImpl
    );
    const foundDbId = findSpinachDb(dbs);
    if (!foundDbId) {
      throw new Error(
        `D1 database "${DB_NAME}" was not found in the target account. Ensure D1: Edit permission is granted, or set D1_DATABASE_ID.`
      );
    }
    databaseId = foundDbId;
  }

  let domain = '';
  const rawDomain = env.BOARD_DOMAIN?.trim();
  if (rawDomain) {
    const normalized = normalizeDomainInput(rawDomain);
    if (!normalized) {
      throw new Error('BOARD_DOMAIN is not a valid domain name.');
    }
    domain = normalized;
  } else {
    const records = await cfApiGet(
      token,
      `/accounts/${encodeURIComponent(accountId)}/workers/domains/records?service=${encodeURIComponent(WORKER_NAME)}`,
      fetchImpl
    );
    const list = Array.isArray(records) ? records : [];
    const prodRecord = list.find(
      (r) => r?.environment === 'production' && normalizeDomainInput(r?.hostname)
    );
    const fallbackRecord = list.find((r) => normalizeDomainInput(r?.hostname));
    const chosen = prodRecord || fallbackRecord;
    const hostname = chosen ? normalizeDomainInput(chosen.hostname) : null;
    if (!hostname) {
      throw new Error(
        `Could not detect a custom domain for Worker "${WORKER_NAME}". Set the BOARD_DOMAIN secret explicitly so existing custom domains are not detached.`
      );
    }
    domain = hostname;
  }

  return { accountId, databaseId, domain };
}

function runWrangler(args, childEnv) {
  const res = spawnSync(process.execPath, [wranglerCliPath, ...args], {
    cwd: rootDir,
    stdio: 'inherit',
    env: childEnv,
  });
  if (res.error) {
    throw res.error;
  }
  return res.status ?? 1;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }

  const skipIfNoToken = args.includes('--skip-if-no-token');
  const dryRun = args.includes('--dry-run');

  if (!process.env.CLOUDFLARE_API_TOKEN?.trim()) {
    if (skipIfNoToken) {
      console.log('CLOUDFLARE_API_TOKEN is not set; skipping deploy.');
      return;
    }
    throw new Error('CLOUDFLARE_API_TOKEN is required.');
  }

  if (!fs.existsSync(wranglerExamplePath)) {
    throw new Error('wrangler.example.jsonc was not found.');
  }
  if (!fs.existsSync(wranglerCliPath)) {
    throw new Error('node_modules/wrangler was not found. Run npm ci first.');
  }

  const { accountId, databaseId, domain } = await resolveDeployTarget({ env: process.env });

  if (process.env.GITHUB_ACTIONS === 'true') {
    for (const value of collectSensitiveMasks({ accountId, databaseId, domain })) {
      console.log(`::add-mask::${value}`);
    }
  }

  const template = fs.readFileSync(wranglerExamplePath, 'utf8');
  const configText = updateWranglerConfig(template, { databaseId, domain });
  fs.writeFileSync(ciConfigPath, configText, 'utf8');

  const childEnv = {
    ...process.env,
    CLOUDFLARE_ACCOUNT_ID: accountId,
    WRANGLER_SEND_METRICS: 'false',
  };

  try {
    if (!dryRun) {
      console.log('Applying remote D1 migrations...');
      const migrateStatus = runWrangler(
        ['d1', 'migrations', 'apply', DB_NAME, '--remote', '-y', '-c', 'wrangler.ci.jsonc'],
        childEnv
      );
      if (migrateStatus !== 0) {
        process.exit(1);
      }
    }

    console.log(dryRun ? 'Running wrangler deploy --dry-run...' : 'Deploying Cloudflare Worker...');
    const deployArgs = ['deploy', '-c', 'wrangler.ci.jsonc', ...(dryRun ? ['--dry-run'] : [])];
    const deployStatus = runWrangler(deployArgs, childEnv);
    if (deployStatus !== 0) {
      process.exit(1);
    }

    console.log('SpinachBoard CI deploy completed.');
  } finally {
    fs.rmSync(ciConfigPath, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
