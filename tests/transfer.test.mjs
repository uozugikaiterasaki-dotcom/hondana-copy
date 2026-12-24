// 実行方法: node --test tests/transfer.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoDrive } from '../js/demo.js';
import { viewKind, decodeText } from '../js/viewer.js';
import { transfer, checkDestination, numberedName, FOLDER_MIME } from '../js/transfer.js';

const OLD = '2026-01-01T00:00:00Z';
const NEW = '2026-06-01T00:00:00Z';

async function setup(a, b) {
  const api = createDemoDrive([['A', a], ['B', b]]);
  const [src, dst] = await api.list('root');
  return { api, src, dst };
}

async function tree(api, id) {
  const out = {};
  for (const f of await api.list(id)) {
    const key = f.name in out ? `${f.name} (重複)` : f.name;
    out[key] = f.mimeType === FOLDER_MIME ? await tree(api, f.id) : f.modifiedTime;
  }
  return out;
}

async function go({ api, src, dst }, mode, policy, extra = {}) {
  return transfer(api, { items: await api.list(src.id), srcFolderId: src.id, dstFolderId: dst.id, mode, policy, ...extra });
}

test('同名がなければコピーし、コピー元は残る', async () => {
  const env = await setup([['a.txt', NEW]], []);
  const r = await go(env, 'copy', 'skip');
  assert.equal(r.done, 1);
  assert.deepEqual(await tree(env.api, env.dst.id), { 'a.txt': NEW });
  assert.deepEqual(await tree(env.api, env.src.id), { 'a.txt': NEW });
});

test('1. スキップ: コピー先は変わらず、移動でもコピー元に残る', async () => {
  const env = await setup([['a.txt', NEW]], [['a.txt', OLD]]);
  const r = await go(env, 'move', 'skip');
  assert.equal(r.skipped, 1);
  assert.deepEqual(await tree(env.api, env.dst.id), { 'a.txt': OLD });
  assert.deepEqual(await tree(env.api, env.src.id), { 'a.txt': NEW });
});

test('2. 上書き', async () => {
  const env = await setup([['a.txt', OLD]], [['a.txt', NEW]]);
  const r = await go(env, 'copy', 'overwrite');
  assert.equal(r.overwritten, 1);
  assert.deepEqual(await tree(env.api, env.dst.id), { 'a.txt': OLD });
});

test('3. 連番: 使われている番号は飛ばす', async () => {
  const env = await setup([['a.txt', NEW]], [['a.txt', OLD], ['a_1.txt', OLD]]);
  const r = await go(env, 'copy', 'rename');
  assert.equal(r.renamed, 1);
  assert.deepEqual(Object.keys(await tree(env.api, env.dst.id)).sort(), ['a.txt', 'a_1.txt', 'a_2.txt']);
});

test('4. 新しい日付ならコピー、同じか過去ならスキップ', async () => {
  const env = await setup(
    [['new.txt', NEW], ['old.txt', OLD], ['same.txt', NEW], ['near.txt', '2026-06-01T00:00:01Z']],
    [['new.txt', OLD], ['old.txt', NEW], ['same.txt', NEW], ['near.txt', NEW]],
  );
  const r = await go(env, 'copy', 'newer');
  assert.equal(r.overwritten, 1);
  assert.equal(r.skipped, 3);
  assert.deepEqual(await tree(env.api, env.dst.id), { 'near.txt': NEW, 'new.txt': NEW, 'old.txt': NEW, 'same.txt': NEW });
});

test('フォルダーのコピー: 同名フォルダーは中身を統合する', async () => {
  const env = await setup([['f', [['x', NEW], ['sub', [['y', NEW]]]]]], [['f', [['x', OLD], ['z', OLD]]]]);
  await go(env, 'copy', 'skip');
  assert.deepEqual(await tree(env.api, env.dst.id), { f: { sub: { y: NEW }, x: OLD, z: OLD } });
});

test('フォルダーの移動: 空になった元は消え、残りがあれば残る', async () => {
  const env = await setup(
    [['all', [['x', NEW]]], ['part', [['x', NEW], ['y', NEW]]], ['whole', [['x', NEW]]]],
    [['all', []], ['part', [['x', OLD]]]],
  );
  await go(env, 'move', 'skip');
  assert.deepEqual(await tree(env.api, env.src.id), { part: { x: NEW } });
  assert.deepEqual(await tree(env.api, env.dst.id), { all: { x: NEW }, part: { x: OLD, y: NEW }, whole: { x: NEW } });
});

test('コピー元に同名が2つあっても、今回コピーしたものは上書きしない', async () => {
  const env = await setup([['a.txt', NEW], ['a.txt', OLD]], []);
  await go(env, 'move', 'overwrite');
  assert.deepEqual(Object.keys(await tree(env.api, env.dst.id)).sort(), ['a.txt', 'a_1.txt']);
});

test('コピーに失敗した場合、古いファイルは残る', async () => {
  const env = await setup([['a.txt', NEW]], [['a.txt', OLD]]);
  env.api.copy = async () => { throw new Error('失敗'); };
  const r = await go(env, 'copy', 'overwrite');
  assert.equal(r.errors.length, 1);
  assert.deepEqual(await tree(env.api, env.dst.id), { 'a.txt': OLD });
});

test('中止できる', async () => {
  const env = await setup([['a', NEW], ['b', NEW]], []);
  let n = 0;
  const r = await go(env, 'copy', 'skip', { isCancelled: () => n++ > 0 });
  assert.equal(r.cancelled, true);
  assert.equal(r.done, 1);
});

test('同じ場所や、選んだフォルダーの中へは実行できない', async () => {
  const env = await setup([['f', [['sub', []]]]], []);
  const items = await env.api.list(env.src.id);
  const [sub] = await env.api.list(items[0].id);
  const check = (dstFolderId) => checkDestination(env.api, { items, srcFolderId: env.src.id, dstFolderId });
  assert.ok(await check(env.src.id));
  assert.ok(await check(items[0].id));
  assert.ok(await check(sub.id));
  assert.equal(await check(env.dst.id), null);
});

test('共有アイテムの一覧から、フォルダーごとマイドライブの直下へコピー', async () => {
  const api = createDemoDrive([]);
  const items = await api.listShared();
  const options = { items, srcFolderId: null, dstFolderId: 'root' };
  assert.equal(await checkDestination(api, options), null);
  const r = await transfer(api, { ...options, mode: 'copy', policy: 'skip' });
  assert.equal(r.errors.length, 0);
  assert.deepEqual(await tree(api, 'root'), { 'みんなの共有フォルダー': { '町内会のお知らせ.pdf': '2026-11-01T09:00:00Z' } });
});

test('フォルダーのショートカットは、コピーではリンク先の中身をコピーする', async () => {
  const env = await setup([], []);
  const real = await env.api.createFolder('本体', 'root');
  const [sharedFolder] = await env.api.listShared();
  const [sample] = await env.api.list(sharedFolder.id);
  await env.api.copy({ ...sample, modifiedTime: NEW }, real.id, 'x');
  const shortcut = { id: 's', name: 'リンク', mimeType: 'application/vnd.google-apps.shortcut', shortcutDetails: { targetId: real.id, targetMimeType: FOLDER_MIME } };
  await transfer(env.api, { items: [shortcut], srcFolderId: env.src.id, dstFolderId: env.dst.id, mode: 'copy', policy: 'skip' });
  assert.deepEqual(await tree(env.api, env.dst.id), { 'リンク': { x: NEW } });
});

test('表示できる種類と、日本語テキストの読み取り', () => {
  assert.equal(viewKind({ name: 'a.pdf', mimeType: 'application/pdf' }), 'pdf');
  assert.equal(viewKind({ name: 'a.jpg', mimeType: 'image/jpeg' }), 'image');
  assert.equal(viewKind({ name: 'a.csv', mimeType: 'application/octet-stream' }), 'text');
  assert.equal(viewKind({ name: 'a', mimeType: 'application/vnd.google-apps.document' }), null);
  assert.equal(viewKind({ name: 'a.zip', mimeType: 'application/zip' }), null);
  assert.equal(viewKind({ name: 'a.docx', mimeType: 'application/octet-stream' }), 'word');
  assert.equal(viewKind({ name: 'a.doc', mimeType: 'application/msword' }), null);
  assert.equal(decodeText(new TextEncoder().encode('日本')), '日本');
  assert.equal(decodeText(new Uint8Array([0x93, 0xfa, 0x96, 0x7b])), '日本');
});

test('連番の付け方', () => {
  assert.equal(numberedName({ name: '写真.jpg', mimeType: 'image/jpeg' }, new Set()), '写真_1.jpg');
  assert.equal(numberedName({ name: 'v1.2の資料', mimeType: 'application/vnd.google-apps.document' }, new Set()), 'v1.2の資料_1');
  assert.equal(numberedName({ name: '.env', mimeType: 'text/plain' }, new Set()), '.env_1');
});
