// お試し用の仮のドライブ(実際のGoogleドライブには接続しません)
import { FOLDER_MIME } from './transfer.js';

export function createDemoDrive(seed = defaultSeed()) {
  const files = new Map();
  let counter = 0;
  files.set('root', { id: 'root', name: 'マイドライブ', mimeType: FOLDER_MIME, parents: [], modifiedTime: '2026-01-01T00:00:00Z' });

  function add(name, parentId, mimeType, modifiedTime) {
    counter += 1;
    const file = { id: `demo${counter}`, name, mimeType, parents: [parentId], modifiedTime };
    files.set(file.id, file);
    return { ...file };
  }

  (function build(nodes, parentId) {
    for (const [name, value] of nodes) {
      if (Array.isArray(value)) build(value, add(name, parentId, FOLDER_MIME, '2026-10-01T00:00:00Z').id);
      else add(name, parentId, 'application/pdf', value);
    }
  })(seed, 'root');

  // マイドライブの外にある、他の人から共有されたフォルダーの見本
  const shared = add('みんなの共有フォルダー', 'outside', FOLDER_MIME, '2026-10-01T00:00:00Z');
  files.get(shared.id).parents = [];
  files.get(shared.id).shared = true;
  const notice = add('町内会のお知らせ.pdf', shared.id, 'application/pdf', '2026-11-01T09:00:00Z');
  files.get(notice.id).shared = true;

  const find = (id) => {
    const file = files.get(id);
    if (!file || file.trashed) throw new Error('ファイルが見つかりません');
    return file;
  };

  return {
    demo: true,
    isLoggedIn: () => true,
    login: async () => {},
    async get(id) { return { ...find(id) }; },
    async listShared() {
      return [...files.values()].filter((f) => f.shared && !f.parents.length && !f.trashed).map((f) => ({ ...f }));
    },
    async listSharedDrives() { return []; },
    async list(folderId) {
      return [...files.values()]
        .filter((f) => !f.trashed && f.parents.includes(folderId))
        .sort((a, b) => (b.mimeType === FOLDER_MIME) - (a.mimeType === FOLDER_MIME)
          || a.name.localeCompare(b.name, 'ja', { numeric: true }))
        .map((f) => ({ ...f }));
    },
    async copy(file, parentId, name) {
      return add(name, parentId, find(file.id).mimeType, file.modifiedTime);
    },
    async move(file, fromId, toId, name) {
      const target = find(file.id);
      target.parents = [toId];
      target.name = name;
      return { ...target };
    },
    async createFolder(name, parentId) {
      return add(name, parentId, FOLDER_MIME, new Date().toISOString());
    },
    async trash(id) { find(id).trashed = true; },
  };
}

function defaultSeed() {
  const oldDate = '2026-03-01T09:00:00Z';
  const newDate = '2026-11-20T09:00:00Z';
  return [
    ['A(コピー元)', [
      ['旅行の写真', [['京都.pdf', newDate], ['奈良.pdf', oldDate]]],
      ['料理レシピ', [['カレー.pdf', oldDate]]],
      ['説明書.pdf', newDate],
      ['家計簿.pdf', oldDate],
      ['とても長い名前の会議資料2026年度版.pdf', newDate],
    ]],
    ['B(コピー先)', [
      ['旅行の写真', [['京都.pdf', oldDate]]],
      ['説明書.pdf', oldDate],
      ['家計簿.pdf', newDate],
    ]],
  ];
}
