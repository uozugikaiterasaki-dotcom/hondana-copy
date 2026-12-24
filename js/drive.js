// Googleドライブへの接続(ログインとDrive API)
import { FOLDER_MIME } from './transfer.js';

const API = 'https://www.googleapis.com/drive/v3/files';
const SCOPE = 'https://www.googleapis.com/auth/drive';
const FIELDS = 'id,name,mimeType,modifiedTime,parents,thumbnailLink,shared,driveId,shortcutDetails,size';
const TOKEN_KEY = 'hondana.token';

export class AuthError extends Error {
  constructor(message = 'ログインの有効期限が切れました') {
    super(message);
    this.name = 'AuthError';
  }
}

export class DriveClient {
  /** onAuthNeeded: 再ログインが必要な時に呼ぶ。ログインできたら解決する */
  constructor(clientId, onAuthNeeded) {
    this.clientId = clientId;
    this.onAuthNeeded = onAuthNeeded;
    this.token = null;
    this.expiresAt = 0;
    try {
      const saved = JSON.parse(sessionStorage.getItem(TOKEN_KEY));
      if (saved && saved.clientId === clientId) {
        this.token = saved.token;
        this.expiresAt = saved.expiresAt;
      }
    } catch { /* 保存がなければ何もしない */ }
  }

  isLoggedIn(marginMs = 60_000) {
    return !!this.token && Date.now() + marginMs < this.expiresAt;
  }

  /** 画面のボタン操作から呼ぶこと(ポップアップが開くため) */
  login() {
    return new Promise((resolve, reject) => {
      if (!window.google?.accounts?.oauth2) {
        reject(new Error('Googleのログイン機能を読み込めていません。通信を確認して、画面を再読み込みしてください。'));
        return;
      }
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id: this.clientId,
        scope: SCOPE,
        callback: (res) => {
          if (res.error) {
            reject(new Error(`ログインできませんでした(${res.error})`));
            return;
          }
          if (!window.google.accounts.oauth2.hasGrantedAllScopes(res, SCOPE)) {
            reject(new Error('Googleドライブへのアクセスが許可されていません。もう一度ログインして、許可してください。'));
            return;
          }
          this.token = res.access_token;
          this.expiresAt = Date.now() + Number(res.expires_in) * 1000;
          sessionStorage.setItem(TOKEN_KEY, JSON.stringify({
            clientId: this.clientId, token: this.token, expiresAt: this.expiresAt,
          }));
          resolve();
        },
        error_callback: (err) => reject(new Error(`ログイン画面を開けませんでした(${err.type})`)),
      });
      client.requestAccessToken();
    });
  }

  async request(url, { method = 'GET', body, asBlob = false, retryServerError = method !== 'POST' } = {}) {
    let attempt = 0;
    for (;;) {
      if (!this.isLoggedIn(0)) await this.reauth();
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.ok) {
        if (asBlob) return res.blob();
        return res.status === 204 ? null : res.json();
      }
      if (res.status === 401) {
        this.token = null;
        sessionStorage.removeItem(TOKEN_KEY);
        await this.reauth();
        continue;
      }
      const data = await res.json().catch(() => null);
      const reason = data?.error?.errors?.[0]?.reason || '';
      // 回数制限は待ってやり直す。作成系は二重作成を避けるためサーバーエラーではやり直さない
      const limited = res.status === 429 || (res.status === 403 && /rateLimit/i.test(reason));
      if ((limited || (retryServerError && res.status >= 500)) && attempt < 5) {
        await new Promise((r) => setTimeout(r, 2 ** attempt * 1000 + Math.random() * 500));
        attempt += 1;
        continue;
      }
      throw new Error(data?.error?.message || `通信エラー(${res.status})`);
    }
  }

  async reauth() {
    if (!this.onAuthNeeded) throw new AuthError();
    await this.onAuthNeeded();
    if (!this.isLoggedIn(0)) throw new AuthError();
  }

  async list(folderId) {
    const files = [];
    let pageToken = '';
    do {
      const q = new URLSearchParams({
        q: `'${folderId.replace(/['\\]/g, '\\$&')}' in parents and trashed = false`,
        fields: `nextPageToken,incompleteSearch,files(${FIELDS})`,
        orderBy: 'folder,name_natural',
        pageSize: '1000',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      if (pageToken) q.set('pageToken', pageToken);
      const data = await this.request(`${API}?${q}`);
      files.push(...data.files);
      pageToken = data.nextPageToken || '';
    } while (pageToken);
    return files;
  }

  /** 「共有アイテム」の直下にあるフォルダーとファイル */
  async listShared() {
    const files = [];
    let pageToken = '';
    do {
      const q = new URLSearchParams({
        q: 'sharedWithMe = true and trashed = false',
        fields: `nextPageToken,files(${FIELDS})`,
        orderBy: 'folder,name_natural',
        pageSize: '1000',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      if (pageToken) q.set('pageToken', pageToken);
      const data = await this.request(`${API}?${q}`);
      files.push(...data.files);
      pageToken = data.nextPageToken || '';
    } while (pageToken);
    return files;
  }

  /** 共有ドライブ(Google Workspaceの機能) */
  async listSharedDrives() {
    const drives = [];
    let pageToken = '';
    do {
      const q = new URLSearchParams({ pageSize: '100', fields: 'nextPageToken,drives(id,name)' });
      if (pageToken) q.set('pageToken', pageToken);
      const data = await this.request(`https://www.googleapis.com/drive/v3/drives?${q}`);
      drives.push(...(data.drives || []));
      pageToken = data.nextPageToken || '';
    } while (pageToken);
    return drives;
  }

  /** 表示するために、ファイルの中身を読み込む */
  download(id) {
    return this.request(`${API}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { asBlob: true });
  }

  get(id) {
    return this.request(`${API}/${encodeURIComponent(id)}?fields=${FIELDS}&supportsAllDrives=true`);
  }

  // 更新日時を引き継ぐ(「新しければコピー」の判定に使うため)
  copy(file, parentId, name) {
    return this.request(`${API}/${encodeURIComponent(file.id)}/copy?fields=${FIELDS}&supportsAllDrives=true`, {
      method: 'POST',
      body: { name, parents: [parentId], modifiedTime: file.modifiedTime },
    });
  }

  move(file, fromId, toId, name) {
    const q = new URLSearchParams({
      addParents: toId,
      removeParents: fromId === 'root' ? (file.parents?.[0] || fromId) : fromId,
      fields: FIELDS,
      supportsAllDrives: 'true',
    });
    return this.request(`${API}/${encodeURIComponent(file.id)}?${q}`, {
      method: 'PATCH',
      body: { name, modifiedTime: file.modifiedTime },
    });
  }

  createFolder(name, parentId) {
    return this.request(`${API}?fields=${FIELDS}&supportsAllDrives=true`, {
      method: 'POST',
      body: { name, mimeType: FOLDER_MIME, parents: [parentId] },
    });
  }

  trash(id) {
    return this.request(`${API}/${encodeURIComponent(id)}?supportsAllDrives=true`, {
      method: 'PATCH',
      body: { trashed: true },
    });
  }
}
