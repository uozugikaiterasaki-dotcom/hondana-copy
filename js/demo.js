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
      else add(name, parentId, typeOf(name), value);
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
    async download(id) {
      const file = find(id);
      if (file.mimeType === 'image/png') return (await fetch('icon.png')).blob();
      if (file.mimeType === 'text/plain') return new Blob([`お試し用のテキストです。\n${file.name}`], { type: 'text/plain' });
      if (file.name.endsWith('.docx')) return (await fetch('demo/sample.docx')).blob();
      return new Blob([samplePdf(3)], { type: 'application/pdf' });
    },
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

function typeOf(name) {
  if (name.endsWith('.txt')) return 'text/plain';
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  return 'application/pdf';
}

/** お試し用のPDF(指定したページ数) */
function samplePdf(count) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>'];
  const kids = Array.from({ length: count }, (_, i) => `${4 + i * 2} 0 R`).join(' ');
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${count} >>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (let i = 0; i < count; i += 1) {
    const text = `BT /F1 48 Tf 80 700 Td (Sample page ${i + 1}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  return `${pdf}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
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
      ['お知らせ.txt', newDate],
      ['議事録.docx', newDate],
      ['本棚の絵.png', newDate],
      ['とても長い名前の会議資料2026年度版.pdf', newDate],
    ]],
    ['B(コピー先)', [
      ['旅行の写真', [['京都.pdf', oldDate]]],
      ['説明書.pdf', oldDate],
      ['家計簿.pdf', newDate],
    ]],
  ];
}
