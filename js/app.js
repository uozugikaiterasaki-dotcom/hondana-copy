// 画面の処理
import { DriveClient, AuthError } from './drive.js';
import { createDemoDrive } from './demo.js';
import { openViewer } from './viewer.js';
import { transfer, checkDestination, isFolder, isFolderShortcut, FOLDER_MIME } from './transfer.js';

const STORE_KEY = 'hondana.settings';
// クライアントIDは公開されても問題ない値(登録した公開元でしか使えない)
const DEFAULT_CLIENT_ID = '729940906689-ab8raop1se0j1eg8t0ekhv6p9vp5qu9c.apps.googleusercontent.com';
const POLICY_LABELS = {
  skip: 'スキップする',
  overwrite: '上書きする(古い方はごみ箱へ)',
  rename: '連番を付けてコピーする',
  newer: 'コピー元が新しい場合だけ上書きする',
};

const $ = (id) => document.getElementById(id);

/** 要素を作る(名前などは必ず文字として入れる) */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}
const button = (text, onClick, className = '') => el('button', { type: 'button', textContent: text, onclick: onClick, className });

/** 貼り付け時に付きやすい http:// や末尾の / を取り除く。空なら初期値を使う */
function cleanClientId(value) {
  return (value || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '') || DEFAULT_CLIENT_ID;
}
const clientId = () => cleanClientId(settings.clientId);

function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY)) || {};
  } catch {
    return {};
  }
}

let demo = new URLSearchParams(location.search).has('demo');
let settings = loadSettings();
let api = null;
let busy = false;

const panes = {
  A: { key: 'A', title: 'A コピー元', root: null, stack: [], items: [], selected: new Set(), ticket: 0, error: '' },
  B: { key: 'B', title: 'B コピー先', root: null, stack: [], items: [], selected: new Set(), ticket: 0, error: '' },
};

function saveSettings() {
  if (!demo) localStorage.setItem(STORE_KEY, JSON.stringify(settings));
}

/* ---------- ダイアログ ---------- */

function showDialog(dialog, title, body, buttons) {
  dialog.replaceChildren(el('h2', { textContent: title }), ...body, el('div', { className: 'buttons' }, ...buttons));
  if (!dialog.open) dialog.showModal();
}

function alertDialog(title, message) {
  const d = $('dialog');
  showDialog(d, title, [el('p', { textContent: message })], [button('閉じる', () => d.close(), 'primary')]);
}

function confirmDialog(title, lines, okText) {
  const d = $('dialog');
  return new Promise((resolve) => {
    let answer = false;
    d.addEventListener('close', () => resolve(answer), { once: true });
    showDialog(d, title, lines.map((t) => el('p', { textContent: t })), [
      button('やめる', () => d.close()),
      button(okText, () => { answer = true; d.close(); }, 'primary'),
    ]);
  });
}

/** 処理の途中でログインが切れた場合 */
let reauthPromise = null;
function askReauth() {
  reauthPromise ||= new Promise((resolve, reject) => {
    const d = $('authDialog');
    const message = el('p', { textContent: '続けるには、もう一度ログインしてください。' });
    const finish = (fn, value) => {
      reauthPromise = null;
      d.close();
      fn(value);
    };
    d.oncancel = (e) => e.preventDefault();
    showDialog(d, 'ログインの更新', [message], [
      button('中止する', () => finish(reject, new AuthError('ログインしなかったため中止しました'))),
      button('ログイン', () => {
        api.login().then(() => finish(resolve)).catch((e) => { message.textContent = e.message; });
      }, 'primary'),
    ]);
  });
  return reauthPromise;
}

/* ---------- 接続 ---------- */

function createApi() {
  if (demo) return createDemoDrive();
  return new DriveClient(clientId(), askReauth);
}

async function ensureLogin() {
  if (!api) throw new Error('クライアントIDを入力してください。');
  // 処理の途中で切れにくいように、残り5分を切ったら取り直す
  if (!api.isLoggedIn(5 * 60_000)) await api.login();
}

/* ---------- 本棚 ---------- */

const currentFolder = (pane) => pane.stack[pane.stack.length - 1];

// マイドライブより上の「場所」
const TOP = { place: 'top', name: '場所を選ぶ' };
const MY_DRIVE = { id: 'root', name: 'マイドライブ' };
const SHARED = { place: 'shared', name: '共有アイテム' };
const DRIVES = { place: 'drives', name: '共有ドライブ' };

async function listFolder(folder) {
  if (folder.place === 'top') {
    return [MY_DRIVE, SHARED, DRIVES].map((to) => ({ id: `place:${to.name}`, name: to.name, mimeType: FOLDER_MIME, to }));
  }
  if (folder.place === 'shared') return api.listShared();
  if (folder.place === 'drives') return (await api.listSharedDrives()).map((d) => ({ ...d, mimeType: FOLDER_MIME, isDrive: true }));
  return api.list(folder.id);
}

/** 1つ上の階層。これ以上ない場合は null */
async function parentOf(pane, folder) {
  const isA = pane.key === 'A';
  if (folder.place === 'top') return null;
  if (folder.place) return TOP;
  if (folder.id === 'root') return isA ? TOP : null;
  const rootId = (await api.get('root')).id;
  if (folder.id === rootId) return isA ? TOP : null;
  const info = await api.get(folder.id);
  if (info.driveId && info.driveId === info.id) return isA ? DRIVES : MY_DRIVE;
  const parentId = info.parents?.[0];
  if (parentId === rootId) return MY_DRIVE;
  if (parentId) {
    try {
      const parent = await api.get(parentId);
      return { id: parent.id, name: parent.name };
    } catch (e) {
      // 共有されていない上の階層は見られない
      if (e.name === 'AuthError') throw e;
    }
  }
  return isA ? SHARED : MY_DRIVE;
}

const atTop = (pane) => {
  if (pane.stack.length > 1) return false;
  const folder = currentFolder(pane);
  return pane.key === 'A' ? folder.place === 'top' : folder.id === 'root';
};

async function goUp(pane) {
  if (pane.loading) return;
  try {
    await ensureLogin();
    if (pane.stack.length > 1) {
      pane.stack.pop();
    } else {
      const parent = await parentOf(pane, currentFolder(pane));
      if (!parent) return;
      pane.stack = [parent];
    }
  } catch (e) {
    alertDialog('上の階層へ移動できません', e.message);
    return;
  }
  loadPane(pane);
}

async function goDown(pane, item) {
  try {
    await ensureLogin();
  } catch (e) {
    alertDialog('ログインできません', e.message);
    return;
  }
  const to = item.to
    || { id: isFolderShortcut(item) ? item.shortcutDetails.targetId : item.id, name: item.name };
  pane.stack.push(to);
  loadPane(pane);
}

async function loadPane(pane) {
  const ticket = ++pane.ticket;
  pane.items = [];
  pane.selected.clear();
  pane.error = '';
  pane.loading = true;
  renderPane(pane);
  try {
    const items = await listFolder(currentFolder(pane));
    if (ticket !== pane.ticket) return;
    pane.items = items;
  } catch (e) {
    if (ticket !== pane.ticket) return;
    pane.error = e.message;
  }
  pane.loading = false;
  renderPane(pane);
}

function renderPane(pane) {
  const container = $(`pane${pane.key}`);
  const up = button('↑ 上へ', () => goUp(pane));
  up.disabled = atTop(pane);

  const head = el('div', { className: 'pane-head' },
    el('span', { className: 'tag', textContent: pane.title }),
    up,
    el('span', { className: 'path' }, el('bdi', { textContent: pane.stack.map((f) => f.name).join(' › ') })),
    canSelect(pane) ? button('全選択', () => toggleAll(pane)) : null,
    button('更新', () => refresh(pane)));

  const shelf = el('div', { className: 'shelf' });
  if (pane.loading) shelf.append(el('div', { className: 'message', textContent: '読み込み中…' }));
  else if (pane.error) shelf.append(el('div', { className: 'message', textContent: pane.error }));
  else if (!pane.items.length) shelf.append(el('div', { className: 'message', textContent: '中身はありません' }));
  else shelf.append(...pane.items.map((item) => renderItem(pane, item)));

  const scroll = container.querySelector('.shelf')?.scrollTop || 0;
  container.replaceChildren(head, shelf);
  shelf.scrollTop = scroll;
  updateActions();
}

function kindOf(file) {
  const type = file.mimeType || '';
  if (type === 'application/pdf') return ['pdf', 'PDF'];
  if (type.startsWith('image/')) return ['image', '画像'];
  if (type.startsWith('video/')) return ['video', '動画'];
  if (type.startsWith('audio/')) return ['audio', '音声'];
  if (/google-apps\.document|wordprocessing|msword/.test(type)) return ['doc', '文書'];
  if (/spreadsheet|ms-excel/.test(type)) return ['sheet', '表'];
  if (/presentation|ms-powerpoint/.test(type)) return ['slide', 'スライド'];
  const ext = file.name.includes('.') ? file.name.split('.').pop().slice(0, 4).toUpperCase() : '';
  return ['other', ext || 'ファイル'];
}

function renderItem(pane, item) {
  let cover;
  const folderLike = isFolder(item) || isFolderShortcut(item);
  if (folderLike) {
    cover = el('span', { className: 'spines' }, el('i'), el('i'), el('i'), el('i'));
  } else {
    const [kind, label] = kindOf(item);
    cover = el('span', { className: `book ${kind}`, textContent: label });
    if (item.thumbnailLink) {
      const img = el('img', { alt: '', loading: 'lazy', referrerPolicy: 'no-referrer', src: item.thumbnailLink });
      img.onerror = () => img.remove();
      cover.append(img);
    }
  }

  const node = el('div', { className: folderLike ? 'item folder' : 'item' });
  const selectable = canSelect(pane);
  const open = el('button', { type: 'button', className: 'open', title: item.name },
    el('span', { className: 'cover' }, cover),
    el('span', { className: 'name', textContent: item.name }));
  // フォルダーは開く。ファイルは、A側は1回押すと選び、2回続けて押すと中身を表示する
  let lastTap = 0;
  open.onclick = () => {
    if (folderLike) {
      goDown(pane, item);
      return;
    }
    const now = Date.now();
    const double = now - lastTap < 500;
    lastTap = double ? 0 : now;
    // 2回目でもう一度切り替わるので、選択は元のままになる
    if (selectable) toggle(pane, item, node);
    if (double) view(item);
  };
  node.append(open);

  if (selectable) {
    const check = button('✓', () => toggle(pane, item, node), 'check');
    check.setAttribute('aria-label', `${item.name}を選ぶ`);
    node.append(check);
    node.classList.toggle('selected', pane.selected.has(item.id));
  }
  return node;
}

async function view(item) {
  try {
    await ensureLogin();
  } catch (e) {
    alertDialog('ログインできません', e.message);
    return;
  }
  openViewer(api, item);
}

// 「場所を選ぶ」と共有ドライブの一覧では、選択できない
const canSelect = (pane) => pane.key === 'A' && !['top', 'drives'].includes(currentFolder(pane).place);

function toggle(pane, item, node) {
  if (pane.selected.has(item.id)) pane.selected.delete(item.id);
  else pane.selected.add(item.id);
  node.classList.toggle('selected', pane.selected.has(item.id));
  updateActions();
}

function toggleAll(pane) {
  const all = pane.selected.size === pane.items.length;
  pane.selected = new Set(all ? [] : pane.items.map((f) => f.id));
  renderPane(pane);
}

async function refresh(pane) {
  try {
    await ensureLogin();
  } catch (e) {
    alertDialog('ログインできません', e.message);
    return;
  }
  loadPane(pane);
}

function updateActions() {
  const count = panes.A.selected.size;
  $('selectionCount').textContent = count ? `${count}件を選択中` : 'Aで選んでください';
  const ready = count > 0 && !panes.B.loading && !panes.B.error && !busy;
  $('copyButton').disabled = !ready;
  // 「共有アイテム」の直下にあるものは、移動できない(コピーのみ)
  $('moveButton').disabled = !ready || !!panes.A.stack.at(-1)?.place;
}

/* ---------- コピー・移動 ---------- */

async function run(mode) {
  if (busy) return;
  const { A, B } = panes;
  const items = A.items.filter((f) => A.selected.has(f.id));
  if (!items.length) return;
  const src = currentFolder(A);
  const dst = currentFolder(B);
  const policy = $('policy').value;
  const verb = mode === 'move' ? '移動' : 'コピー';

  busy = true;
  updateActions();
  try {
    await ensureLogin();
    const srcId = src.place ? null : src.id;
    const problem = await checkDestination(api, { items, srcFolderId: srcId, dstFolderId: dst.id });
    if (problem) {
      alertDialog(`${verb}できません`, problem);
      return;
    }
    const lines = [
      `「${src.name}」の${items.length}件を「${dst.name}」へ${verb}します。`,
      `同じ名前のファイル: ${POLICY_LABELS[policy]}`,
    ];
    let fromShared = false;
    if (mode === 'move') {
      const info = await api.get(src.id);
      fromShared = !!(info.shared || info.driveId || items.some((f) => f.shared));
    }
    if (fromShared) {
      lines.push('注意: 共有フォルダーから移動すると、共有している他の人の画面からもなくなります。');
    }
    const ok = await confirmDialog(`${verb}の確認`, lines, `${verb}する`);
    if (!ok) return;
    await execute({ items, srcFolderId: srcId, dstFolderId: dst.id, mode, policy }, verb);
    await Promise.all([loadPane(A), loadPane(B)]);
  } catch (e) {
    alertDialog('エラー', e.message);
  } finally {
    busy = false;
    updateActions();
  }
}

async function execute(job, verb) {
  const d = $('dialog');
  let cancelled = false;
  const status = el('p', { textContent: '準備中…' });
  const stop = button('中止', () => {
    cancelled = true;
    stop.disabled = true;
    stop.textContent = '中止しています…';
  });
  d.oncancel = (e) => e.preventDefault();
  showDialog(d, `${verb}しています`, [status, el('p', { textContent: '終わるまで、この画面を開いたままにしてください。' })], [stop]);

  const warn = (e) => e.preventDefault();
  window.addEventListener('beforeunload', warn);
  let lock = null;
  try {
    lock = await navigator.wakeLock?.request('screen').catch(() => null);
    const result = await transfer(api, {
      ...job,
      isCancelled: () => cancelled,
      onProgress: ({ path }) => { status.textContent = path; },
    });
    const lines = [
      `${verb}した数: ${result.done}(うち上書き ${result.overwritten}、連番 ${result.renamed})`,
      `スキップ: ${result.skipped}`,
    ];
    if (result.cancelled) lines.unshift('途中で中止しました。');
    const body = lines.map((t) => el('p', { textContent: t }));
    if (result.errors.length) {
      body.push(el('p', { textContent: `できなかったもの: ${result.errors.length}件` }));
      body.push(el('ul', {}, ...result.errors.map((x) => el('li', { textContent: `${x.path} ${x.message}` }))));
    }
    showDialog(d, result.cancelled ? '中止しました' : `${verb}が終わりました`, body, [button('閉じる', () => d.close(), 'primary')]);
  } finally {
    d.oncancel = null;
    window.removeEventListener('beforeunload', warn);
    lock?.release().catch(() => {});
  }
}

/* ---------- 設定画面 ---------- */

function renderSettings() {
  $('clientId').value = clientId();
  $('clientId').disabled = demo;
  $('loginButton').disabled = demo;
  const loggedIn = !!api?.isLoggedIn();
  $('loginState').textContent = demo ? 'お試しモードではログインは不要です' : loggedIn ? 'ログイン済み' : '未ログイン';
  $('nameA').textContent = settings.A?.name || '未選択';
  $('nameB').textContent = settings.B?.name || '未選択';
  $('demoButton').textContent = demo ? 'お試しを終了' : 'ログインせずに試す';
  $('doneButton').disabled = !(settings.A && settings.B);
}

function openSettings() {
  $('mainView').hidden = true;
  $('actionBar').hidden = true;
  $('settingsButton').hidden = true;
  $('settingsView').hidden = false;
  renderSettings();
}

function applyClientId() {
  const value = cleanClientId($('clientId').value);
  $('clientId').value = value;
  if (demo || value === clientId()) return;
  settings.clientId = value;
  saveSettings();
  api = createApi();
}

async function chooseFolder(key) {
  applyClientId();
  try {
    await ensureLogin();
  } catch (e) {
    alertDialog('ログインできません', e.message);
    return;
  }
  renderSettings();
  const d = $('dialog');
  // Aは、最初に「どこから選ぶか」を表示する。コピー先のBはマイドライブのみ
  const stack = [key === 'A' ? TOP : MY_DRIVE];
  let ticket = 0;

  const pathName = () => stack.filter((f) => f.place !== 'top').map((f) => f.name).join(' › ');

  const childFolders = async (folder) => (await listFolder(folder)).filter(isFolder);

  async function show() {
    const mine = ++ticket;
    const folder = stack[stack.length - 1];
    const list = el('div', { className: 'folders' }, el('p', { textContent: '読み込み中…' }));
    const up = button('← 戻る', () => { stack.pop(); show(); });
    up.disabled = stack.length <= 1;
    const decideButton = button('この場所に決める', () => {
      settings[key] = folder.place ? { place: folder.place, name: folder.name } : { id: folder.id, name: pathName() };
      saveSettings();
      d.close();
      renderSettings();
    }, 'primary');
    // 「場所を選ぶ」と共有ドライブの一覧そのものは選べない
    decideButton.disabled = folder.place === 'top' || folder.place === 'drives';
    showDialog(d, `${key}のフォルダーを選ぶ`, [
      el('p', { textContent: `今の場所: ${pathName() || folder.name}` }),
      list,
    ], [up, button('やめる', () => d.close()), decideButton]);
    try {
      const folders = await childFolders(folder);
      if (mine !== ticket) return;
      const rows = folders.length
        ? folders.map((f) => button(`📁 ${f.name}`, () => { stack.push(f.to || { id: f.id, name: f.name }); show(); }))
        : [el('p', { textContent: 'この中にフォルダーはありません' })];
      if (folder.place === 'shared') {
        // 一番上(ルート)を、一覧の先頭に表示する
        rows.unshift(button('⭐ 共有アイテム(一番上)をコピー元にする', () => decideButton.click(), 'primary'));
      }
      list.replaceChildren(...rows);
    } catch (e) {
      if (mine === ticket) list.replaceChildren(el('p', { textContent: e.message }));
    }
  }
  show();
}

async function openShelves() {
  $('settingsView').hidden = true;
  $('mainView').hidden = false;
  $('actionBar').hidden = false;
  $('settingsButton').hidden = false;
  for (const pane of Object.values(panes)) {
    const root = settings[pane.key];
    pane.stack = [root.place === 'shared' ? SHARED : { id: root.id, name: root.name.split(' › ').pop() }];
  }
  if (api.isLoggedIn()) {
    await Promise.all([loadPane(panes.A), loadPane(panes.B)]);
    return;
  }
  // ログインはボタン操作が必要
  for (const pane of Object.values(panes)) {
    pane.items = [];
    pane.selected.clear();
    pane.loading = false;
    pane.error = '上の「更新」を押して、ログインしてください';
    renderPane(pane);
  }
}

async function setDemo(value) {
  demo = value;
  settings = demo ? {} : loadSettings();
  api = createApi();
  $('demoBadge').hidden = !demo;
  if (demo) {
    const folders = await api.list('root');
    settings.A = { id: folders[0].id, name: folders[0].name };
    settings.B = { id: folders[1].id, name: folders[1].name };
    openShelves();
  } else {
    openSettings();
  }
}

/* ---------- 開始 ---------- */

$('settingsButton').onclick = openSettings;
$('clientId').onchange = () => { applyClientId(); renderSettings(); };
$('loginButton').onclick = async () => {
  applyClientId();
  try {
    if (!api) throw new Error('クライアントIDを入力してください。');
    await api.login();
  } catch (e) {
    alertDialog('ログインできません', e.message);
  }
  renderSettings();
};
$('chooseA').onclick = () => chooseFolder('A');
$('chooseB').onclick = () => chooseFolder('B');
$('demoButton').onclick = () => setDemo(!demo);
$('doneButton').onclick = openShelves;
$('copyButton').onclick = () => run('copy');
$('moveButton').onclick = () => run('move');
$('policy').value = settings.policy || 'newer';
$('policy').onchange = () => { settings.policy = $('policy').value; saveSettings(); };

if (demo) {
  setDemo(true);
} else {
  api = createApi();
  if (settings.A && settings.B) openShelves();
  else openSettings();
}
