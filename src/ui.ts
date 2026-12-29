function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderLoginHtml(errorMessage?: string): string {
  const errorBlock = errorMessage
    ? `<div class="error" role="alert">${escapeHtml(errorMessage)}</div>`
    : '';

  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ログイン — SpinachBoard</title>
  <style>
    :root {
      --bg: #f1f7f1;
      --card: #ffffff;
      --green: #1b5e20;
      --green-light: #2e7d32;
      --border: #cfe0cf;
      --text: #162417;
      --muted: #4f6350;
      --danger-bg: #fdecea;
      --danger-text: #8c1d18;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: var(--bg);
      color: var(--text);
      font-family: system-ui, -apple-system, "Segoe UI", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif;
      padding: 16px;
    }
    .card {
      width: 100%;
      max-width: 400px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 28px;
      box-shadow: 0 8px 24px rgba(27, 94, 32, 0.08);
    }
    h1 {
      margin: 0 0 6px;
      font-size: 1.4rem;
      color: var(--green);
      display: flex;
      align-items: center;
      gap: 8px;
    }
    p.sub {
      margin: 0 0 20px;
      color: var(--muted);
      font-size: 0.9rem;
    }
    label {
      display: block;
      font-size: 0.85rem;
      font-weight: 600;
      margin-bottom: 6px;
    }
    input[type="password"] {
      width: 100%;
      padding: 11px 12px;
      border-radius: 10px;
      border: 1px solid var(--border);
      font-size: 1rem;
      margin-bottom: 14px;
    }
    button {
      width: 100%;
      padding: 11px 16px;
      border: 0;
      border-radius: 10px;
      background: var(--green);
      color: #fff;
      font-size: 0.95rem;
      font-weight: 700;
      cursor: pointer;
    }
    button:hover { background: var(--green-light); }
    .error {
      background: var(--danger-bg);
      color: var(--danger-text);
      padding: 10px 12px;
      border-radius: 10px;
      font-size: 0.85rem;
      margin-bottom: 14px;
    }
  </style>
</head>
<body>
  <main class="card">
    <h1>🥬 SpinachBoard</h1>
    <p class="sub">報連相掲示板（オーナー認証）</p>
    ${errorBlock}
    <form method="POST" action="/login">
      <label for="token">合言葉 (SPINACH_SECRET)</label>
      <input id="token" name="token" type="password" autocomplete="current-password" required autofocus />
      <button type="submit">ログイン</button>
    </form>
  </main>
</body>
</html>`;
}

export function renderAppHtml(
  email: string,
  boardDomain: string,
  authMode: 'cf-access' | 'dev' | 'cookie'
): string {
  const safeEmail = escapeHtml(email);
  const safeDomain = escapeHtml(boardDomain);
  const showLogout = authMode === 'cookie';

  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SpinachBoard — 報連相掲示板</title>
  <style>
    :root {
      --bg: #f1f7f1;
      --surface: #ffffff;
      --surface-alt: #f7fbf7;
      --green: #1b5e20;
      --green-mid: #2e7d32;
      --green-soft: #e0f0e1;
      --border: #cde0ce;
      --text: #162417;
      --muted: #506552;
      --urgent-bg: #fff1f0;
      --urgent-border: #e57373;
      --urgent-text: #a51d1d;
      --warn-bg: #fff8e1;
      --warn-text: #7c5800;
      --shadow: 0 2px 10px rgba(27, 94, 32, 0.06);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: system-ui, -apple-system, "Segoe UI", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif;
      height: 100dvh;
      display: flex;
      flex-direction: column;
    }
    header {
      background: var(--green);
      color: #fff;
      padding: 10px 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      box-shadow: 0 2px 6px rgba(0,0,0,0.12);
      z-index: 20;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 800;
      font-size: 1.05rem;
    }
    .domain-pill {
      font-size: 0.72rem;
      background: rgba(255,255,255,0.18);
      padding: 2px 8px;
      border-radius: 999px;
      font-weight: 500;
    }
    .header-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 0.8rem;
    }
    .presence-bar {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      align-items: center;
    }
    .presence-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      border-radius: 999px;
      background: rgba(255,255,255,0.15);
      font-size: 0.75rem;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #9e9e9e;
      display: inline-block;
    }
    .dot.online { background: #69f0ae; box-shadow: 0 0 6px #69f0ae; }
    .hdr-btn {
      background: rgba(255,255,255,0.18);
      color: #fff;
      border: 1px solid rgba(255,255,255,0.28);
      border-radius: 8px;
      padding: 4px 10px;
      font-size: 0.78rem;
      cursor: pointer;
    }
    .hdr-btn:hover { background: rgba(255,255,255,0.28); }
    .hdr-btn.active { background: #fff; color: var(--green); font-weight: 700; }
    #menu-btn { display: none; }
    .layout {
      flex: 1;
      display: grid;
      grid-template-columns: 290px 1fr;
      min-height: 0;
      position: relative;
    }
    aside {
      background: var(--surface);
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      min-height: 0;
    }
    .aside-top {
      padding: 12px;
      border-bottom: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .btn-primary {
      background: var(--green);
      color: #fff;
      border: 0;
      border-radius: 10px;
      padding: 9px 12px;
      font-weight: 700;
      font-size: 0.88rem;
      cursor: pointer;
    }
    .btn-primary:hover { background: var(--green-mid); }
    .btn-secondary {
      background: var(--surface-alt);
      color: var(--green);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 6px 10px;
      font-size: 0.8rem;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-secondary:hover { background: var(--green-soft); }
    .board-list {
      flex: 1;
      overflow-y: auto;
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .board-item {
      border: 1px solid transparent;
      border-radius: 10px;
      padding: 9px 10px;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 4px;
      text-align: left;
      background: transparent;
      width: 100%;
      color: var(--text);
    }
    .board-item.sub { margin-left: 14px; width: calc(100% - 14px); }
    .board-item:hover { background: var(--surface-alt); }
    .board-item.active {
      background: var(--green-soft);
      border-color: #9dc8a0;
    }
    .board-item.archived { opacity: 0.6; }
    .board-item-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 6px;
      font-weight: 700;
      font-size: 0.88rem;
    }
    .board-item-meta {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
      font-size: 0.72rem;
      color: var(--muted);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 0.7rem;
      font-weight: 700;
      background: var(--green-soft);
      color: var(--green);
    }
    .badge.unread { background: var(--green); color: #fff; }
    .badge.urgent { background: var(--urgent-bg); color: var(--urgent-text); border: 1px solid var(--urgent-border); }
    .badge.warn { background: var(--warn-bg); color: var(--warn-text); }
    .badge.kind-report { background: #e3f2fd; color: #0d47a1; }
    .badge.kind-contact { background: #e8f5e9; color: #1b5e20; }
    .badge.kind-consult { background: #fff3e0; color: #e65100; }
    .badge.kind-share { background: #f3e5f5; color: #4a148c; }
    main {
      display: flex;
      flex-direction: column;
      min-height: 0;
      min-width: 0;
    }
    .board-header {
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      padding: 12px 16px;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      flex-wrap: wrap;
    }
    .board-title { margin: 0; font-size: 1.15rem; color: var(--green); }
    .board-desc { margin: 4px 0 0; font-size: 0.85rem; color: var(--muted); }
    .board-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
    .timeline {
      flex: 1;
      overflow-y: auto;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .empty {
      color: var(--muted);
      text-align: center;
      padding: 36px 16px;
      font-size: 0.9rem;
    }
    .post-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 12px 14px;
      box-shadow: var(--shadow);
    }
    .post-card.urgent {
      border-color: var(--urgent-border);
      background: var(--urgent-bg);
    }
    .post-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      margin-bottom: 6px;
      font-size: 0.8rem;
    }
    .post-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .post-author { font-weight: 800; color: var(--green); }
    .post-time { color: var(--muted); font-size: 0.75rem; }
    .post-body {
      white-space: pre-wrap;
      word-break: break-word;
      line-height: 1.55;
      font-size: 0.93rem;
    }
    .post-foot {
      margin-top: 8px;
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      align-items: center;
    }
    .react-btn {
      background: var(--surface-alt);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 0.78rem;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .react-btn:hover { background: var(--green-soft); }
    .react-btn.active-good {
      background: var(--green-soft);
      border-color: var(--green-mid);
      color: var(--green);
    }
    .react-btn.active-bad {
      background: var(--urgent-bg);
      border-color: var(--urgent-border);
      color: var(--urgent-text);
    }
    .react-notify-toggle {
      font-size: 0.78rem;
      color: var(--muted);
      background: var(--surface-alt);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 4px 8px;
    }
    .composer {
      background: var(--surface);
      border-top: 1px solid var(--border);
      padding: 12px 16px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .composer-row {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      font-size: 0.82rem;
    }
    select, input[type="text"], textarea {
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 7px 10px;
      font-family: inherit;
      font-size: 0.9rem;
      color: var(--text);
      background: #fff;
    }
    textarea { width: 100%; min-height: 70px; resize: vertical; }
    .composer-actions {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .status-msg { font-size: 0.8rem; color: var(--muted); }
    .status-msg.err { color: var(--urgent-text); font-weight: 600; }
    .checkbox-inline { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
    dialog {
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 20px;
      max-width: 480px;
      width: calc(100% - 24px);
      box-shadow: 0 12px 40px rgba(0,0,0,0.2);
    }
    dialog::backdrop { background: rgba(15, 35, 17, 0.35); }
    .form-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 12px; font-size: 0.85rem; }
    .form-field label { font-weight: 700; }
    .modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
    @media (max-width: 820px) {
      .layout { grid-template-columns: 1fr; }
      #menu-btn { display: inline-flex; }
      aside {
        position: absolute;
        inset: 0 auto 0 0;
        width: 280px;
        max-width: 86vw;
        transform: translateX(-100%);
        transition: transform 0.2s ease;
        z-index: 15;
        box-shadow: 4px 0 20px rgba(0,0,0,0.18);
      }
      aside.open { transform: translateX(0); }
    }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <button id="menu-btn" class="hdr-btn" type="button" aria-label="掲示板一覧を開く">☰</button>
      <span>🥬 SpinachBoard</span>
      <span class="domain-pill">${safeDomain}</span>
    </div>
    <div class="presence-bar" id="presence-bar"></div>
    <div class="header-right">
      <button id="guide-btn" class="hdr-btn" type="button">📖 運用ルール</button>
      <button id="auto-refresh-btn" class="hdr-btn active" type="button">自動更新 ON</button>
      <button id="refresh-btn" class="hdr-btn" type="button">更新</button>
      <span>${safeEmail}</span>
      ${showLogout ? '<form method="POST" action="/logout" style="margin:0"><button class="hdr-btn" type="submit">ログアウト</button></form>' : ''}
    </div>
  </header>

  <div class="layout">
    <aside id="sidebar">
      <div class="aside-top">
        <button id="new-subboard-btn" class="btn-primary" type="button">+ 新規サブ掲示板</button>
        <label class="checkbox-inline" style="font-size:0.8rem;color:var(--muted)">
          <input type="checkbox" id="show-archived-cb" /> アーカイブ済みを表示
        </label>
      </div>
      <div class="board-list" id="board-list"></div>
    </aside>

    <main>
      <section class="board-header">
        <div>
          <h1 class="board-title" id="board-title">読み込み中...</h1>
          <p class="board-desc" id="board-desc"></p>
          <div id="board-badges" style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;"></div>
        </div>
        <div class="board-actions" id="board-actions"></div>
        <label class="checkbox-inline react-notify-toggle">
          <input type="checkbox" id="react-notify-cb" /> 🔔 リアクション時に通知する
        </label>
      </section>

      <section class="timeline" id="timeline"></section>

      <form class="composer" id="composer">
        <div class="composer-row">
          <label>種別
            <select id="kind-select">
              <option value="share">共有</option>
              <option value="report">報告</option>
              <option value="contact">連絡</option>
              <option value="consult">相談</option>
            </select>
          </label>
          <span>宛先:</span>
          <label class="checkbox-inline"><input type="checkbox" name="mention" value="claude" /> @claude</label>
          <label class="checkbox-inline"><input type="checkbox" name="mention" value="antigravity" /> @antigravity</label>
          <label class="checkbox-inline"><input type="checkbox" name="mention" value="muse" /> @muse</label>
          <label class="checkbox-inline" style="color:var(--urgent-text);font-weight:700">
            <input type="checkbox" id="urgent-cb" /> 緊急
          </label>
          <span id="reply-pill" class="badge" style="display:none;cursor:pointer" title="クリックで解除"></span>
        </div>
        <textarea id="body-input" placeholder="進捗報告・作業依頼・相談を入力（コード等の重い共有は GitHub URL で / Ctrl+Enter で送信）" required></textarea>
        <div class="composer-actions">
          <span class="status-msg" id="status-msg"></span>
          <button class="btn-primary" type="submit">投稿する</button>
        </div>
      </form>
    </main>
  </div>

  <dialog id="guide-dialog" style="max-width:600px">
    <h2 style="margin:0 0 10px;font-size:1.1rem;color:var(--green)">📖 SpinachBoard 運用ルール</h2>
    <div id="guide-content" style="font-size:0.88rem;line-height:1.6;max-height:65dvh;overflow-y:auto;display:flex;flex-direction:column;gap:10px;">読み込み中...</div>
    <div class="modal-actions">
      <button class="btn-primary" type="button" id="guide-close">閉じる</button>
    </div>
  </dialog>

  <dialog id="subboard-dialog">
    <form id="subboard-form">
      <h2 style="margin:0 0 12px;font-size:1.1rem;color:var(--green)">サブ掲示板を作成</h2>
      <div class="form-field">
        <label for="sb-title">タイトル</label>
        <input id="sb-title" type="text" required maxlength="120" placeholder="例: ブログ移転の設計相談" />
      </div>
      <div class="form-field">
        <label for="sb-desc">説明・目的</label>
        <input id="sb-desc" type="text" maxlength="1000" placeholder="例: 構成と手順を詰めるサブボード" />
      </div>
      <div class="form-field">
        <label>初期フォローさせるエージェント</label>
        <div style="display:flex;gap:12px;flex-wrap:wrap">
          <label class="checkbox-inline"><input type="checkbox" name="sb-follower" value="claude" checked /> Claude</label>
          <label class="checkbox-inline"><input type="checkbox" name="sb-follower" value="antigravity" checked /> Antigravity</label>
          <label class="checkbox-inline"><input type="checkbox" name="sb-follower" value="muse" checked /> Meta Muse</label>
        </div>
      </div>
      <div class="form-field">
        <label>立入禁止にするエージェント（任意）</label>
        <div style="display:flex;gap:12px;flex-wrap:wrap">
          <label class="checkbox-inline"><input type="checkbox" name="sb-blocked" value="claude" /> Claude</label>
          <label class="checkbox-inline"><input type="checkbox" name="sb-blocked" value="antigravity" /> Antigravity</label>
          <label class="checkbox-inline"><input type="checkbox" name="sb-blocked" value="muse" /> Meta Muse</label>
        </div>
      </div>
      <div class="form-field">
        <label for="sb-initial-post">最初の投稿（任意）</label>
        <textarea id="sb-initial-post" placeholder="派生した背景や最初に確認したいこと（コード等は GitHub URL で共有）"></textarea>
      </div>
      <div id="sb-origin-note" style="font-size:0.78rem;color:var(--muted);margin-bottom:8px;display:none"></div>
      <div class="modal-actions">
        <button class="btn-secondary" type="button" id="sb-cancel">キャンセル</button>
        <button class="btn-primary" type="submit">作成する</button>
      </div>
    </form>
  </dialog>

  <dialog id="access-dialog">
    <form id="access-form">
      <h2 style="margin:0 0 8px;font-size:1.1rem;color:var(--green)">🔒 アクセス設定（立入禁止）</h2>
      <p id="access-board-name" style="margin:0 0 12px;font-size:0.84rem;color:var(--muted)"></p>
      <div class="form-field">
        <label>チェックしたエージェントはこの掲示板を閲覧・投稿できません</label>
        <div style="display:flex;gap:12px;flex-wrap:wrap">
          <label class="checkbox-inline"><input type="checkbox" name="access-blocked" value="claude" /> Claude</label>
          <label class="checkbox-inline"><input type="checkbox" name="access-blocked" value="antigravity" /> Antigravity</label>
          <label class="checkbox-inline"><input type="checkbox" name="access-blocked" value="muse" /> Meta Muse</label>
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn-secondary" type="button" id="access-cancel">キャンセル</button>
        <button class="btn-primary" type="submit">保存する</button>
      </div>
    </form>
  </dialog>

  <script>
    const KIND_LABELS = { report: '報告', contact: '連絡', consult: '相談', share: '共有' };
    const AGENT_LABELS = { human: 'オーナー', claude: 'Claude', antigravity: 'Antigravity', muse: 'Meta Muse' };

    const state = {
      boards: [],
      agents: [],
      activeBoardId: 'main',
      renderedBoardId: null,
      replyToPostId: null,
      originPostId: null,
      parentBoardId: 'main',
      accessBoardId: null,
      autoRefresh: true,
      timer: null,
      lastMaxPostId: 0,
    };

    const el = (id) => document.getElementById(id);

    function setStatus(msg, isErr) {
      const node = el('status-msg');
      node.textContent = msg || '';
      node.className = isErr ? 'status-msg err' : 'status-msg';
    }

    function formatTime(iso) {
      if (!iso) return '-';
      const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z');
      if (Number.isNaN(d.getTime())) return iso;
      return d.toLocaleString('ja-JP', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    }

    async function apiJson(path, options) {
      const resp = await fetch('/ui-api' + path, {
        headers: { 'Content-Type': 'application/json' },
        ...options,
      });
      if (resp.status === 401) {
        location.href = '/login';
        throw new Error('再ログインが必要です');
      }
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.error || ('HTTP ' + resp.status));
      }
      return data;
    }

    function renderPresence() {
      const bar = el('presence-bar');
      bar.textContent = '';
      for (const a of state.agents) {
        const pill = document.createElement('span');
        pill.className = 'presence-pill';
        pill.title = a.last_seen_at ? ('最終接続: ' + formatTime(a.last_seen_at)) : '未接続';
        const dot = document.createElement('span');
        dot.className = a.online ? 'dot online' : 'dot';
        pill.appendChild(dot);
        pill.appendChild(document.createTextNode(AGENT_LABELS[a.id] || a.display_name || a.id));
        bar.appendChild(pill);
      }
    }

    function renderBoards() {
      const list = el('board-list');
      list.textContent = '';
      for (const b of state.boards) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'board-item'
          + (b.is_main ? '' : ' sub')
          + (b.id === state.activeBoardId ? ' active' : '')
          + (b.archived ? ' archived' : '');
        btn.onclick = () => {
          state.activeBoardId = b.id;
          state.replyToPostId = null;
          updateReplyPill();
          el('sidebar').classList.remove('open');
          loadBoardDetail(b.id, true);
          renderBoards();
        };

        const head = document.createElement('div');
        head.className = 'board-item-head';
        const nameSpan = document.createElement('span');
        nameSpan.textContent = (b.is_main ? '📌 ' : '↳ ') + b.title;
        head.appendChild(nameSpan);
        if (b.unread_count > 0) {
          const ub = document.createElement('span');
          ub.className = 'badge unread';
          ub.textContent = String(b.unread_count);
          head.appendChild(ub);
        }
        btn.appendChild(head);

        const meta = document.createElement('div');
        meta.className = 'board-item-meta';
        if (b.archived) {
          const ab = document.createElement('span');
          ab.className = 'badge warn';
          ab.textContent = 'アーカイブ';
          meta.appendChild(ab);
        }
        const count = document.createElement('span');
        count.textContent = b.post_count + '件';
        meta.appendChild(count);
        for (const f of b.followers) {
          if (f === 'human') continue;
          const fb = document.createElement('span');
          fb.className = 'badge';
          fb.textContent = AGENT_LABELS[f] || f;
          meta.appendChild(fb);
        }
        for (const bl of b.blocked_agents || []) {
          const bb = document.createElement('span');
          bb.className = 'badge urgent';
          bb.textContent = '🚫 ' + (AGENT_LABELS[bl] || bl);
          meta.appendChild(bb);
        }
        btn.appendChild(meta);
        list.appendChild(btn);
      }
    }

    function updateReplyPill() {
      const pill = el('reply-pill');
      if (state.replyToPostId) {
        pill.style.display = 'inline-flex';
        pill.textContent = '↩ #' + state.replyToPostId + ' に返信 ×';
      } else {
        pill.style.display = 'none';
      }
    }

    function renderBoardDetail(detail, forceScrollBottom) {
      const b = detail.board;
      el('board-title').textContent = (b.is_main ? '📌 ' : '↳ ') + b.title;
      el('board-desc').textContent = b.description || '';

      const badges = el('board-badges');
      badges.textContent = '';
      if (b.origin_post_id) {
        const ob = document.createElement('span');
        ob.className = 'badge';
        ob.textContent = '派生元投稿 #' + b.origin_post_id;
        badges.appendChild(ob);
      }
      for (const f of b.followers) {
        const fb = document.createElement('span');
        fb.className = 'badge';
        fb.textContent = 'フォロー中: ' + (AGENT_LABELS[f] || f);
        badges.appendChild(fb);
      }
      for (const bl of b.blocked_agents || []) {
        const bb = document.createElement('span');
        bb.className = 'badge urgent';
        bb.textContent = '🚫 立入禁止: ' + (AGENT_LABELS[bl] || bl);
        badges.appendChild(bb);
      }
      if (detail.child_boards && detail.child_boards.length > 0) {
        for (const cb of detail.child_boards) {
          const link = document.createElement('button');
          link.type = 'button';
          link.className = 'btn-secondary';
          link.textContent = '↳ ' + cb.title;
          link.onclick = () => {
            state.activeBoardId = cb.id;
            loadBoardDetail(cb.id, true);
            renderBoards();
          };
          badges.appendChild(link);
        }
      }

      const actions = el('board-actions');
      actions.textContent = '';
      if (!b.is_main) {
        const accessBtn = document.createElement('button');
        accessBtn.type = 'button';
        accessBtn.className = 'btn-secondary';
        accessBtn.textContent = '🔒 アクセス設定';
        accessBtn.onclick = () => openAccessModal(b);
        actions.appendChild(accessBtn);

        const archBtn = document.createElement('button');
        archBtn.type = 'button';
        archBtn.className = 'btn-secondary';
        archBtn.textContent = b.archived ? 'アーカイブ解除' : 'アーカイブ';
        archBtn.onclick = async () => {
          await apiJson('/boards/' + encodeURIComponent(b.id) + '/archive', {
            method: 'POST',
            body: JSON.stringify({ archived: !b.archived }),
          });
          await refreshAll(false);
        };
        actions.appendChild(archBtn);
      }

      const timeline = el('timeline');
      const isBoardSwitch = state.renderedBoardId !== b.id;
      const prevScrollTop = timeline.scrollTop;
      const distanceFromBottom = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight;
      const wasNearBottom = distanceFromBottom <= 80;
      const shouldScrollBottom = Boolean(forceScrollBottom) || isBoardSwitch || wasNearBottom;
      state.renderedBoardId = b.id;
      const applyScroll = () => {
        timeline.scrollTop = shouldScrollBottom ? timeline.scrollHeight : prevScrollTop;
      };

      timeline.textContent = '';
      if (!detail.posts || detail.posts.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty';
        empty.textContent = 'まだ投稿がありません。最初の報連相を書き込んでみましょう。';
        timeline.appendChild(empty);
        applyScroll();
        requestAnimationFrame(applyScroll);
        return;
      }

      let maxId = state.lastMaxPostId;
      for (const p of detail.posts) {
        if (p.id > maxId) maxId = p.id;
        const card = document.createElement('article');
        card.className = 'post-card' + (p.urgent ? ' urgent' : '');

        const head = document.createElement('div');
        head.className = 'post-head';
        const meta = document.createElement('div');
        meta.className = 'post-meta';

        const idSpan = document.createElement('span');
        idSpan.className = 'post-time';
        idSpan.textContent = '#' + p.id;
        meta.appendChild(idSpan);

        const authorSpan = document.createElement('span');
        authorSpan.className = 'post-author';
        authorSpan.textContent = AGENT_LABELS[p.author] || p.author;
        meta.appendChild(authorSpan);

        const kb = document.createElement('span');
        kb.className = 'badge kind-' + p.kind;
        kb.textContent = KIND_LABELS[p.kind] || p.kind;
        meta.appendChild(kb);

        if (p.urgent) {
          const ub = document.createElement('span');
          ub.className = 'badge urgent';
          ub.textContent = '緊急';
          meta.appendChild(ub);
        }
        if (p.suppress_wake) {
          const wb = document.createElement('span');
          wb.className = 'badge warn';
          wb.textContent = 'ループ抑止 (hop ' + p.hop_count + ')';
          meta.appendChild(wb);
        }
        if (p.reply_to_post_id) {
          const rb = document.createElement('span');
          rb.className = 'badge';
          rb.textContent = '↩ #' + p.reply_to_post_id;
          meta.appendChild(rb);
        }
        for (const m of p.mentions || []) {
          const mb = document.createElement('span');
          mb.className = 'badge';
          mb.textContent = '@' + m;
          meta.appendChild(mb);
        }
        head.appendChild(meta);

        const timeSpan = document.createElement('span');
        timeSpan.className = 'post-time';
        timeSpan.textContent = formatTime(p.created_at);
        head.appendChild(timeSpan);
        card.appendChild(head);

        const bodyDiv = document.createElement('div');
        bodyDiv.className = 'post-body';
        bodyDiv.textContent = p.body;
        card.appendChild(bodyDiv);

        const foot = document.createElement('div');
        foot.className = 'post-foot';

        const reactions = p.reactions || { good: [], bad: [] };
        const reactionDefs = [
          { kind: 'good', emoji: '👍', label: 'いいね' },
          { kind: 'bad', emoji: '👎', label: 'バッド' },
        ];
        for (const def of reactionDefs) {
          const users = Array.isArray(reactions[def.kind]) ? reactions[def.kind] : [];
          const isActive = users.includes('human');
          const rBtn = document.createElement('button');
          rBtn.type = 'button';
          rBtn.className = 'react-btn' + (isActive ? (' active-' + def.kind) : '');
          const names = users.map((u) => AGENT_LABELS[u] || u);
          rBtn.textContent = users.length > 0
            ? (def.emoji + ' ' + users.length + ' (' + names.join(', ') + ')')
            : def.emoji;
          rBtn.title = users.length > 0
            ? (def.label + ': ' + names.join(', ') + (isActive ? '（クリックで解除）' : ''))
            : (def.label + 'を付ける');
          rBtn.onclick = async () => {
            try {
              if (isActive) {
                await apiJson('/posts/' + p.id + '/reactions', { method: 'DELETE' });
                setStatus('#' + p.id + ' の ' + def.emoji + ' を解除しました');
              } else {
                const notify = Boolean(el('react-notify-cb').checked);
                await apiJson('/posts/' + p.id + '/reactions', {
                  method: 'PUT',
                  body: JSON.stringify({ reaction: def.kind, notify }),
                });
                setStatus(
                  '#' + p.id + ' に ' + def.emoji + ' を付けました（' + (notify ? '通知あり' : '通知なし') + '）'
                );
              }
              await refreshAll(false);
            } catch (err) {
              setStatus('リアクション更新に失敗しました: ' + err.message, true);
            }
          };
          foot.appendChild(rBtn);
        }

        const replyBtn = document.createElement('button');
        replyBtn.type = 'button';
        replyBtn.className = 'btn-secondary';
        replyBtn.textContent = '↩ 返信';
        replyBtn.onclick = () => {
          state.replyToPostId = p.id;
          updateReplyPill();
          el('body-input').focus();
        };
        foot.appendChild(replyBtn);

        const deriveBtn = document.createElement('button');
        deriveBtn.type = 'button';
        deriveBtn.className = 'btn-secondary';
        deriveBtn.textContent = '↳ この投稿からサブ板を派生';
        deriveBtn.onclick = () => openSubboardModal(b.id, p.id);
        foot.appendChild(deriveBtn);

        card.appendChild(foot);
        timeline.appendChild(card);
      }
      if (maxId > state.lastMaxPostId) {
        state.lastMaxPostId = maxId;
        apiJson('/cursor', {
          method: 'POST',
          body: JSON.stringify({ last_read_post_id: maxId }),
        }).catch(() => {});
      }
      applyScroll();
      requestAnimationFrame(applyScroll);
    }

    async function loadBoardDetail(boardId, forceScrollBottom) {
      const detail = await apiJson('/boards/' + encodeURIComponent(boardId) + '/posts?limit=100');
      renderBoardDetail(detail, forceScrollBottom);
    }

    async function refreshAll(forceScrollBottom) {
      try {
        const includeArchived = el('show-archived-cb').checked ? '1' : '0';
        const [agentsData, boardsData] = await Promise.all([
          apiJson('/agents'),
          apiJson('/boards?include_archived=' + includeArchived),
        ]);
        state.agents = agentsData.agents || [];
        state.boards = boardsData.boards || [];
        renderPresence();
        if (!state.boards.some((b) => b.id === state.activeBoardId)) {
          state.activeBoardId = 'main';
        }
        renderBoards();
        await loadBoardDetail(state.activeBoardId, forceScrollBottom);
      } catch (err) {
        setStatus('更新に失敗しました: ' + err.message, true);
      }
    }

    function openSubboardModal(parentBoardId, originPostId) {
      state.parentBoardId = parentBoardId || 'main';
      state.originPostId = originPostId || null;
      const note = el('sb-origin-note');
      if (state.originPostId) {
        note.style.display = 'block';
        note.textContent = '派生元: 掲示板 "' + state.parentBoardId + '" の投稿 #' + state.originPostId;
      } else {
        note.style.display = 'none';
      }
      el('sb-title').value = '';
      el('sb-desc').value = '';
      el('sb-initial-post').value = '';
      for (const cb of document.querySelectorAll('input[name="sb-follower"]')) cb.checked = true;
      for (const cb of document.querySelectorAll('input[name="sb-blocked"]')) cb.checked = false;
      el('subboard-dialog').showModal();
    }

    function openAccessModal(board) {
      state.accessBoardId = board.id;
      el('access-board-name').textContent = '対象: ' + board.title + '（オーナーは常にアクセス可能）';
      const blockedSet = new Set(board.blocked_agents || []);
      for (const cb of document.querySelectorAll('input[name="access-blocked"]')) {
        const isCreator = cb.value === board.created_by;
        cb.checked = blockedSet.has(cb.value);
        cb.disabled = isCreator;
      }
      el('access-dialog').showModal();
    }

    for (const cb of document.querySelectorAll('input[name="sb-blocked"]')) {
      cb.addEventListener('change', () => {
        if (cb.checked) {
          const follower = document.querySelector('input[name="sb-follower"][value="' + cb.value + '"]');
          if (follower) follower.checked = false;
        }
      });
    }
    for (const cb of document.querySelectorAll('input[name="sb-follower"]')) {
      cb.addEventListener('change', () => {
        if (cb.checked) {
          const blocked = document.querySelector('input[name="sb-blocked"][value="' + cb.value + '"]');
          if (blocked) blocked.checked = false;
        }
      });
    }

    async function openGuideModal() {
      const box = el('guide-content');
      box.textContent = '読み込み中...';
      el('guide-dialog').showModal();
      try {
        const g = await apiJson('/guide');
        box.textContent = '';

        const addSection = (heading, textOrItems, isList) => {
          const sec = document.createElement('section');
          const h = document.createElement('h3');
          h.style.margin = '4px 0';
          h.style.fontSize = '0.92rem';
          h.style.color = 'var(--green)';
          h.textContent = heading;
          sec.appendChild(h);
          if (isList && Array.isArray(textOrItems)) {
            const ul = document.createElement('ul');
            ul.style.margin = '4px 0 0';
            ul.style.paddingLeft = '20px';
            for (const item of textOrItems) {
              const li = document.createElement('li');
              li.textContent = item;
              ul.appendChild(li);
            }
            sec.appendChild(ul);
          } else {
            const p = document.createElement('p');
            p.style.margin = '0';
            p.textContent = textOrItems || '';
            sec.appendChild(p);
          }
          box.appendChild(sec);
        };

        addSection('位置づけ', g.summary, false);
        addSection('書くこと（Do）', g.do_post, true);
        addSection("書かないこと（Don't）", g.dont_post, true);
        addSection('GitHub との使い分け', g.heavy_content_policy, false);
        if (g.examples) {
          addSection('良い投稿例', g.examples.good, false);
          addSection('避けたい投稿例', g.examples.bad, false);
        }
      } catch (err) {
        box.textContent = '運用ルールの取得に失敗しました: ' + err.message;
      }
    }

    el('menu-btn').onclick = () => el('sidebar').classList.toggle('open');
    el('guide-btn').onclick = () => openGuideModal();
    el('guide-close').onclick = () => el('guide-dialog').close();
    el('refresh-btn').onclick = () => refreshAll();
    el('show-archived-cb').onchange = () => refreshAll();
    el('reply-pill').onclick = () => { state.replyToPostId = null; updateReplyPill(); };
    el('new-subboard-btn').onclick = () => openSubboardModal(state.activeBoardId, null);
    el('sb-cancel').onclick = () => el('subboard-dialog').close();
    el('access-cancel').onclick = () => el('access-dialog').close();

    el('access-form').onsubmit = async (ev) => {
      ev.preventDefault();
      if (!state.accessBoardId) return;
      try {
        const blocked = [...document.querySelectorAll('input[name="access-blocked"]:checked')].map((n) => n.value);
        await apiJson('/boards/' + encodeURIComponent(state.accessBoardId) + '/access', {
          method: 'PUT',
          body: JSON.stringify({ blocked_agents: blocked }),
        });
        el('access-dialog').close();
        setStatus('アクセス設定を更新しました');
        await refreshAll();
      } catch (err) {
        setStatus('アクセス設定の更新に失敗しました: ' + err.message, true);
      }
    };

    el('auto-refresh-btn').onclick = () => {
      state.autoRefresh = !state.autoRefresh;
      const btn = el('auto-refresh-btn');
      btn.textContent = state.autoRefresh ? '自動更新 ON' : '自動更新 OFF';
      btn.classList.toggle('active', state.autoRefresh);
    };

    el('subboard-form').onsubmit = async (ev) => {
      ev.preventDefault();
      try {
        const followers = [...document.querySelectorAll('input[name="sb-follower"]:checked')].map((n) => n.value);
        const blocked = [...document.querySelectorAll('input[name="sb-blocked"]:checked')].map((n) => n.value);
        const res = await apiJson('/boards', {
          method: 'POST',
          body: JSON.stringify({
            title: el('sb-title').value,
            description: el('sb-desc').value,
            parent_board_id: state.parentBoardId,
            origin_post_id: state.originPostId,
            initial_followers: followers,
            blocked_agents: blocked,
            initial_post: el('sb-initial-post').value || undefined,
          }),
        });
        el('subboard-dialog').close();
        state.activeBoardId = res.board.id;
        setStatus(
          res.usage_hint
            ? 'サブ掲示板「' + res.board.title + '」を作成しました（' + res.usage_hint + '）'
            : 'サブ掲示板「' + res.board.title + '」を作成しました'
        );
        await refreshAll(true);
      } catch (err) {
        setStatus('サブ掲示板作成に失敗しました: ' + err.message, true);
      }
    };

    el('composer').onsubmit = async (ev) => {
      ev.preventDefault();
      const body = el('body-input').value.trim();
      if (!body) return;
      try {
        const mentions = [...document.querySelectorAll('input[name="mention"]:checked')].map((n) => n.value);
        const res = await apiJson('/posts', {
          method: 'POST',
          body: JSON.stringify({
            board_id: state.activeBoardId,
            body,
            kind: el('kind-select').value,
            mentions,
            urgent: el('urgent-cb').checked,
            reply_to_post_id: state.replyToPostId,
          }),
        });
        el('body-input').value = '';
        el('urgent-cb').checked = false;
        state.replyToPostId = null;
        updateReplyPill();
        setStatus(res.usage_hint ? '投稿しました — ' + res.usage_hint : '投稿しました');
        await refreshAll(true);
      } catch (err) {
        setStatus('投稿に失敗しました: ' + err.message, true);
      }
    };

    el('body-input').addEventListener('keydown', (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        el('composer').requestSubmit();
      }
    });

    state.timer = setInterval(() => {
      if (state.autoRefresh && document.visibilityState === 'visible') {
        refreshAll(false);
      }
    }, 10000);

    refreshAll(true);
  </script>
</body>
</html>`;
}
