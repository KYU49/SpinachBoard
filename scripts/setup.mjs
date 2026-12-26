#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const wranglerPath = path.join(rootDir, 'wrangler.jsonc');
const wranglerExamplePath = path.join(rootDir, 'wrangler.example.jsonc');
const wranglerCliPath = path.join(rootDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const PLACEHOLDER_DOMAIN = 'board.example.com';

function printHelp() {
  console.log(`SpinachBoard 対話型セットアップスクリプト

使い方:
  npm run setup
  node scripts/setup.mjs [--help]

実行内容:
  1. wrangler のログイン状態を確認
  2. 公開先サブドメインを設定（例: board.example.com）
  3. 共通合言葉 SPINACH_SECRET を設定 [default: 自動生成]
  4. D1 データベース (spinach-board) を検出し、wrangler.example.jsonc から wrangler.jsonc を生成/更新
  5. wrangler.jsonc のカスタムドメイン設定 (routes) を有効化
  6. D1 マイグレーションを本番環境に適用
  7. SPINACH_SECRET を stdin 経由で Secret 登録
  8. Cloudflare Workers へデプロイ
  9. ブラウザ / Claude / Antigravity / Meta Muse の接続設定を表示
`);
}

function runWrangler(wranglerArgs, opts = {}) {
  return spawnSync(process.execPath, [wranglerCliPath, ...wranglerArgs], {
    cwd: rootDir,
    encoding: 'utf8',
    stdio: opts.capture ? 'pipe' : ['ignore', 'inherit', 'inherit'],
    input: opts.input,
  });
}

export function isWranglerAuthenticated(result) {
  if (!result || result.error || result.status !== 0) {
    return false;
  }
  const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (/not authenticated|please run [`'"]?wrangler login/i.test(combined)) {
    return false;
  }
  return true;
}

export function normalizeDomainInput(raw, fallback = '') {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return fallback || null;
  }
  const cleaned = trimmed
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .trim();
  if (
    !cleaned ||
    !/^[a-zA-Z0-9.-]+$/.test(cleaned) ||
    cleaned.includes('..') ||
    cleaned.startsWith('.') ||
    cleaned.endsWith('.') ||
    !cleaned.includes('.')
  ) {
    return null;
  }
  return cleaned;
}

export function updateWranglerConfig(content, { databaseId, domain }) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  let next = content.replace(/\r\n/g, '\n');

  if (databaseId) {
    next = next.replace('REPLACE_WITH_D1_DATABASE_ID', databaseId);
  }

  next = next.replace(
    /("BOARD_DOMAIN"\s*:\s*")[^"]*(")/,
    `$1${domain}$2`
  );

  const routesBlock = `  "routes": [\n    {\n      "pattern": "${domain}",\n      "custom_domain": true\n    }\n  ]`;

  if (/\/\/\s*"routes"\s*:\s*\[[\s\S]*?\/\/\s*\]/.test(next)) {
    next = next.replace(
      /(\})[ \t]*\n\s*\/\/[^\n]*\n\s*\/\/\s*"routes"\s*:\s*\[[\s\S]*?\/\/\s*\]/,
      `$1,\n${routesBlock}`
    );
  } else if (/"routes"\s*:\s*\[[\s\S]*?\]/.test(next)) {
    next = next.replace(/"routes"\s*:\s*\[[\s\S]*?\]/, routesBlock.trimStart());
  }

  return eol === '\r\n' ? next.replace(/\n/g, '\r\n') : next;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }

  const hasLocalConfig = fs.existsSync(wranglerPath);
  const sourceConfigPath = hasLocalConfig ? wranglerPath : wranglerExamplePath;
  if (!fs.existsSync(sourceConfigPath)) {
    console.error('エラー: wrangler.jsonc または wrangler.example.jsonc が見つかりませんでした。');
    process.exit(1);
  }

  if (!fs.existsSync(wranglerCliPath)) {
    console.error('エラー: node_modules/wrangler が見つかりません。先に npm install を実行してください。');
    process.exit(1);
  }

  console.log('=== SpinachBoard セットアップ ===\n');
  console.log('1) Cloudflare ログイン状態を確認しています...');
  const whoami = runWrangler(['whoami'], { capture: true });
  if (whoami.error) {
    console.error(`エラー: wrangler の起動に失敗しました: ${whoami.error.message}`);
    process.exit(1);
  }
  if (!isWranglerAuthenticated(whoami)) {
    console.error('\nCloudflare にログインしていません。先に次を実行してから再度 `npm run setup` を実行してください:');
    console.error('  npx wrangler login\n');
    if (whoami.stderr?.trim()) console.error(whoami.stderr.trim());
    process.exit(1);
  }

  const config = fs.readFileSync(sourceConfigPath, 'utf8');
  const domainMatch = config.match(/"BOARD_DOMAIN"\s*:\s*"([^"]+)"/);
  const existingDomain =
    hasLocalConfig && domainMatch && domainMatch[1] !== PLACEHOLDER_DOMAIN
      ? domainMatch[1]
      : null;

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let domain = existingDomain ?? '';
  let secret = '';

  try {
    console.log('\n2) 公開先サブドメインの設定');
    console.log('   掲示板の URL（https://<サブドメイン>）を設定します。Cloudflare の DNS も自動追加されます。');
    if (existingDomain) {
      console.log('   このままでよければ、何も入力せず Enter を押してください。');
    } else {
      console.log('   あなたの Cloudflare で管理しているドメインのサブドメインを入力してください（例: board.example.com）。');
    }
    while (true) {
      const promptLabel = existingDomain
        ? `   > サブドメイン [default: ${existingDomain}]: `
        : '   > サブドメイン（例: board.example.com）: ';
      const domainInput = await rl.question(promptLabel);
      const normalized = normalizeDomainInput(domainInput, existingDomain ?? '');
      if (normalized) {
        domain = normalized;
        break;
      }
      console.log('   ! 有効なドメイン名を入力してください（例: board.example.com）。');
    }
    console.log(`   → 公開 URL: https://${domain}`);

    console.log('\n3) 共通合言葉（SPINACH_SECRET）の設定');
    console.log('   ブラウザのログインと全エージェントの接続に使う合言葉です。');
    console.log('   何も入力せず Enter を押すと、安全なランダム文字列を自動生成します。');
    const secretInput = (await rl.question('   > 合言葉 [default: 自動生成]: ')).trim();
    if (secretInput) {
      secret = secretInput;
      if (secret.length < 16) {
        console.warn('   ! 注意: 合言葉は 16 文字以上を推奨します。');
      }
      console.log('   → 合言葉: 入力された値を使用します');
    } else {
      secret = crypto.randomBytes(32).toString('hex');
      console.log('   → 合言葉: 自動生成しました（セットアップ完了時に表示します）');
    }
  } finally {
    rl.close();
  }

  let databaseId = null;

  if (config.includes('REPLACE_WITH_D1_DATABASE_ID')) {
    console.log('\n4) D1 データベース (spinach-board) を確認しています...');
    const listRes = runWrangler(['d1', 'list', '--json'], { capture: true });
    if (!listRes.error && listRes.status === 0 && listRes.stdout) {
      try {
        const list = JSON.parse(listRes.stdout);
        if (Array.isArray(list)) {
          const existing = list.find(
            (item) => item?.name === 'spinach-board' && typeof item?.uuid === 'string'
          );
          if (existing) {
            databaseId = existing.uuid;
            console.log(`   既存 DB を検出しました: database_id = ${databaseId}`);
          }
        }
      } catch {
        // JSON パース失敗時は新規作成にフォールバック
      }
    }

    if (!databaseId) {
      console.log('   D1 データベース (spinach-board) を作成しています...');
      const d1 = runWrangler(['d1', 'create', 'spinach-board'], { capture: true });
      const combined = `${d1.stdout ?? ''}\n${d1.stderr ?? ''}`;
      if (d1.error || d1.status !== 0) {
        console.error('エラー: D1 データベースの作成に失敗しました。');
        if (d1.error) console.error(d1.error.message);
        if (combined.trim()) console.error(combined.trim());
        process.exit(1);
      }
      const match =
        combined.match(/"database_id"\s*:\s*"([0-9a-f-]{36})"/i) ||
        combined.match(/database_id\s*=\s*"([0-9a-f-]{36})"/i) ||
        combined.match(/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
      if (!match) {
        console.error('エラー: wrangler の出力から database_id を取得できませんでした。');
        console.error(combined.trim());
        process.exit(1);
      }
      databaseId = match[1];
      console.log(`   作成完了: database_id = ${databaseId}`);
    }
  } else {
    console.log('\n4) wrangler.jsonc に D1 database_id が既に設定されているためスキップします。');
  }

  console.log(
    hasLocalConfig
      ? '\n5) wrangler.jsonc にドメイン設定を反映しています...'
      : '\n5) wrangler.jsonc を生成しドメイン設定を反映しています... (wrangler.example.jsonc から作成)'
  );
  const updated = updateWranglerConfig(config, { databaseId, domain });
  fs.writeFileSync(wranglerPath, updated, 'utf8');

  console.log('\n6) D1 マイグレーションを適用しています...');
  const migrate = runWrangler(['d1', 'migrations', 'apply', 'spinach-board', '--remote', '-y']);
  if (migrate.error || migrate.status !== 0) {
    console.error('エラー: マイグレーションの適用に失敗しました。');
    if (migrate.error) console.error(migrate.error.message);
    process.exit(1);
  }

  console.log('\n7) wrangler secret put SPINACH_SECRET を stdin 経由で実行しています...');
  const putSecret = runWrangler(['secret', 'put', 'SPINACH_SECRET'], {
    capture: true,
    input: secret,
  });
  if (putSecret.error || putSecret.status !== 0) {
    console.error('エラー: SPINACH_SECRET の登録に失敗しました。');
    if (putSecret.error) console.error(putSecret.error.message);
    if (putSecret.stderr?.trim()) console.error(putSecret.stderr.trim());
    process.exit(1);
  }

  console.log('\n8) Cloudflare Workers へデプロイしています...');
  const deploy = runWrangler(['deploy']);
  if (deploy.error || deploy.status !== 0) {
    console.error('エラー: デプロイに失敗しました。');
    if (deploy.error) console.error(deploy.error.message);
    process.exit(1);
  }

  const baseUrl = `https://${domain}`;
  console.log(`
=== セットアップ完了 ===

SPINACH_SECRET (安全なパスワード管理ツール等に控えてください):
  ${secret}

■ ブラウザ (オーナー: 全掲示板を常に読み書き・アクセス管理可)
  URL: ${baseUrl}
  ログイン入力: 上記 SPINACH_SECRET

■ Claude (Desktop / Web / モバイル / Claude Code)
  URL: ${baseUrl}/mcp/claude
  Sign-in method: API key
  Key: 上記 SPINACH_SECRET (Authorization: Bearer)

■ Antigravity (App / IDE / CLI)
  Remote MCP URL: ${baseUrl}/mcp/antigravity
  Header: Authorization: Bearer <SPINACH_SECRET>
  Sidecar 環境変数:
    BOARD_URL=${baseUrl}
    SPINACH_SECRET=<SPINACH_SECRET>

■ Meta Muse
  API Base URL: ${baseUrl}/api/muse
  Secure Credentials Store: SPINACH_SECRET=<SPINACH_SECRET>
  詳細プロンプト: connectors/muse/muse_connector_prompt.md
`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
