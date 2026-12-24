// コピー・移動の処理(画面とは切り離してあります)
export const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const isFolder = (f) => f.mimeType === FOLDER_MIME;
export const isFolderShortcut = (f) => f.shortcutDetails?.targetMimeType === FOLDER_MIME;

// 「新しければコピー」で、この差以内は同じ日時とみなす
export const TIME_TOLERANCE_MS = 2000;

export class CancelledError extends Error {
  constructor() {
    super('中止しました');
    this.name = 'CancelledError';
  }
}

/** 名前の末尾(拡張子の前)に連番を付けて、重ならない名前を返す */
export function numberedName(file, takenNames) {
  const name = file.name;
  const isGoogleDoc = (file.mimeType || '').startsWith('application/vnd.google-apps.');
  const dot = isGoogleDoc || isFolder(file) ? -1 : name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let n = 1;
  let candidate;
  do {
    candidate = `${base}_${n}${ext}`;
    n += 1;
  } while (takenNames.has(candidate));
  return candidate;
}

/** 同名ファイルがある場合にどうするか */
export function decide(source, target, policy) {
  if (policy === 'skip') return 'skip';
  if (policy === 'overwrite') return 'overwrite';
  if (policy === 'rename') return 'rename';
  if (policy === 'newer') {
    const diff = Date.parse(source.modifiedTime) - Date.parse(target.modifiedTime);
    return diff > TIME_TOLERANCE_MS ? 'overwrite' : 'skip';
  }
  throw new Error(`不明な指定です: ${policy}`);
}

/** コピー先が、コピー元と同じ場所や、選んだフォルダーの中にないか確認する */
export async function checkDestination(api, { items, srcFolderId, dstFolderId }) {
  const realId = async (id) => (await api.get(id)).id;
  // srcFolderId がないのは「共有アイテム」の一覧から選んだ場合
  const src = srcFolderId ? await realId(srcFolderId) : null;
  const dst = await realId(dstFolderId);
  if (src === dst) return 'AとBが同じフォルダーです。別のフォルダーを開いてください。';
  const selected = new Set([
    ...items.filter(isFolder).map((f) => f.id),
    ...items.filter(isFolderShortcut).map((f) => f.shortcutDetails.targetId),
  ]);
  const seen = new Set();
  const queue = [dst];
  while (queue.length) {
    const id = queue.shift();
    if (selected.has(id)) return '選んだフォルダーの中へは、コピーや移動ができません。';
    if (seen.has(id)) continue;
    seen.add(id);
    const info = await api.get(id);
    queue.push(...(info.parents || []));
  }
  return null;
}

/**
 * items(A側で選んだもの)を dstFolderId へコピーまたは移動する。
 * mode: 'copy' | 'move'
 * policy: 'skip' | 'overwrite' | 'rename' | 'newer'
 */
export async function transfer(api, options) {
  const { items, srcFolderId, dstFolderId, mode, policy } = options;
  const onProgress = options.onProgress || (() => {});
  const isCancelled = options.isCancelled || (() => false);
  const result = { done: 0, overwritten: 0, renamed: 0, skipped: 0, errors: [], cancelled: false };
  const listings = new Map();
  // 今回の処理で作ったもの。これは上書きしない(コピー元に同名が複数ある場合の保護)
  const createdNow = new Set();

  async function childrenOf(folderId) {
    if (!listings.has(folderId)) listings.set(folderId, await api.list(folderId));
    return listings.get(folderId);
  }

  function checkCancel() {
    if (isCancelled()) throw new CancelledError();
  }

  async function processFile(file, fromId, toId, path) {
    const children = await childrenOf(toId);
    const sameName = children
      .filter((c) => !isFolder(c) && c.name === file.name)
      .sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime));
    const target = sameName[0];
    if (target && target.id === file.id) {
      result.skipped += 1;
      return;
    }
    let action = 'create';
    if (target) {
      action = decide(file, target, policy);
      if (action === 'overwrite' && createdNow.has(target.id)) action = 'rename';
    }
    if (action === 'skip') {
      result.skipped += 1;
      return;
    }
    const name = action === 'rename'
      ? numberedName(file, new Set(children.map((c) => c.name)))
      : file.name;

    const made = mode === 'move'
      ? await api.move(file, fromId, toId, name)
      : await api.copy(file, toId, name);
    createdNow.add(made.id);
    children.push(made);

    if (action === 'overwrite') {
      // 新しい方ができてから、古い方をごみ箱へ移す
      try {
        await api.trash(target.id);
        children.splice(children.indexOf(target), 1);
        result.overwritten += 1;
      } catch (e) {
        result.errors.push({ path, message: `新しいファイルは作れましたが、古いファイルをごみ箱へ移せませんでした(${e.message})` });
      }
    } else if (action === 'rename') {
      result.renamed += 1;
    }
    result.done += 1;
  }

  async function processFolder(folder, fromId, toId, path) {
    const children = await childrenOf(toId);
    let target = children.find((c) => isFolder(c) && c.name === folder.name && c.id !== folder.id);

    if (!target && mode === 'move') {
      // 同名がなければ、フォルダーごと移動できる
      const moved = await api.move(folder, fromId, toId, folder.name);
      createdNow.add(moved.id);
      children.push(moved);
      result.done += 1;
      return;
    }
    const inner = await api.list(folder.id);
    if (!target) {
      target = await api.createFolder(folder.name, toId);
      createdNow.add(target.id);
      listings.set(target.id, []);
      children.push(target);
    }
    for (const child of inner) {
      await processItem(child, folder.id, target.id, `${path}/${child.name}`);
    }
    // 移動で中身が空になった元フォルダーは、ごみ箱へ移す
    if (mode === 'move' && (await api.list(folder.id)).length === 0) {
      await api.trash(folder.id);
    }
  }

  async function processItem(item, fromId, toId, path) {
    checkCancel();
    onProgress({ path, result });
    try {
      if (isFolder(item)) await processFolder(item, fromId, toId, path);
      else await processFile(item, fromId, toId, path);
    } catch (e) {
      if (e.name === 'CancelledError' || e.name === 'AuthError') throw e;
      result.errors.push({ path, message: e.message });
    }
  }

  try {
    for (let item of items) {
      // コピーで選んだフォルダーのショートカットは、リンク先の中身をコピーする。
      // 中にあるショートカットはたどらない(同じ場所を延々とたどらないため)
      if (mode === 'copy' && isFolderShortcut(item)) {
        item = { id: item.shortcutDetails.targetId, name: item.name, mimeType: FOLDER_MIME };
      }
      await processItem(item, srcFolderId, dstFolderId, item.name);
    }
  } catch (e) {
    if (e.name === 'CancelledError') result.cancelled = true;
    else if (e.name === 'AuthError') result.errors.push({ path: '', message: e.message });
    else throw e;
  }
  return result;
}
