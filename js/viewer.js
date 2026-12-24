// ファイルの中身を表示する画面(画像・PDF・テキスト・Word)
const TEXT_EXTENSIONS = /\.(txt|md|csv|tsv|log|json|xml|ini|yml|yaml)$/i;
const MAX_BYTES = 200 * 1024 * 1024;
const MAX_WORD_BYTES = 50 * 1024 * 1024;
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const DOCXLIB = new URL('../lib/docx/', import.meta.url).href;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const PDFJS = new URL('../lib/pdfjs/', import.meta.url).href;

/** 表示できる種類。表示できなければ null */
export function viewKind(file) {
  const type = file.shortcutDetails?.targetMimeType || file.mimeType || '';
  if (type.startsWith('application/vnd.google-apps.')) return null;
  if (type === 'application/pdf') return 'pdf';
  if (type.startsWith('image/')) return 'image';
  if (type === DOCX_TYPE || /\.docx$/i.test(file.name)) return 'word';
  if (type.startsWith('text/') || TEXT_EXTENSIONS.test(file.name)) return 'text';
  return null;
}

/** 日本語のテキストは UTF-8 か Shift_JIS のことが多い */
export function decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('shift_jis').decode(bytes);
  }
}

let ticket = 0;
let cleanups = [];

function release() {
  ticket += 1;
  cleanups.forEach((fn) => fn());
  cleanups = [];
}

function message(body, text) {
  const p = document.createElement('p');
  p.className = 'viewer-message';
  p.textContent = text;
  body.replaceChildren(p);
}

function showImage(body, blob) {
  const url = URL.createObjectURL(blob);
  cleanups.push(() => URL.revokeObjectURL(url));
  const img = document.createElement('img');
  img.alt = '';
  img.onerror = () => message(body, 'この画像は、このブラウザでは表示できません。');
  img.src = url;
  body.replaceChildren(img);
}

async function showText(body, blob) {
  const cut = blob.size > MAX_TEXT_BYTES;
  const pre = document.createElement('pre');
  pre.textContent = decodeText(await blob.slice(0, MAX_TEXT_BYTES).arrayBuffer())
    + (cut ? '\n\n(長いため、途中まで表示しています)' : '');
  body.replaceChildren(pre);
}

async function showPdf(body, blob, mine) {
  const pdfjs = await import(`${PDFJS}pdf.min.mjs`);
  pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS}pdf.worker.min.mjs`;
  const task = pdfjs.getDocument({
    data: await blob.arrayBuffer(),
    cMapUrl: `${PDFJS}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${PDFJS}standard_fonts/`,
    wasmUrl: `${PDFJS}wasm/`,
    iccUrl: `${PDFJS}iccs/`,
    isEvalSupported: false,
  });
  if (mine !== ticket) { task.destroy(); return; }
  cleanups.push(() => task.destroy());
  const doc = await task.promise;
  const first = (await doc.getPage(1)).getViewport({ scale: 1 });
  if (mine !== ticket) return;

  // 画面の近くのページだけを描く(iPadのメモリを節約する)
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const holder = entry.target;
      holder.visible = entry.isIntersecting;
      if (holder.visible) draw(holder);
      else if (!holder.drawing) holder.replaceChildren();
    }
  }, { root: body, rootMargin: '800px 0px' });
  cleanups.push(() => observer.disconnect());

  async function draw(holder) {
    if (holder.drawing || holder.firstChild) return;
    holder.drawing = true;
    try {
      const page = await doc.getPage(holder.page);
      const base = page.getViewport({ scale: 1 });
      holder.style.aspectRatio = `${base.width} / ${base.height}`;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: (holder.clientWidth / base.width) * ratio });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({ canvas, viewport }).promise;
      if (holder.visible && mine === ticket) holder.replaceChildren(canvas);
    } catch (e) {
      if (mine === ticket) holder.textContent = `${holder.page}ページを表示できません(${e.message})`;
    } finally {
      holder.drawing = false;
    }
  }

  const pages = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const holder = document.createElement('div');
    holder.className = 'pdf-page';
    holder.page = n;
    holder.style.aspectRatio = `${first.width} / ${first.height}`;
    pages.push(holder);
  }
  body.replaceChildren(...pages);
  pages.forEach((p) => observer.observe(p));
}

const scripts = new Map();
/** Word用の部品は、初めてWordを開く時に読み込む */
function loadScript(src) {
  if (!scripts.has(src)) {
    scripts.set(src, new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = resolve;
      script.onerror = () => {
        scripts.delete(src);
        script.remove();
        reject(new Error('表示用の部品を読み込めませんでした'));
      };
      document.head.append(script);
    }));
  }
  return scripts.get(src);
}

async function showWord(body, blob, mine) {
  await loadScript(`${DOCXLIB}jszip.min.js`);
  await loadScript(`${DOCXLIB}docx-preview.min.js`);
  const holder = document.createElement('div');
  holder.className = 'word-pages';
  const styles = document.createElement('div');
  const content = document.createElement('div');
  holder.append(styles, content);
  await window.docx.renderAsync(blob, content, styles, {
    useBase64URL: true,
    renderAltChunks: false, // 文書に埋め込まれたHTMLは表示しない(安全のため)
  });
  if (mine !== ticket) return;
  // 文書内のリンクは、Webとメール以外は無効にする
  for (const link of content.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href');
    if (/^(https?:|mailto:)/i.test(href)) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    } else if (!href.startsWith('#')) {
      link.removeAttribute('href');
    }
  }
  body.replaceChildren(holder);
  // 画面より幅が広いページは、縮小して収める
  const page = content.querySelector('section');
  if (page && page.offsetWidth > holder.clientWidth) content.style.zoom = holder.clientWidth / page.offsetWidth;
}

/** ファイルを開く。「戻る」で閉じると本棚に戻る */
export async function openViewer(api, file) {
  const dialog = document.getElementById('viewer');
  const body = document.getElementById('viewerBody');
  release();
  const mine = ticket;
  document.getElementById('viewerName').textContent = file.name;
  document.getElementById('viewerBack').onclick = () => dialog.close();
  // close の通知は遅れて届くため、次のファイルを開いた後なら何もしない
  dialog.onclose = () => {
    if (dialog.open) return;
    release();
    body.replaceChildren();
  };
  message(body, '読み込み中…');
  if (!dialog.open) dialog.showModal();
  body.scrollTop = 0;

  const kind = viewKind(file);
  if (!kind) {
    message(body, 'この種類のファイルは表示できません。表示できるのは、画像・PDF・テキスト・Word(.docx)です。');
    return;
  }
  const limit = kind === 'word' ? MAX_WORD_BYTES : MAX_BYTES;
  if (Number(file.size) > limit) {
    message(body, `ファイルが大きすぎるため、表示できません(${limit / 1024 / 1024}MBまで)。`);
    return;
  }
  try {
    const blob = await api.download(file.shortcutDetails?.targetId || file.id);
    if (mine !== ticket) return;
    if (kind === 'image') showImage(body, blob);
    else if (kind === 'text') await showText(body, blob);
    else if (kind === 'word') await showWord(body, blob, mine);
    else await showPdf(body, blob, mine);
  } catch (e) {
    if (mine === ticket) message(body, `表示できませんでした(${e.message})`);
  }
}
