// ============================================================================
// 藏笺 · 书匣（SillyTavern / TauriTavern 伴生扩展）
// 取书浮窗（角色/世界书/提示词）· User 人设面板原地增强与互通 · 纯本地酒馆瘦身清理
// ============================================================================

import { getMetaStore, saveMetaStore, sha256TextHex } from './persona-core.js';
import { initPersonaPanelEnhancer, schedulePersonaPanelRender, syncPersonaThemeSurfaces } from './persona-panel.js';
import { createCleanerController } from './cleaner.js';

const STORAGE_KEY = 'cangjian_drawer_prefs_v1';
const MOBILE_BREAKPOINT = 768;
const THEME_CYCLE = ['tavern', 'light', 'dark'];
const THEME_LABELS = { tavern: '随馆', light: '棉纸', dark: '黑卡' };
const THEME_NEXT_TITLES = {
  tavern: '当前外观：随馆（点击切换为棉纸）',
  light: '当前外观：棉纸（点击切换为黑卡）',
  dark: '当前外观：黑卡（点击切换为随馆）',
};

function isMobileViewport() {
  return window.innerWidth < MOBILE_BREAKPOINT;
}

function loadPrefs() {
  const defaults = {
    baseUrl: '',
    token: '',
    theme: 'tavern',
    themeVer: 2,
    showFab: true,
    enableCleaner: false,
    cleanerProtectFav: true,
    wbSortModes: {}, // { [wbId]: 'custom' | 'priority' }
    importedCardAvatars: {}, // { [cardId]: avatarFilename }
    fabPosDesktop: null, // { side: 'right'|'left', topRatio: 0..1 }
    fabPosMobile: null,
    winPosDesktop: null, // { left, top }
  };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaults;
    const isThemeV2 = Number(parsed.themeVer) >= 2;
    const theme = isThemeV2 && THEME_CYCLE.includes(parsed.theme) ? parsed.theme : 'tavern';
    const importedCardAvatars = {};
    if (parsed.importedCardAvatars && typeof parsed.importedCardAvatars === 'object' && !Array.isArray(parsed.importedCardAvatars)) {
      for (const [k, v] of Object.entries(parsed.importedCardAvatars)) {
        if (k && typeof v === 'string' && v.trim()) importedCardAvatars[k] = v.trim();
      }
    }
    const loaded = {
      ...defaults,
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
      token: typeof parsed.token === 'string' ? parsed.token : '',
      theme,
      themeVer: 2,
      showFab: parsed.showFab !== false,
      enableCleaner: parsed.enableCleaner === true,
      cleanerProtectFav: parsed.cleanerProtectFav !== false,
      wbSortModes:
        parsed.wbSortModes && typeof parsed.wbSortModes === 'object' && !Array.isArray(parsed.wbSortModes)
          ? parsed.wbSortModes
          : {},
      importedCardAvatars,
      fabPosDesktop: parsed.fabPosDesktop && typeof parsed.fabPosDesktop === 'object' ? parsed.fabPosDesktop : null,
      fabPosMobile: parsed.fabPosMobile && typeof parsed.fabPosMobile === 'object' ? parsed.fabPosMobile : null,
      winPosDesktop: parsed.winPosDesktop && typeof parsed.winPosDesktop === 'object' ? parsed.winPosDesktop : null,
    };
    if (!isThemeV2) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(loaded));
      } catch (_) {}
    }
    return loaded;
  } catch (_) {
    return defaults;
  }
}

const prefs = loadPrefs();

function savePrefs() {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch (_) {}
}

function normalizeBaseUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) return `http://${s}`;
  return s;
}

function sanitizeFileName(name, fallback = 'cangjian-item') {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .trim();
  return cleaned || fallback;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function copyTextSafe(text) {
  const value = String(text ?? '');
  if (!value) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch (_) {}
  const ta = document.createElement('textarea');
  ta.value = value;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;';
  document.body.appendChild(ta);
  const prevRange = document.getSelection?.()?.rangeCount ? document.getSelection().getRangeAt(0) : null;
  ta.focus();
  ta.select();
  ta.setSelectionRange(0, value.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (_) {
    ok = false;
  }
  ta.remove();
  if (prevRange) {
    try {
      const sel = document.getSelection();
      sel.removeAllRanges();
      sel.addRange(prevRange);
    } catch (_) {}
  }
  return ok;
}

function isTouchOrMobileEnv() {
  return isMobileViewport() || Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

export async function saveBlobFileSmart(blob, filename) {
  const safeName = filename || 'cangjian-file.json';
  if (isTouchOrMobileEnv() && typeof File !== 'undefined' && typeof navigator?.share === 'function') {
    try {
      const file = new File([blob], safeName, { type: blob.type || 'application/octet-stream' });
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: safeName });
        return { ok: true, mode: 'share' };
      }
    } catch (err) {
      if (err?.name === 'AbortError') {
        return { ok: false, cancelled: true, mode: 'share' };
      }
    }
  }
  triggerBlobDownload(blob, safeName);
  return { ok: true, mode: 'download' };
}

// ============================================================================
// 状态容器
// ============================================================================
const state = {
  open: false,
  tab: 'cards', // 'cards' | 'worldbooks' | 'prompts'
  loading: false,
  errorMsg: '',
  loadedOnce: false,

  searchByTab: { cards: '', worldbooks: '', prompts: '' },
  favOnlyByTab: { cards: false, worldbooks: false, prompts: false },
  tagByTab: { cards: 'all', worldbooks: 'all', prompts: 'all' },

  cards: [],
  worldbooks: [],
  worldbookDetails: new Map(), // id -> detail
  prompts: [],

  expandedWbIds: new Set(),
  expandedWbEntries: new Set(), // `${wbId}:${uid}`
  expandedPromptIds: new Set(),

  busyIds: new Set(),
  fallbackCardFiles: new Map(), // cardId -> { blob, filename }
  localCharsByNormName: new Map(), // normalizedName -> Array<{ chid, avatar, name, raw, cacheKey }>
  localAvatarMap: new Map(), // avatar -> { chid, avatar, name, raw, cacheKey }
};

const localCardSemanticCache = new Map(); // cacheKey -> semanticHash (or '' on fetch failure)
const localCardSemanticInflight = new Set();

// 鉴权缩略图内存缓存（避免令牌拼入图片地址）
const thumbCache = new Map(); // thumbPath -> objectUrl
const thumbPending = new Map(); // thumbPath -> Promise<string|null>
const thumbQueue = [];
let thumbActiveCount = 0;
let thumbObserver = null;

function clearThumbCache() {
  for (const url of thumbCache.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch (_) {}
  }
  thumbCache.clear();
  thumbPending.clear();
  thumbQueue.length = 0;
}

function pumpThumbQueue() {
  while (thumbActiveCount < 4 && thumbQueue.length > 0) {
    const job = thumbQueue.shift();
    thumbActiveCount += 1;
    job().finally(() => {
      thumbActiveCount -= 1;
      pumpThumbQueue();
    });
  }
}

async function downscaleCoverBlob(blob, maxWidth = 160) {
  if (typeof document === 'undefined' || !blob) return blob;
  try {
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(blob);
      if (bmp.width <= maxWidth) {
        bmp.close?.();
        return blob;
      }
      const scale = maxWidth / bmp.width;
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bmp, 0, 0, w, h);
      bmp.close?.();
      const small = await new Promise((r) => canvas.toBlob(r, 'image/webp', 0.86));
      return small || blob;
    }
  } catch (_) {}
  return blob;
}

function fetchThumbObjectUrl(cacheKey, { thumbPath = '', pngCardId = '', localAvatar = '' } = {}) {
  if (!cacheKey) return Promise.resolve(null);
  if (thumbCache.has(cacheKey)) return Promise.resolve(thumbCache.get(cacheKey));
  if (thumbPending.has(cacheKey)) return thumbPending.get(cacheKey);

  const base = normalizeBaseUrl(prefs.baseUrl);
  const token = prefs.token.trim();
  if ((!base || !token) && !localAvatar) return Promise.resolve(null);

  const p = new Promise((resolve) => {
    thumbQueue.push(async () => {
      try {
        // 1. 首选藏笺缩略图接口
        if (thumbPath && base && token) {
          try {
            const sep = thumbPath.includes('?') ? '&' : '?';
            const res = await fetch(`${base}${thumbPath}${sep}w=480`, {
              method: 'GET',
              headers: { Authorization: `Bearer ${token}` },
            });
            if (res.ok) {
              const blob = await res.blob();
              if (blob && blob.size > 0) {
                const objUrl = URL.createObjectURL(blob);
                thumbCache.set(cacheKey, objUrl);
                resolve(objUrl);
                return;
              }
            }
          } catch (_) {}
        }

        // 2. 次选：若该角色已在当前酒馆，复用酒馆现成头像缩略图（零额外带宽）
        if (localAvatar) {
          try {
            const localRes = await fetch(`/thumbnail?type=avatar&file=${encodeURIComponent(localAvatar)}`, {
              credentials: 'same-origin',
            });
            if (localRes.ok && (localRes.headers.get('content-type') || '').startsWith('image/')) {
              const blob = await localRes.blob();
              if (blob && blob.size > 0) {
                const objUrl = URL.createObjectURL(blob);
                thumbCache.set(cacheKey, objUrl);
                resolve(objUrl);
                return;
              }
            }
          } catch (_) {}
        }

        // 3. 兜底：若藏笺服务端未安装 sharp（/files/thumbs 返回 404），拉取 PNG 原卡并在前端缩略缓存
        if (pngCardId && base && token) {
          try {
            const fileRes = await fetch(`${base}/api/v1/tavern/drawer/cards/${encodeURIComponent(pngCardId)}/file`, {
              method: 'GET',
              headers: { Authorization: `Bearer ${token}` },
            });
            const ct = (fileRes.headers.get('content-type') || '').toLowerCase();
            if (fileRes.ok && ct.startsWith('image/')) {
              const rawBlob = await fileRes.blob();
              if (rawBlob && rawBlob.size > 0) {
                const smallBlob = await downscaleCoverBlob(rawBlob, 160);
                const objUrl = URL.createObjectURL(smallBlob);
                thumbCache.set(cacheKey, objUrl);
                resolve(objUrl);
                return;
              }
            }
          } catch (_) {}
        }

        resolve(null);
      } finally {
        thumbPending.delete(cacheKey);
      }
    });
    pumpThumbQueue();
  });

  thumbPending.set(cacheKey, p);
  return p;
}

// ============================================================================
// 藏笺只读请求客户端
// ============================================================================
async function drawerFetchRaw(pathname, { baseUrl, token } = {}) {
  const base = normalizeBaseUrl(baseUrl ?? prefs.baseUrl);
  const tok = String(token ?? prefs.token).trim();
  if (!base) throw new Error('请先填写藏笺连接地址');
  if (!tok) throw new Error('请先填写书匣访问口令');

  let res;
  try {
    res = await fetch(`${base}${pathname}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tok}`,
      },
    });
  } catch (_) {
    throw new Error('未能连上藏笺，请确认藏笺已启动且地址可达');
  }

  if (!res.ok) {
    let msg = '';
    try {
      const json = await res.json();
      msg = json?.error?.message || '';
    } catch (_) {}
    if (res.status === 401) throw new Error(msg || '书匣访问口令无效或已被撤销');
    if (res.status === 403) throw new Error(msg || '访问被拒绝，请核对连接地址与口令');
    if (res.status === 404) throw new Error(msg || '未找到该藏品（可能已移入回收站或当前藏笺版本需更新）');
    throw new Error(msg || `藏笺返回异常（状态 ${res.status}）`);
  }
  return res;
}

async function drawerGetJson(pathname, creds) {
  const res = await drawerFetchRaw(pathname, creds);
  const body = await res.json();
  if (!body || body.ok !== true) {
    throw new Error(body?.error?.message || '读取藏笺数据未成功');
  }
  return body;
}

async function drawerPostJson(pathname, payload = {}, { baseUrl, token } = {}) {
  const base = normalizeBaseUrl(baseUrl ?? prefs.baseUrl);
  const tok = String(token ?? prefs.token).trim();
  if (!base) throw new Error('请先填写藏笺连接地址');
  if (!tok) throw new Error('请先填写书匣访问口令');

  let res;
  try {
    res = await fetch(`${base}${pathname}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tok}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch (_) {
    throw new Error('未能连上藏笺，请确认藏笺已启动且地址可达');
  }

  let body = null;
  try {
    body = await res.json();
  } catch (_) {}

  if (!res.ok || !body || body.ok !== true) {
    const msg = body?.error?.message || '';
    if (res.status === 401) throw new Error(msg || '书匣访问口令无效或已被撤销');
    if (res.status === 403) throw new Error(msg || '访问被拒绝，请确认口令允许同步人设');
    if (res.status === 404) {
      throw new Error(msg || '当前藏笺本体尚未开启人设收入通道，待藏笺本体升级后即可一键收入藏笺');
    }
    throw new Error(msg || `藏笺同步未成功（状态 ${res.status}）`);
  }
  return body;
}

async function fetchAllDrawerCards() {
  const all = [];
  let page = 1;
  const pageSize = 100;
  while (page <= 30) {
    const res = await drawerGetJson(`/api/v1/tavern/drawer/cards?page=${page}&pageSize=${pageSize}`);
    const batch = Array.isArray(res.data) ? res.data : [];
    all.push(...batch);
    const total = Number(res.meta?.total ?? batch.length);
    if (!batch.length || all.length >= total) break;
    page += 1;
  }
  return all;
}

// ============================================================================
// 酒馆（SillyTavern / TauriTavern）宿主桥接（只取不删、只读比对）
// ============================================================================
function getStContext() {
  try {
    return window.SillyTavern?.getContext?.() || null;
  } catch (_) {
    return null;
  }
}

async function getStRequestHeaders({ multipart = false } = {}) {
  const ctx = getStContext();
  let headers = {};
  try {
    const raw = ctx?.getRequestHeaders?.() || window.getRequestHeaders?.();
    if (raw && typeof raw === 'object') headers = { ...raw };
  } catch (_) {}

  const hasCsrf = Object.keys(headers).some((k) => k.toLowerCase() === 'x-csrf-token');
  if (!hasCsrf) {
    for (const ep of ['/csrf-token', '/api/csrf-token']) {
      try {
        const r = await fetch(ep, { credentials: 'same-origin' });
        if (r.ok) {
          const data = await r.json();
          if (data?.token) {
            headers['X-CSRF-Token'] = data.token;
            break;
          }
        }
      } catch (_) {}
    }
  }

  if (multipart) {
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === 'content-type') delete headers[k];
    }
  }
  return headers;
}

// 与主站 shared/tavern-sync-core.js（SEMANTIC_ALGO_VERSION = 2）的 semanticCore() 严格同构
function normSemanticText(v) {
  if (typeof v !== 'string') return '';
  return v
    .replace(/\uFEFF/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

function normSemanticWords(v) {
  if (Array.isArray(v)) return v.map((s) => normSemanticText(String(s ?? ''))).filter(Boolean);
  if (typeof v === 'string') return normSemanticText(v).split(/[,，]+/).map((s) => s.trim()).filter(Boolean);
  return [];
}

function pickSemanticWords(primary, fallback) {
  const arr = normSemanticWords(primary);
  return arr.length ? arr : normSemanticWords(fallback);
}

function computeCardSemanticCore(stChar) {
  const d = stChar?.data && typeof stChar.data === 'object' && !Array.isArray(stChar.data) ? stChar.data : stChar || {};
  const name = normSemanticText(d.name ?? stChar?.name ?? '');
  const description = normSemanticText(d.description ?? stChar?.description ?? '');
  const firstMes = d.first_mes !== undefined ? d.first_mes : stChar?.first_mes;
  const altGreet = Array.isArray(d.alternate_greetings)
    ? d.alternate_greetings
    : Array.isArray(stChar?.alternate_greetings)
      ? stChar.alternate_greetings
      : [];
  const greetings = [firstMes, ...altGreet].map(normSemanticText).filter(Boolean);
  const rawBookEntries = d.character_book?.entries ?? stChar?.character_book?.entries;
  const rawList = Array.isArray(rawBookEntries)
    ? rawBookEntries
    : rawBookEntries && typeof rawBookEntries === 'object'
      ? Object.values(rawBookEntries)
      : [];
  const worldbook = rawList
    .filter((e) => e && typeof e === 'object' && !Array.isArray(e))
    .map((e) => ({
      title: normSemanticText(e.comment) || normSemanticText(e.name),
      keys: pickSemanticWords(e.keys, e.key),
      secondaryKeys: pickSemanticWords(e.keysecondary, e.secondary_keys),
      content: normSemanticText(e.content ?? ''),
    }))
    .sort((a, b) => {
      const ka = [a.title, a.keys.join('|'), a.secondaryKeys.join('|'), a.content].join('\0');
      const kb = [b.title, b.keys.join('|'), b.secondaryKeys.join('|'), b.content].join('\0');
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  return { name, description, greetings, worldbook };
}

function computeCardSemanticHash(stChar) {
  return sha256TextHex(JSON.stringify(computeCardSemanticCore(stChar)));
}

function isLocalCharFullPayload(ch) {
  if (!ch || typeof ch !== 'object') return false;
  if (ch.shallow === true) return false;
  const d = ch.data && typeof ch.data === 'object' && !Array.isArray(ch.data) ? ch.data : null;
  if (!d) return false;
  return Object.hasOwn(d, 'description') && Object.hasOwn(d, 'first_mes') && Object.hasOwn(d, 'character_book');
}

function buildLocalCharCacheKey(ch, avatar) {
  return `${avatar}|${ch?.data_size ?? ''}|${ch?.create_date ?? ''}`;
}

async function syncLocalTavernCharacters({ forceReload = false } = {}) {
  const ctx = getStContext();
  let reloadedViaCtx = false;
  if (forceReload) {
    try {
      const fn = ctx?.getCharacters || window.getCharacters;
      if (typeof fn === 'function') {
        await fn();
        reloadedViaCtx = true;
      }
    } catch (_) {}
  }

  const freshCtx = getStContext();
  let chars = freshCtx?.characters || window.characters;
  if (!Array.isArray(chars) || (forceReload && (!reloadedViaCtx || !chars.length))) {
    try {
      const headers = await getStRequestHeaders();
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json';
      }
      const r = await fetch('/api/characters/all', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: '{}',
      });
      if (r.ok) {
        const list = await r.json();
        if (Array.isArray(list)) chars = list;
      }
    } catch (_) {}
  }

  state.localCharsByNormName.clear();
  state.localAvatarMap.clear();
  if (Array.isArray(chars)) {
    chars.forEach((ch, idx) => {
      if (!ch || typeof ch !== 'object') return;
      const avatar = String(ch.avatar || '');
      const entry = {
        chid: idx,
        avatar,
        name: String(ch.name || ''),
        raw: ch,
        cacheKey: buildLocalCharCacheKey(ch, avatar),
      };
      if (entry.avatar) state.localAvatarMap.set(entry.avatar, entry);
      const norm = entry.name.trim().toLowerCase();
      if (norm) {
        if (!state.localCharsByNormName.has(norm)) state.localCharsByNormName.set(norm, []);
        state.localCharsByNormName.get(norm).push(entry);
      }
    });
  }
}

function findLocalTavernMatch(card) {
  // 1. 主站书桌已配对文件名
  if (card.remoteAvatar && state.localAvatarMap.has(card.remoteAvatar)) {
    return state.localAvatarMap.get(card.remoteAvatar);
  }
  // 2. 本机通过书匣取入时记录的文件映射
  const mappedAvatar = prefs.importedCardAvatars?.[card.id];
  if (mappedAvatar && state.localAvatarMap.has(mappedAvatar)) {
    return state.localAvatarMap.get(mappedAvatar);
  }
  // 3. 同名候选卡按完整语义指纹精确辨识
  const norm = String(card.name || '').trim().toLowerCase();
  const candidates = norm ? state.localCharsByNormName.get(norm) || [] : [];
  if (!candidates.length) return null;

  if (card.semanticHash) {
    for (const cand of candidates) {
      let cached = localCardSemanticCache.get(cand.cacheKey);
      if (cached === undefined && isLocalCharFullPayload(cand.raw)) {
        cached = computeCardSemanticHash(cand.raw);
        localCardSemanticCache.set(cand.cacheKey, cached);
      }
      if (cached && cached === card.semanticHash) {
        return cand;
      }
    }
    return null;
  }

  // 兼容尚未升级出 semanticHash 的旧版藏笺主站
  return candidates[0];
}

function scheduleMissingCardSemanticHashes(cards) {
  const queue = [];
  const seen = new Set();
  for (const card of cards || []) {
    if (!card?.semanticHash) continue;
    if (card.remoteAvatar && state.localAvatarMap.has(card.remoteAvatar)) continue;
    const mappedAvatar = prefs.importedCardAvatars?.[card.id];
    if (mappedAvatar && state.localAvatarMap.has(mappedAvatar)) continue;
    const norm = String(card.name || '').trim().toLowerCase();
    const candidates = norm ? state.localCharsByNormName.get(norm) || [] : [];
    for (const cand of candidates) {
      if (!cand.avatar || seen.has(cand.cacheKey)) continue;
      if (localCardSemanticCache.has(cand.cacheKey) || localCardSemanticInflight.has(cand.cacheKey)) continue;
      if (isLocalCharFullPayload(cand.raw)) {
        localCardSemanticCache.set(cand.cacheKey, computeCardSemanticHash(cand.raw));
        continue;
      }
      seen.add(cand.cacheKey);
      queue.push(cand);
    }
  }
  if (!queue.length) return;

  queue.forEach((c) => localCardSemanticInflight.add(c.cacheKey));
  let cursor = 0;
  let resolvedAny = false;
  const worker = async () => {
    const headers = await getStRequestHeaders();
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/json';
    }
    while (cursor < queue.length) {
      const cand = queue[cursor++];
      try {
        const res = await fetch('/api/characters/get', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({ avatar_url: cand.avatar }),
        });
        if (res.ok) {
          const fullChar = await res.json();
          if (fullChar && typeof fullChar === 'object') {
            localCardSemanticCache.set(cand.cacheKey, computeCardSemanticHash(fullChar));
            resolvedAny = true;
          } else {
            localCardSemanticCache.set(cand.cacheKey, '');
          }
        } else {
          localCardSemanticCache.set(cand.cacheKey, '');
        }
      } catch (_) {
        localCardSemanticCache.set(cand.cacheKey, '');
      } finally {
        localCardSemanticInflight.delete(cand.cacheKey);
      }
    }
  };

  const workers = Array.from({ length: Math.min(4, queue.length) }, () => worker());
  Promise.all(workers).then(() => {
    if (resolvedAny && state.open && state.tab === 'cards') {
      renderBody();
    }
  });
}

function recordImportedCardAvatar(cardId, avatar, semanticHash) {
  if (!cardId || !avatar) return;
  const next = { ...(prefs.importedCardAvatars || {}), [cardId]: avatar };
  const keys = Object.keys(next);
  if (keys.length > 2000) {
    for (const k of keys.slice(0, keys.length - 2000)) delete next[k];
  }
  prefs.importedCardAvatars = next;
  savePrefs();
  const entry = state.localAvatarMap.get(avatar);
  if (entry && semanticHash) {
    localCardSemanticCache.set(entry.cacheKey, semanticHash);
  }
}

function resolveImportedAvatarFromResponse(respJson, beforeAvatars) {
  const rawName = String(respJson?.file_name || respJson?.avatar || '').trim();
  if (rawName) {
    for (const cand of [rawName, `${rawName}.png`, `${rawName}.json`]) {
      if (state.localAvatarMap.has(cand)) return cand;
    }
  }
  for (const av of state.localAvatarMap.keys()) {
    if (!beforeAvatars.has(av)) return av;
  }
  if (rawName && /\.(png|json|webp)$/i.test(rawName)) return rawName;
  return '';
}

async function switchToTavernCharacter(match) {
  if (!match) return false;
  const ctx = getStContext();
  const list = ctx?.characters || window.characters;
  let chid = match.chid;
  if (Array.isArray(list)) {
    const byAvatar = match.avatar ? list.findIndex((c) => c?.avatar === match.avatar) : -1;
    if (byAvatar >= 0) chid = byAvatar;
    else {
      const byName = list.findIndex((c) => String(c?.name || '').trim().toLowerCase() === match.name.trim().toLowerCase());
      if (byName >= 0) chid = byName;
    }
  }

  const selectFn = ctx?.selectCharacterById || window.selectCharacterById;
  if (typeof selectFn === 'function' && chid >= 0) {
    await selectFn(String(chid));
    return true;
  }

  const domItem =
    (match.avatar && document.querySelector(`.character_select[file_name="${CSS.escape(match.avatar)}"]`)) ||
    document.querySelector(`.character_select[chid="${CSS.escape(String(chid))}"]`);
  if (domItem) {
    domItem.click();
    return true;
  }
  return false;
}

async function importCardFileToTavern(blob, ext, cardName) {
  const safeName = `${sanitizeFileName(cardName, 'character')}.${ext}`;
  const mime = ext === 'json' ? 'application/json' : 'image/png';
  const file = new File([blob], safeName, { type: mime });
  const beforeAvatars = new Set(state.localAvatarMap.keys());

  // 首选：调用当前酒馆原生角色导入接口
  try {
    const form = new FormData();
    form.append('file_type', ext);
    form.append('avatar', file, safeName);
    const headers = await getStRequestHeaders({ multipart: true });
    const res = await fetch('/api/characters/import', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: form,
    });
    if (res.ok) {
      const respJson = await res.json().catch(() => null);
      await syncLocalTavernCharacters({ forceReload: true });
      const importedAvatar = resolveImportedAvatarFromResponse(respJson, beforeAvatars);
      return { ok: true, filename: safeName, importedAvatar };
    }
  } catch (_) {}

  // 次选：若特定客户端封装了隐藏文件选择器，则派发原生文件事件
  const fileInput = document.getElementById('character_import_file');
  if (fileInput && typeof DataTransfer !== 'undefined') {
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 700));
      await syncLocalTavernCharacters({ forceReload: true });
      const importedAvatar = resolveImportedAvatarFromResponse(null, beforeAvatars);
      if (importedAvatar || state.localCharsByNormName.has(String(cardName || '').trim().toLowerCase())) {
        return { ok: true, filename: safeName, importedAvatar };
      }
    } catch (_) {}
  }

  return { ok: false, filename: safeName, importedAvatar: '' };
}

function pickSafeWorldbookImportName(rawName) {
  const baseName = sanitizeFileName(rawName, '藏笺世界书');
  const ctx = getStContext();
  const existing = new Set(
    (Array.isArray(ctx?.worldNames) ? ctx.worldNames : Array.isArray(window.world_names) ? window.world_names : []).map((x) =>
      String(x || '').trim().toLowerCase()
    )
  );
  if (!existing.has(baseName.toLowerCase())) return baseName;
  let candidate = `${baseName}（藏笺）`;
  let n = 2;
  while (existing.has(candidate.toLowerCase())) {
    candidate = `${baseName}（藏笺 ${n}）`;
    n += 1;
  }
  return candidate;
}

async function importWorldbookToTavern(wbName, exportData) {
  const targetName = pickSafeWorldbookImportName(wbName);
  const payloadObj = exportData && typeof exportData === 'object' ? { ...exportData, name: targetName } : { name: targetName, entries: {} };
  const jsonText = JSON.stringify(payloadObj, null, 2);
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const filename = `${targetName}.json`;
  const file = new File([blob], filename, { type: 'application/json' });

  try {
    const form = new FormData();
    form.append('avatar', file, filename);
    const headers = await getStRequestHeaders({ multipart: true });
    const res = await fetch('/api/worldinfo/import', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: form,
    });
    if (res.ok) {
      try {
        await window.updateWorldInfoList?.();
      } catch (_) {}
      return { ok: true, importedName: targetName, blob, filename };
    }
  } catch (_) {}

  const fileInput = document.getElementById('world_import_file');
  if (fileInput && typeof DataTransfer !== 'undefined') {
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 500));
      try {
        await window.updateWorldInfoList?.();
      } catch (_) {}
      return { ok: true, importedName: targetName, blob, filename };
    } catch (_) {}
  }

  return { ok: false, importedName: targetName, blob, filename };
}

function fillTavernChatInput(text) {
  const content = String(text ?? '');
  if (!content) return false;
  const box =
    document.getElementById('send_textarea') ||
    document.querySelector('textarea#send_textarea, #send_form textarea');
  if (!box) return false;
  const current = String(box.value || '');
  box.value = current.trim() ? `${current.replace(/\s*$/, '')}\n${content}` : content;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.dispatchEvent(new Event('change', { bubbles: true }));
  try {
    box.focus();
  } catch (_) {}
  return true;
}

// ============================================================================
// 界面节点构建与渲染
// ============================================================================
let rootEl = null;
let panelEl = null;
let tabsEl = null;
let searchInputEl = null;
let searchClearEl = null;
let chipsEl = null;
let bodyEl = null;
let fabEl = null;
let toastEl = null;
let toastTimer = null;
let isComposingSearch = false;
let cleanerCtrl = null;
let themeProbeEl = null;

function parseComputedRgba(str) {
  if (!str) return null;
  if (str === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const m = String(str).match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i);
  if (!m) return null;
  let a = 1;
  if (m[4] !== undefined) {
    a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  }
  return {
    r: parseFloat(m[1]),
    g: parseFloat(m[2]),
    b: parseFloat(m[3]),
    a: Number.isFinite(a) ? a : 1,
  };
}

function relativeLuminance(rgb) {
  if (!rgb) return 0.2;
  return (0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b) / 255;
}

function detectTavernSurfaceGuard() {
  if (typeof document === 'undefined' || !document.body) {
    return { guard: '', tone: 'light', accentContrast: '' };
  }
  if (!themeProbeEl || !themeProbeEl.isConnected) {
    themeProbeEl = document.createElement('span');
    themeProbeEl.style.cssText =
      'position:fixed;left:-9999px;top:-9999px;width:0;height:0;pointer-events:none;visibility:hidden;' +
      'background-color:var(--SmartThemeBlurTintColor, rgba(0, 0, 0, 0));' +
      'color:var(--SmartThemeBodyColor, #231F1C);' +
      'border-color:var(--SmartThemeQuoteColor, #9E3828);';
    document.body.appendChild(themeProbeEl);
  }
  const cs = window.getComputedStyle(themeProbeEl);
  const bg = parseComputedRgba(cs.backgroundColor);
  const fg = parseComputedRgba(cs.color);
  const accent = parseComputedRgba(cs.borderTopColor || cs.borderColor);
  const fgLum = relativeLuminance(fg);
  const tone = fgLum > 0.55 || document.body.classList.contains('st-dark') ? 'dark' : 'light';
  const accentContrast = accent && relativeLuminance(accent) > 0.6 ? 'dark' : 'light';
  let guard = '';
  if (prefs.theme === 'tavern' && (!bg || bg.a < 0.72)) {
    guard = tone;
  }
  return { guard, tone, accentContrast };
}

function applyThemeOnSurface(el, guardInfo) {
  if (!el) return;
  el.dataset.cjTheme = prefs.theme;
  if (prefs.theme === 'tavern' && guardInfo.tone) {
    el.dataset.cjTavernTone = guardInfo.tone;
  } else {
    delete el.dataset.cjTavernTone;
  }
  if (prefs.theme === 'tavern' && guardInfo.guard) {
    el.dataset.cjTavernGuard = guardInfo.guard;
  } else {
    delete el.dataset.cjTavernGuard;
  }
  if (prefs.theme === 'tavern' && guardInfo.accentContrast) {
    el.dataset.cjAccentContrast = guardInfo.accentContrast;
  } else {
    delete el.dataset.cjAccentContrast;
  }
}

function cycleTheme() {
  const idx = THEME_CYCLE.indexOf(prefs.theme);
  prefs.theme = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length];
  prefs.themeVer = 2;
  savePrefs();
  applyThemeAttr();
}

function ensureCleanerCtrl() {
  if (cleanerCtrl) return cleanerCtrl;
  cleanerCtrl = createCleanerController({
    getPrefs: () => prefs,
    savePrefs,
    onToggleTheme: () => {
      cycleTheme();
    },
    onDisableCleanerAndClose: () => {
      prefs.enableCleaner = false;
      savePrefs();
      syncSettingsInputs();
      showToast('已关闭并隐藏「酒馆瘦身清理」入口');
    },
    onTavernMutated: async () => {
      await syncLocalTavernCharacters({ forceReload: true });
      if (state.open) renderBody();
    },
    getStContext,
    getStRequestHeaders,
  });
  return cleanerCtrl;
}

function showToast(msg) {
  if (!toastEl) return;
  const guardInfo = detectTavernSurfaceGuard();
  toastEl.textContent = msg;
  applyThemeOnSurface(toastEl, guardInfo);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (toastEl) toastEl.hidden = true;
  }, 2400);
}

function applyThemeAttr() {
  const guardInfo = detectTavernSurfaceGuard();
  applyThemeOnSurface(rootEl, guardInfo);
  applyThemeOnSurface(fabEl, guardInfo);
  applyThemeOnSurface(toastEl, guardInfo);
  const themeBtn = rootEl?.querySelector('[data-cj-act="toggle-theme"]');
  if (themeBtn) {
    themeBtn.textContent = THEME_LABELS[prefs.theme] || '随馆';
    themeBtn.title = THEME_NEXT_TITLES[prefs.theme] || '切换外观';
  }
  cleanerCtrl?.applyTheme(guardInfo);
  syncPersonaThemeSurfaces();
}

let extLinkFormExpanded = null;

function setExtLinkFormExpanded(expanded) {
  extLinkFormExpanded = Boolean(expanded);
  const formEl = document.getElementById('cj-drawer-ext-link-form');
  const toggleEl = document.getElementById('cj-drawer-ext-link-toggle');
  const hasCreds = Boolean(prefs.baseUrl.trim() && prefs.token.trim());
  if (formEl) formEl.hidden = !extLinkFormExpanded;
  if (toggleEl) {
    toggleEl.setAttribute('aria-expanded', extLinkFormExpanded ? 'true' : 'false');
    toggleEl.textContent = extLinkFormExpanded ? '收起 ▴' : hasCreds ? '修改 ▾' : '配置 ▾';
  }
}

function syncSettingsInputs() {
  const urlEl = document.getElementById('cj-drawer-ext-url');
  const tokEl = document.getElementById('cj-drawer-ext-token');
  const fabChk = document.getElementById('cj-drawer-ext-show-fab');
  const enhanceChk = document.getElementById('cj-drawer-ext-enhance-persona');
  const cleanerChk = document.getElementById('cj-drawer-ext-enable-cleaner');
  const fabActs = document.getElementById('cj-drawer-ext-fab-acts');
  const cleanerActs = document.getElementById('cj-drawer-ext-cleaner-acts');
  const dotEl = document.getElementById('cj-drawer-ext-link-dot');
  const summaryEl = document.getElementById('cj-drawer-ext-link-summary');

  const hasCreds = Boolean(prefs.baseUrl.trim() && prefs.token.trim());
  if (extLinkFormExpanded === null) {
    extLinkFormExpanded = !hasCreds;
  }

  if (urlEl && urlEl.value !== prefs.baseUrl) urlEl.value = prefs.baseUrl;
  if (tokEl && tokEl.value !== prefs.token) tokEl.value = prefs.token;
  if (dotEl) dotEl.classList.toggle('is-ok', hasCreds);
  if (summaryEl) {
    const cleanHost = prefs.baseUrl.trim().replace(/^https?:\/\//i, '');
    summaryEl.textContent = hasCreds ? cleanHost || '已配置' : '未配置';
    summaryEl.title = hasCreds ? `${prefs.baseUrl.trim()}（已配置口令）` : '点击右侧配置藏笺地址与口令';
  }
  setExtLinkFormExpanded(extLinkFormExpanded);

  if (fabChk) fabChk.checked = Boolean(prefs.showFab);
  if (enhanceChk) enhanceChk.checked = getMetaStore().ui.enhancedEnabled !== false;
  if (cleanerChk) cleanerChk.checked = Boolean(prefs.enableCleaner);
  if (fabActs) fabActs.hidden = !prefs.showFab;
  if (cleanerActs) cleanerActs.hidden = !prefs.enableCleaner;

  updateFabVisibilityAndPosition();
}

async function openExtensionSettingsPanel() {
  if (state.open) closeDrawer();

  const extDrawer = document.getElementById('rm_extensions_block');
  const extToggle =
    document.querySelector('#extensions-settings-button .drawer-toggle') ||
    document.getElementById('extensions-settings-button');
  if (extDrawer?.classList.contains('closedDrawer') && extToggle) {
    extToggle.click();
    await new Promise((r) => setTimeout(r, 120));
  }

  let rootSettings = document.querySelector('.cj-drawer-ext-settings');
  if (!rootSettings) {
    await mountExtensionSettingsPanel();
    rootSettings = document.querySelector('.cj-drawer-ext-settings');
  }
  if (!rootSettings) {
    showToast('请打开酒馆顶部「扩展 → 藏笺 · 书匣」填写连接地址与口令');
    return;
  }

  const content = rootSettings.querySelector('.inline-drawer-content');
  const toggleBtn = rootSettings.querySelector('.inline-drawer-toggle');
  if (content && toggleBtn) {
    const isHidden = window.getComputedStyle(content).display === 'none';
    if (isHidden) toggleBtn.click();
  }
  setExtLinkFormExpanded(true);

  rootSettings.classList.remove('is-highlight');
  void rootSettings.offsetWidth;
  rootSettings.classList.add('is-highlight');
  setTimeout(() => rootSettings?.classList.remove('is-highlight'), 1800);

  try {
    rootSettings.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (_) {}

  const urlInp = document.getElementById('cj-drawer-ext-url');
  const tokInp = document.getElementById('cj-drawer-ext-token');
  setTimeout(() => {
    const targetInp = !prefs.baseUrl.trim() ? urlInp : tokInp || urlInp;
    try {
      targetInp?.focus();
    } catch (_) {}
  }, 160);
}

async function refreshLibraryData({ silent = false } = {}) {
  if (!prefs.baseUrl.trim() || !prefs.token.trim()) {
    state.errorMsg = '尚未配置藏笺连接地址与书匣访问口令';
    renderAll();
    return;
  }

  state.loading = true;
  state.errorMsg = '';
  if (!silent) renderBody();

  try {
    const [cards, wbRes, prmRes] = await Promise.all([
      fetchAllDrawerCards(),
      drawerGetJson('/api/v1/tavern/drawer/worldbooks'),
      drawerGetJson('/api/v1/tavern/drawer/prompts'),
      syncLocalTavernCharacters({ forceReload: false }),
    ]);

    state.cards = cards;
    state.worldbooks = Array.isArray(wbRes.data) ? wbRes.data : [];
    state.prompts = Array.isArray(prmRes.data) ? prmRes.data : [];
    if (silent) {
      const validWbIds = new Set(state.worldbooks.map((w) => w.id));
      for (const id of Array.from(state.worldbookDetails.keys())) {
        if (!validWbIds.has(id)) state.worldbookDetails.delete(id);
      }
    } else {
      state.worldbookDetails.clear();
    }
    state.loadedOnce = true;
    state.errorMsg = '';
  } catch (err) {
    state.errorMsg = err.message || '连接藏笺未成功';
  } finally {
    state.loading = false;
    renderAll();
  }
}

function collectTagsForTab(tab) {
  const freq = new Map();
  const add = (t) => {
    const clean = String(t || '').trim();
    if (clean) freq.set(clean, (freq.get(clean) || 0) + 1);
  };
  if (tab === 'cards') {
    state.cards.forEach((c) => (c.tags || []).forEach(add));
  } else if (tab === 'worldbooks') {
    state.worldbooks.forEach((w) => (w.tags || []).forEach(add));
  } else if (tab === 'prompts') {
    state.prompts.forEach((p) => add(p.category));
  }
  return Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'))
    .map(([t]) => t);
}

function renderTabs() {
  if (!tabsEl) return;
  if (!['cards', 'worldbooks', 'prompts'].includes(state.tab)) state.tab = 'cards';
  const defs = [
    ['cards', '角色', state.cards.length],
    ['worldbooks', '世界书', state.worldbooks.length],
    ['prompts', '提示词', state.prompts.length],
  ];
  tabsEl.innerHTML = defs
    .map(
      ([id, label, count]) => `
      <button type="button" class="cj-drawer-tab ${state.tab === id ? 'is-active' : ''}" data-cj-act="switch-tab" data-tab="${id}">
        <span>${label}</span>
        ${state.loadedOnce ? `<span class="cj-drawer-tab__count">${count}</span>` : ''}
      </button>`
    )
    .join('');
}

function renderToolbar() {
  if (!searchInputEl || !chipsEl) return;
  const tab = state.tab;
  const placeholders = {
    cards: '搜角色名、作者或标签…',
    worldbooks: '搜世界书名、分类标签或手记…',
    prompts: '搜提示词标题、分类、正文或用途手记…',
  };
  searchInputEl.placeholder = placeholders[tab] || '检索…';
  const curQ = state.searchByTab[tab] || '';
  if (!isComposingSearch && document.activeElement !== searchInputEl && searchInputEl.value !== curQ) {
    searchInputEl.value = curQ;
  }
  if (searchClearEl) searchClearEl.hidden = !curQ;

  chipsEl.hidden = false;
  const chips = [];
  const favOn = !!state.favOnlyByTab[tab];
  chips.push(
    `<button type="button" class="cj-drawer-chip ${favOn ? 'is-active' : ''}" data-cj-act="toggle-fav-filter">✦ 星标</button>`
  );

  const curTag = state.tagByTab[tab] || 'all';
  chips.push(
    `<button type="button" class="cj-drawer-chip ${curTag === 'all' ? 'is-active' : ''}" data-cj-act="set-tag-filter" data-tag="all">全部</button>`
  );
  for (const tag of collectTagsForTab(tab)) {
    chips.push(
      `<button type="button" class="cj-drawer-chip ${curTag === tag ? 'is-active' : ''}" data-cj-act="set-tag-filter" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`
    );
  }
  if (tab === 'worldbooks' && state.worldbooks.some((w) => !(w.tags && w.tags.length))) {
    chips.push(
      `<button type="button" class="cj-drawer-chip ${curTag === '__uncategorized__' ? 'is-active' : ''}" data-cj-act="set-tag-filter" data-tag="__uncategorized__">未分类</button>`
    );
  }
  if (tab === 'prompts' && state.prompts.some((p) => !String(p.category || '').trim())) {
    chips.push(
      `<button type="button" class="cj-drawer-chip ${curTag === '__uncategorized__' ? 'is-active' : ''}" data-cj-act="set-tag-filter" data-tag="__uncategorized__">未分类</button>`
    );
  }

  chipsEl.innerHTML = chips.join('');
}

function observeVisibleThumbs() {
  if (!bodyEl) return;
  if (thumbObserver) thumbObserver.disconnect();
  // 注意：必须观察可见的 .cj-drawer-cover 容器而非 hidden(display:none) 的 img，否则 IntersectionObserver 永远不会触发！
  const covers = bodyEl.querySelectorAll('.cj-drawer-cover[data-cj-cover-key]');
  if (!covers.length) return;

  const loadCover = async (coverEl) => {
    const cacheKey = coverEl.dataset.cjCoverKey;
    if (!cacheKey || coverEl.dataset.cjThumbLoaded === '1') return;
    coverEl.dataset.cjThumbLoaded = '1';
    const objUrl = await fetchThumbObjectUrl(cacheKey, {
      thumbPath: coverEl.dataset.cjThumb || '',
      pngCardId: coverEl.dataset.cjPngId || '',
      localAvatar: coverEl.dataset.cjLocalAvatar || '',
    });
    if (!objUrl || !coverEl.isConnected) return;
    const img = coverEl.querySelector('.cj-drawer-cover__img');
    const mono = coverEl.querySelector('.cj-drawer-cover__mono');
    if (!img) return;
    img.onerror = () => {
      img.hidden = true;
      if (mono) mono.hidden = false;
    };
    img.src = objUrl;
    img.hidden = false;
    if (mono) mono.hidden = true;
  };

  if (typeof IntersectionObserver === 'function') {
    thumbObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            thumbObserver.unobserve(entry.target);
            loadCover(entry.target);
          }
        });
      },
      { root: bodyEl, rootMargin: '140px 0px' }
    );
    covers.forEach((el) => thumbObserver.observe(el));
  } else {
    covers.forEach(loadCover);
  }
}

function renderCardsTab() {
  const q = (state.searchByTab.cards || '').trim().toLowerCase();
  const favOnly = !!state.favOnlyByTab.cards;
  const tag = state.tagByTab.cards || 'all';

  const list = state.cards.filter((c) => {
    if (favOnly && !c.favorite) return false;
    if (tag !== 'all' && !(c.tags || []).includes(tag) && !(c.subtags || []).includes(tag)) return false;
    if (q) {
      const hay = [c.name, c.subtitle, c.author, ...(c.tags || []), ...(c.subtags || [])].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!list.length) {
    return `<div class="cj-drawer-empty">${state.cards.length ? '当前筛选下没有匹配的角色。' : '藏笺角色卷暂无藏品。'}</div>`;
  }

  scheduleMissingCardSemanticHashes(list);

  return `
    <div class="cj-drawer-card-list">
      ${list
        .map((c) => {
          const localMatch = findLocalTavernMatch(c);
          const inLocal = Boolean(localMatch);
          const busy = state.busyIds.has(`card:${c.id}`);
          const fallbackFile = state.fallbackCardFiles.get(c.id);
          const isPng = String(c.fileType || '').toUpperCase() === 'PNG';
          const coverKey = c.thumbUrl || (isPng ? `png:${c.id}` : localMatch?.avatar ? `local:${localMatch.avatar}` : '');
          const cachedThumb = coverKey ? thumbCache.get(coverKey) : null;
          const monoChar = String(c.name || '笺').trim().slice(0, 1) || '笺';
          const tagList = [...(c.tags || []), ...(c.subtags || [])].slice(0, 4);

          return `
            <div class="cj-drawer-card-row">
              <div
                class="cj-drawer-cover"
                ${
                  coverKey && !cachedThumb
                    ? `data-cj-cover-key="${escapeHtml(coverKey)}"` +
                      (c.thumbUrl ? ` data-cj-thumb="${escapeHtml(c.thumbUrl)}"` : '') +
                      (isPng ? ` data-cj-png-id="${escapeHtml(c.id)}"` : '') +
                      (localMatch?.avatar ? ` data-cj-local-avatar="${escapeHtml(localMatch.avatar)}"` : '')
                    : ''
                }
              >
                <img
                  class="cj-drawer-cover__img"
                  ${cachedThumb ? `src="${escapeHtml(cachedThumb)}"` : 'hidden'}
                  alt="${escapeHtml(c.name)}"
                />
                <span class="cj-drawer-cover__mono" ${cachedThumb ? 'hidden' : ''}>${escapeHtml(monoChar)}</span>
              </div>
              <div class="cj-drawer-card-main">
                <div class="cj-drawer-card-title-flow" title="${escapeHtml(c.name)}">
                  ${c.favorite ? '<span class="cj-drawer-star" title="星标">✦</span>' : ''}<span class="cj-drawer-card-title">${escapeHtml(c.name)}</span>${inLocal ? '<span class="cj-drawer-badge cj-drawer-badge--accent">已在酒馆</span>' : ''}
                </div>
                <div class="cj-drawer-card-meta">
                  ${escapeHtml(c.author ? `作者：${c.author}` : c.subtitle || (c.fileType === 'JSON' ? '纯文角色卡' : '角色藏书'))}
                </div>
                ${
                  tagList.length
                    ? `<div class="cj-drawer-card-tags">${tagList.map((t) => `<span class="cj-drawer-badge">${escapeHtml(t)}</span>`).join('')}</div>`
                    : ''
                }
              </div>
              <div class="cj-drawer-card-acts">
                ${
                  inLocal
                    ? `<button type="button" class="cj-drawer-btn" data-cj-act="switch-card" data-id="${escapeHtml(c.id)}">切到此卡</button>`
                    : `<button type="button" class="cj-drawer-btn cj-drawer-btn--primary" ${busy ? 'disabled' : ''} data-cj-act="import-card" data-id="${escapeHtml(c.id)}">${busy ? '取书中…' : '取入酒馆'}</button>`
                }
                ${
                  fallbackFile
                    ? `<button type="button" class="cj-drawer-btn" data-cj-act="download-fallback-card" data-id="${escapeHtml(c.id)}">下载原卡</button>`
                    : ''
                }
              </div>
            </div>`;
        })
        .join('')}
    </div>`;
}

function sortDrawerWorldbookEntries(entries = [], mode = 'custom') {
  const list = Array.isArray(entries) ? entries : [];
  return list
    .map((entry, idx) => {
      const dispRaw = entry?.displayIndex ?? entry?.extensions?.display_index;
      const hasDisp = dispRaw !== undefined && dispRaw !== null && dispRaw !== '' && Number.isFinite(Number(dispRaw));
      const ordRaw = entry?.order ?? entry?.insertion_order;
      const ord = ordRaw !== undefined && ordRaw !== null && ordRaw !== '' && Number.isFinite(Number(ordRaw)) ? Number(ordRaw) : 100;
      return {
        entry,
        rawIdx: Number.isInteger(entry?.rawIndex) ? entry.rawIndex : idx,
        hasDisp,
        disp: hasDisp ? Number(dispRaw) : 0,
        ord,
      };
    })
    .sort((a, b) => {
      if (mode === 'priority') {
        if (a.ord !== b.ord) return a.ord - b.ord;
        if (a.hasDisp && b.hasDisp && a.disp !== b.disp) return a.disp - b.disp;
        if (a.hasDisp !== b.hasDisp) return a.hasDisp ? -1 : 1;
        return a.rawIdx - b.rawIdx;
      }
      if (a.hasDisp && b.hasDisp) {
        if (a.disp !== b.disp) return a.disp - b.disp;
        if (a.ord !== b.ord) return a.ord - b.ord;
        return a.rawIdx - b.rawIdx;
      }
      if (a.hasDisp !== b.hasDisp) return a.hasDisp ? -1 : 1;
      if (a.ord !== b.ord) return a.ord - b.ord;
      return a.rawIdx - b.rawIdx;
    })
    .map((x) => x.entry);
}

function renderWorldbooksTab() {
  const q = (state.searchByTab.worldbooks || '').trim().toLowerCase();
  const favOnly = !!state.favOnlyByTab.worldbooks;
  const tag = state.tagByTab.worldbooks || 'all';

  const list = state.worldbooks.filter((w) => {
    if (favOnly && !w.favorite) return false;
    if (tag === '__uncategorized__') {
      if ((w.tags || []).length) return false;
    } else if (tag !== 'all' && !(w.tags || []).includes(tag)) {
      return false;
    }
    if (q) {
      const hay = `${w.name || ''} ${w.note || ''} ${(w.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!list.length) {
    return `<div class="cj-drawer-empty">${state.worldbooks.length ? '当前筛选下没有匹配的世界书。' : '藏笺世界书卷暂无藏品。'}</div>`;
  }

  return `
    <div class="cj-drawer-list">
      ${list
        .map((w) => {
          const isExpanded = state.expandedWbIds.has(w.id);
          const detail = state.worldbookDetails.get(w.id);
          const busyImport = state.busyIds.has(`wb-import:${w.id}`);
          const busyLoad = state.busyIds.has(`wb-load:${w.id}`);
          const sortMode = prefs.wbSortModes?.[w.id] === 'priority' ? 'priority' : 'custom';
          const oneLineNote = String(w.note || detail?.note || '').replace(/\s+/g, ' ').trim();

          let entriesBlock = '';
          if (isExpanded) {
            if (busyLoad && !detail) {
              entriesBlock = `<div class="cj-drawer-wb-entries"><div style="font-size:12px; color:var(--cj-drawer-ink-muted); padding:6px 2px;">正在翻阅条目…</div></div>`;
            } else if (detail) {
              const rawEntries = Array.isArray(detail.entries) ? detail.entries : [];
              const entries = sortDrawerWorldbookEntries(rawEntries, sortMode);
              const toolbarHtml = `<div class="cj-drawer-wb-tools">
                  <div class="cj-drawer-seg">
                    <button type="button" class="cj-drawer-seg__btn ${sortMode === 'custom' ? 'is-active' : ''}" data-cj-act="set-wb-entry-sort" data-wbid="${escapeHtml(w.id)}" data-sort="custom">自定义</button>
                    <button type="button" class="cj-drawer-seg__btn ${sortMode === 'priority' ? 'is-active' : ''}" data-cj-act="set-wb-entry-sort" data-wbid="${escapeHtml(w.id)}" data-sort="priority">优先级</button>
                  </div>
                  <div class="cj-drawer-wb-tools__right">
                    <span class="cj-drawer-wb-tools__meta">共 ${entries.length} 条</span>
                    <button type="button" class="cj-drawer-wb-dl-link" data-cj-act="download-wb" data-id="${escapeHtml(w.id)}">下载 JSON</button>
                  </div>
                </div>`;

              entriesBlock = entries.length
                ? `<div class="cj-drawer-wb-entries">
                    ${toolbarHtml}
                    ${entries
                      .map((en, idx) => {
                        const uid = String(en.uid ?? en._rawKey ?? idx);
                        const eKey = `${w.id}:${uid}`;
                        const entryOpen = state.expandedWbEntries.has(eKey);
                        const title = en.comment || en.name || `条目 #${idx + 1}`;
                        const keys = (en.key || en.keys || []).filter(Boolean);
                        const secKeys = (en.keysecondary || []).filter(Boolean);
                        const isOff = en.disable === true || en.enabled === false;
                        const isConst = !isOff && Boolean(en.constant);
                        const lampMod = isOff ? 'off' : isConst ? 'const' : 'sel';
                        const lampTitle = isOff ? '已停用' : isConst ? '常驻条目' : '关键词触发';

                        return `
                          <div class="cj-drawer-wb-entry">
                            <div class="cj-drawer-wb-entry__bar">
                              <div class="cj-drawer-wb-entry__left" role="button" tabindex="0" aria-expanded="${entryOpen ? 'true' : 'false'}" data-cj-act="toggle-wb-entry" data-wbid="${escapeHtml(w.id)}" data-euid="${escapeHtml(uid)}">
                                <span class="cj-drawer-lamp cj-drawer-lamp--${lampMod}" title="${lampTitle}"></span>
                                <span class="cj-drawer-wb-entry__name ${isOff ? 'is-off' : ''} ${keys.length ? 'has-keys' : ''}">${escapeHtml(title)}</span>
                                ${keys.length ? `<span class="cj-drawer-wb-entry__kshort">${escapeHtml(keys.join('、'))}</span>` : ''}
                              </div>
                              <button type="button" class="cj-drawer-wb-entry__copy" data-cj-act="copy-wb-entry" data-wbid="${escapeHtml(w.id)}" data-euid="${escapeHtml(uid)}">复制</button>
                            </div>
                            ${
                              entryOpen
                                ? `<div class="cj-drawer-wb-entry__detail">
                                    ${secKeys.length ? `<div class="cj-drawer-wb-entry__keys">次触发词：${escapeHtml(secKeys.join('、'))}</div>` : ''}
                                    <div style="white-space:pre-wrap; word-break:break-word; color:var(--cj-drawer-ink-sec);">${escapeHtml(en.content || '（空白正文）')}</div>
                                  </div>`
                                : ''
                            }
                          </div>`;
                      })
                      .join('')}
                  </div>`
                : `<div class="cj-drawer-wb-entries">${toolbarHtml}<div style="font-size:12px; color:var(--cj-drawer-ink-muted); padding:4px 2px;">此世界书尚无条目。</div></div>`;
            }
          }

          return `
            <div class="cj-drawer-box ${isExpanded ? 'is-expanded' : ''}">
              <div class="cj-drawer-box__head">
                <div class="cj-drawer-box__title-area" role="button" tabindex="0" aria-expanded="${isExpanded ? 'true' : 'false'}" data-cj-act="toggle-wb" data-id="${escapeHtml(w.id)}">
                  <div class="cj-drawer-box__title-row--caret">
                    <span class="cj-drawer-wb-caret ${isExpanded ? 'is-open' : ''}" aria-hidden="true">
                      <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
                        <path d="M2.8 1.9L7.8 5L2.8 8.1Z" fill="currentColor"/>
                      </svg>
                    </span>
                    <div class="cj-drawer-box__title-flow">
                      ${w.favorite ? '<span class="cj-drawer-star" title="星标">✦</span>' : ''}<span class="cj-drawer-box__title">${escapeHtml(w.name)}</span>${(w.tags || []).map((t) => `<span class="cj-drawer-badge cj-drawer-box__trail-badge">${escapeHtml(t)}</span>`).join('')}<span class="cj-drawer-wb-count">${w.entryCount ?? 0} 条</span>
                    </div>
                  </div>
                  ${oneLineNote ? `<div class="cj-drawer-box__sub">${escapeHtml(oneLineNote)}</div>` : ''}
                </div>
                <div class="cj-drawer-box__acts">
                  <button type="button" class="cj-drawer-btn cj-drawer-btn--primary cj-drawer-btn--compact" ${busyImport ? 'disabled' : ''} data-cj-act="import-wb" data-id="${escapeHtml(w.id)}" title="整本安全取入酒馆，重名自动加后缀不覆盖">${busyImport ? '取入中…' : '取入'}</button>
                </div>
              </div>
              ${entriesBlock}
            </div>`;
        })
        .join('')}
    </div>`;
}

function renderPromptsTab() {
  const q = (state.searchByTab.prompts || '').trim().toLowerCase();
  const favOnly = !!state.favOnlyByTab.prompts;
  const cat = state.tagByTab.prompts || 'all';

  const filtered = state.prompts.filter((p) => {
    const pCat = String(p.category || '').trim();
    if (favOnly && !p.favorite) return false;
    if (cat === '__uncategorized__') {
      if (pCat) return false;
    } else if (cat !== 'all' && pCat !== cat) {
      return false;
    }
    if (q) {
      const hay = `${p.name || ''} ${pCat} ${p.content || ''} ${p.note || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // 置顶提示词始终保持位于列表最前
  const list = [...filtered.filter((p) => p.pinned), ...filtered.filter((p) => !p.pinned)];

  if (!list.length) {
    return `<div class="cj-drawer-empty">${state.prompts.length ? '当前筛选下没有匹配的提示词。' : '藏笺提示词卷暂无藏品。'}</div>`;
  }

  return `
    <div class="cj-drawer-list">
      ${list
        .map((p) => {
          const expanded = state.expandedPromptIds.has(p.id);
          const pCat = String(p.category || '').trim();
          return `
            <div class="cj-drawer-box cj-drawer-box--prompt ${expanded ? 'is-expanded' : ''}">
              <div class="cj-drawer-box__head cj-drawer-box__head--compact">
                <div class="cj-drawer-box__title-area" role="button" tabindex="0" aria-expanded="${expanded ? 'true' : 'false'}" data-cj-act="toggle-prompt" data-id="${escapeHtml(p.id)}">
                  <div class="cj-drawer-box__title-flow">
                    ${p.pinned ? '<span class="cj-drawer-badge cj-drawer-badge--accent cj-drawer-box__lead-badge">置顶</span>' : ''}${p.favorite ? '<span class="cj-drawer-star" title="星标">✦</span>' : ''}<span class="cj-drawer-box__title">${escapeHtml(p.name || '未命名提示词')}</span>${pCat ? `<span class="cj-drawer-badge cj-drawer-box__trail-badge">${escapeHtml(pCat)}</span>` : ''}
                  </div>
                </div>
                <div class="cj-drawer-box__acts">
                  <button type="button" class="cj-drawer-btn cj-drawer-btn--compact" data-cj-act="copy-prompt" data-id="${escapeHtml(p.id)}">复制</button>
                  <button type="button" class="cj-drawer-btn cj-drawer-btn--primary cj-drawer-btn--compact" data-cj-act="fill-prompt" data-id="${escapeHtml(p.id)}">填入</button>
                </div>
              </div>
              ${expanded ? `<div class="cj-drawer-prose">${escapeHtml(p.content || '（空文稿）')}</div>` : ''}
            </div>`;
        })
        .join('')}
    </div>`;
}

function renderBody() {
  if (!bodyEl) return;

  if (!prefs.baseUrl.trim() || !prefs.token.trim()) {
    bodyEl.innerHTML = `
      <div class="cj-drawer-empty">
        <div>尚未配置藏笺地址与书匣访问口令。</div>
        <div style="margin-top:4px; font-size:11.5px; opacity:0.8;">请在酒馆顶部「扩展 → 藏笺 · 书匣」中完成连接配置。</div>
        <div style="margin-top:12px;">
          <button type="button" class="cj-drawer-btn cj-drawer-btn--primary" data-cj-act="open-ext-settings">前往配置藏笺连接</button>
        </div>
      </div>`;
    return;
  }

  if (state.loading && !state.loadedOnce) {
    bodyEl.innerHTML = `<div class="cj-drawer-empty">正在从藏笺书阁取阅目录…</div>`;
    return;
  }

  if (state.errorMsg && !state.loadedOnce) {
    bodyEl.innerHTML = `
      <div class="cj-drawer-empty">
        <div>${escapeHtml(state.errorMsg)}</div>
        <div style="margin-top:12px; display:inline-flex; gap:8px;">
          <button type="button" class="cj-drawer-btn" data-cj-act="refresh">重试连接</button>
          <button type="button" class="cj-drawer-btn cj-drawer-btn--primary" data-cj-act="open-ext-settings">检查扩展设置</button>
        </div>
      </div>`;
    return;
  }

  if (state.tab === 'cards') bodyEl.innerHTML = renderCardsTab();
  else if (state.tab === 'worldbooks') bodyEl.innerHTML = renderWorldbooksTab();
  else bodyEl.innerHTML = renderPromptsTab();

  if (state.tab === 'cards') observeVisibleThumbs();
}

function renderAll() {
  applyThemeAttr();
  renderTabs();
  renderToolbar();
  renderBody();
}

// ============================================================================
// 窗口与悬浮印章定位（双端分离记忆 + 自动贴边）
// ============================================================================
function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function applyDesktopWindowPos() {
  if (!panelEl || isMobileViewport()) return;
  const w = panelEl.offsetWidth || 406;
  const h = panelEl.offsetHeight || 560;
  const maxL = Math.max(14, window.innerWidth - w - 14);
  const maxT = Math.max(14, window.innerHeight - h - 14);
  const saved = prefs.winPosDesktop;
  const left = saved && Number.isFinite(saved.left) ? clamp(saved.left, 14, maxL) : maxL - 6;
  const top = saved && Number.isFinite(saved.top) ? clamp(saved.top, 14, maxT) : clamp(60, 14, maxT);
  panelEl.style.left = `${left}px`;
  panelEl.style.top = `${top}px`;
}

let safeAreaProbeEl = null;

function getSafeAreaInsets() {
  if (typeof document === 'undefined' || !document.body) {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
  if (!safeAreaProbeEl || !safeAreaProbeEl.isConnected) {
    safeAreaProbeEl = document.createElement('div');
    safeAreaProbeEl.style.cssText =
      'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
      'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);';
    document.body.appendChild(safeAreaProbeEl);
  }
  const cs = window.getComputedStyle(safeAreaProbeEl);
  return {
    top: parseFloat(cs.paddingTop) || 0,
    right: parseFloat(cs.paddingRight) || 0,
    bottom: parseFloat(cs.paddingBottom) || 0,
    left: parseFloat(cs.paddingLeft) || 0,
  };
}

function updateFabVisibilityAndPosition() {
  if (!fabEl) return;
  fabEl.hidden = !prefs.showFab;
  fabEl.classList.toggle('is-open', state.open);
  if (!prefs.showFab) return;

  const mobile = isMobileViewport();
  const size = mobile ? 42 : 38;
  const edgePad = mobile ? 8 : 12;
  const safe = getSafeAreaInsets();
  const minLeft = Math.max(edgePad, Math.round(safe.left) + 6);
  const maxLeft = Math.max(minLeft, window.innerWidth - size - Math.max(edgePad, Math.round(safe.right) + 6));
  const minTop = Math.max(48, Math.round(safe.top) + 12);
  const maxTop = Math.max(minTop, window.innerHeight - size - Math.max(24, Math.round(safe.bottom) + 14));

  const saved = mobile ? prefs.fabPosMobile : prefs.fabPosDesktop;
  const side = saved?.side === 'left' ? 'left' : 'right';
  const ratio = Number.isFinite(saved?.topRatio) ? clamp(saved.topRatio, 0.08, 0.88) : mobile ? 0.72 : 0.62;

  const left = side === 'left' ? minLeft : maxLeft;
  const top = clamp(Math.round(window.innerHeight * ratio), minTop, maxTop);
  fabEl.style.left = `${left}px`;
  fabEl.style.top = `${top}px`;
}

function bindFabDrag(el) {
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;
  let activePointerId = null;

  el.addEventListener('pointerdown', (ev) => {
    if (ev.button !== undefined && ev.button !== 0) return;
    dragging = true;
    moved = false;
    activePointerId = ev.pointerId;
    startX = ev.clientX;
    startY = ev.clientY;
    const rect = el.getBoundingClientRect();
    origLeft = rect.left;
    origTop = rect.top;
    try {
      el.setPointerCapture(ev.pointerId);
    } catch (_) {}
  });

  el.addEventListener('pointermove', (ev) => {
    if (!dragging || ev.pointerId !== activePointerId) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!moved && Math.hypot(dx, dy) >= 6) {
      moved = true;
      el.classList.add('is-dragging');
    }
    if (!moved) return;
    ev.preventDefault();
    const size = el.offsetWidth || 40;
    const safe = getSafeAreaInsets();
    const minLeft = Math.max(4, Math.round(safe.left) + 4);
    const maxLeft = Math.max(minLeft, window.innerWidth - size - Math.max(4, Math.round(safe.right) + 4));
    const minTop = Math.max(20, Math.round(safe.top) + 8);
    const maxTop = Math.max(minTop, window.innerHeight - size - Math.max(16, Math.round(safe.bottom) + 10));
    const nextLeft = clamp(origLeft + dx, minLeft, maxLeft);
    const nextTop = clamp(origTop + dy, minTop, maxTop);
    el.style.left = `${nextLeft}px`;
    el.style.top = `${nextTop}px`;
  });

  let pointerJustToggled = false;
  const finish = (ev) => {
    if (!dragging || ev.pointerId !== activePointerId) return;
    dragging = false;
    activePointerId = null;
    try {
      el.releasePointerCapture(ev.pointerId);
    } catch (_) {}

    if (!moved) {
      pointerJustToggled = true;
      setTimeout(() => {
        pointerJustToggled = false;
      }, 250);
      toggleDrawer();
      return;
    }

    el.classList.remove('is-dragging');
    const rect = el.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const side = centerX < window.innerWidth / 2 ? 'left' : 'right';
    const topRatio = clamp(rect.top / Math.max(1, window.innerHeight), 0.08, 0.88);
    if (isMobileViewport()) prefs.fabPosMobile = { side, topRatio };
    else prefs.fabPosDesktop = { side, topRatio };
    savePrefs();
    updateFabVisibilityAndPosition();
  };

  el.addEventListener('click', () => {
    if (pointerJustToggled || moved) return;
    toggleDrawer();
  });

  el.addEventListener('pointerup', finish);
  el.addEventListener('pointercancel', finish);
}

function bindDesktopWindowDrag(headEl) {
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;

  headEl.addEventListener('pointerdown', (ev) => {
    if (isMobileViewport()) return;
    if (ev.button !== undefined && ev.button !== 0) return;
    if (ev.target.closest('button, input, a')) return;
    dragging = true;
    startX = ev.clientX;
    startY = ev.clientY;
    const rect = panelEl.getBoundingClientRect();
    origLeft = rect.left;
    origTop = rect.top;
    try {
      headEl.setPointerCapture(ev.pointerId);
    } catch (_) {}
  });

  headEl.addEventListener('pointermove', (ev) => {
    if (!dragging || isMobileViewport()) return;
    const w = panelEl.offsetWidth || 406;
    const h = panelEl.offsetHeight || 560;
    const nextL = clamp(origLeft + (ev.clientX - startX), 8, Math.max(8, window.innerWidth - w - 8));
    const nextT = clamp(origTop + (ev.clientY - startY), 8, Math.max(8, window.innerHeight - h - 8));
    panelEl.style.left = `${nextL}px`;
    panelEl.style.top = `${nextT}px`;
  });

  const endDrag = (ev) => {
    if (!dragging) return;
    dragging = false;
    try {
      headEl.releasePointerCapture(ev.pointerId);
    } catch (_) {}
    const rect = panelEl.getBoundingClientRect();
    prefs.winPosDesktop = { left: Math.round(rect.left), top: Math.round(rect.top) };
    savePrefs();
  };

  headEl.addEventListener('pointerup', endDrag);
  headEl.addEventListener('pointercancel', endDrag);
}

// ============================================================================
// 交互动作委派
// ============================================================================
async function ensureWorldbookDetail(wbId) {
  if (state.worldbookDetails.has(wbId)) return state.worldbookDetails.get(wbId);
  state.busyIds.add(`wb-load:${wbId}`);
  renderBody();
  try {
    const res = await drawerGetJson(`/api/v1/tavern/drawer/worldbooks/${encodeURIComponent(wbId)}`);
    state.worldbookDetails.set(wbId, res.data);
    return res.data;
  } finally {
    state.busyIds.delete(`wb-load:${wbId}`);
  }
}

async function handleDrawerClick(ev) {
  const btn = ev.target.closest('[data-cj-act]');
  if (!btn) return;
  const act = btn.dataset.cjAct;

  if (act === 'close') {
    closeDrawer();
    return;
  }
  if (act === 'toggle-theme') {
    cycleTheme();
    return;
  }
  if (act === 'open-ext-settings') {
    await openExtensionSettingsPanel();
    return;
  }
  if (act === 'refresh') {
    localCardSemanticCache.clear();
    await syncLocalTavernCharacters({ forceReload: true });
    await refreshLibraryData();
    if (!state.errorMsg) showToast('书目已刷新');
    return;
  }
  if (act === 'switch-tab') {
    const nextTab = btn.dataset.tab || 'cards';
    state.tab = ['cards', 'worldbooks', 'prompts'].includes(nextTab) ? nextTab : 'cards';
    renderAll();
    return;
  }
  if (act === 'clear-search') {
    state.searchByTab[state.tab] = '';
    if (searchInputEl) {
      searchInputEl.value = '';
      searchInputEl.focus();
    }
    renderToolbar();
    renderBody();
    return;
  }
  if (act === 'toggle-fav-filter') {
    state.favOnlyByTab[state.tab] = !state.favOnlyByTab[state.tab];
    renderToolbar();
    renderBody();
    return;
  }
  if (act === 'set-tag-filter') {
    state.tagByTab[state.tab] = btn.dataset.tag || 'all';
    renderToolbar();
    renderBody();
    return;
  }

  // ---- 角色签页动作 ----
  if (act === 'switch-card') {
    const card = state.cards.find((c) => c.id === btn.dataset.id);
    if (!card) return;
    const match = findLocalTavernMatch(card);
    const switched = await switchToTavernCharacter(match);
    if (switched) {
      showToast(`已切至《${card.name}》`);
      if (isMobileViewport()) closeDrawer();
    } else {
      showToast('请在酒馆角色列表中点选该角色');
    }
    return;
  }

  if (act === 'import-card') {
    const card = state.cards.find((c) => c.id === btn.dataset.id);
    if (!card || state.busyIds.has(`card:${card.id}`)) return;
    state.busyIds.add(`card:${card.id}`);
    renderBody();
    try {
      const res = await drawerFetchRaw(`/api/v1/tavern/drawer/cards/${encodeURIComponent(card.id)}/file`);
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      const ext = ct.includes('json') || card.fileType === 'JSON' ? 'json' : 'png';
      const blob = await res.blob();
      const result = await importCardFileToTavern(blob, ext, card.name);
      if (result.ok) {
        state.fallbackCardFiles.delete(card.id);
        if (result.importedAvatar) {
          recordImportedCardAvatar(card.id, result.importedAvatar, card.semanticHash);
        }
        showToast(`已将《${card.name}》取入酒馆`);
      } else {
        state.fallbackCardFiles.set(card.id, { blob, filename: result.filename });
        showToast('当前客户端暂未开放自动导入，已备好「下载原卡」按钮');
      }
    } catch (err) {
      showToast(err.message || '取入角色卡未成功');
    } finally {
      state.busyIds.delete(`card:${card.id}`);
      renderBody();
    }
    return;
  }

  if (act === 'download-fallback-card') {
    const file = state.fallbackCardFiles.get(btn.dataset.id);
    if (file) {
      const res = await saveBlobFileSmart(file.blob, file.filename);
      if (res.ok) showToast(res.mode === 'share' ? `已调起系统保存 ${file.filename}` : `已下载 ${file.filename}`);
    }
    return;
  }

  // ---- 世界书签页动作 ----
  if (act === 'toggle-wb') {
    const wbId = btn.dataset.id;
    if (state.expandedWbIds.has(wbId)) {
      state.expandedWbIds.delete(wbId);
      renderBody();
    } else {
      state.expandedWbIds.add(wbId);
      renderBody();
      try {
        await ensureWorldbookDetail(wbId);
      } catch (err) {
        showToast(err.message || '读取世界书详情未成功');
      }
      renderBody();
    }
    return;
  }

  if (act === 'set-wb-entry-sort') {
    ev.stopPropagation();
    const wbId = btn.dataset.wbid;
    const mode = btn.dataset.sort === 'priority' ? 'priority' : 'custom';
    if (wbId) {
      prefs.wbSortModes = { ...(prefs.wbSortModes || {}), [wbId]: mode };
      savePrefs();
      renderBody();
    }
    return;
  }

  if (act === 'toggle-wb-entry') {
    const key = `${btn.dataset.wbid}:${btn.dataset.euid}`;
    if (state.expandedWbEntries.has(key)) state.expandedWbEntries.delete(key);
    else state.expandedWbEntries.add(key);
    renderBody();
    return;
  }

  if (act === 'copy-wb-entry') {
    ev.stopPropagation();
    const wbId = btn.dataset.wbid;
    const euid = btn.dataset.euid;
    try {
      const detail = await ensureWorldbookDetail(wbId);
      const entry = (detail?.entries || []).find((e, idx) => String(e.uid ?? e._rawKey ?? idx) === String(euid));
      if (!entry?.content) {
        showToast('此条目正文为空');
        return;
      }
      const ok = await copyTextSafe(entry.content);
      const title = entry.comment || entry.name || '该条';
      showToast(ok ? `已复制「${title}」` : '复制未成功，请展开手动选取');
    } catch (err) {
      showToast(err.message || '读取条目未成功');
    }
    return;
  }

  if (act === 'download-wb') {
    const wbId = btn.dataset.id;
    try {
      const detail = await ensureWorldbookDetail(wbId);
      const jsonText = JSON.stringify(detail.exportData || { name: detail.name, entries: {} }, null, 2);
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
      const filename = `${sanitizeFileName(detail.name, 'worldbook')}.json`;
      const res = await saveBlobFileSmart(blob, filename);
      if (res.ok) showToast(res.mode === 'share' ? `已调起系统保存《${detail.name}》` : `已下载《${detail.name}》`);
    } catch (err) {
      showToast(err.message || '下载世界书未成功');
    }
    return;
  }

  if (act === 'import-wb') {
    const wbId = btn.dataset.id;
    if (state.busyIds.has(`wb-import:${wbId}`)) return;
    state.busyIds.add(`wb-import:${wbId}`);
    renderBody();
    try {
      const detail = await ensureWorldbookDetail(wbId);
      const res = await importWorldbookToTavern(detail.name, detail.exportData);
      if (res.ok) {
        showToast(`已将世界书《${res.importedName}》取入酒馆`);
      } else {
        const dlRes = await saveBlobFileSmart(res.blob, res.filename);
        if (dlRes.ok) {
          showToast(
            dlRes.mode === 'share'
              ? '当前客户端不支持直导世界书，已调起系统保存文件供手动导入'
              : '当前客户端不支持直导世界书，已自动下载文件供手动导入'
          );
        }
      }
    } catch (err) {
      showToast(err.message || '取入世界书未成功');
    } finally {
      state.busyIds.delete(`wb-import:${wbId}`);
      renderBody();
    }
    return;
  }

  // ---- 提示词签页动作 ----
  if (act === 'toggle-prompt') {
    const id = btn.dataset.id;
    if (state.expandedPromptIds.has(id)) state.expandedPromptIds.delete(id);
    else state.expandedPromptIds.add(id);
    renderBody();
    return;
  }

  if (act === 'copy-prompt') {
    const prm = state.prompts.find((p) => p.id === btn.dataset.id);
    if (!prm) return;
    const ok = await copyTextSafe(prm.content || '');
    showToast(ok ? `已复制「${prm.name || '提示词'}」` : '复制未成功');
    return;
  }

  if (act === 'fill-prompt') {
    const prm = state.prompts.find((p) => p.id === btn.dataset.id);
    if (!prm) return;
    const filled = fillTavernChatInput(prm.content || '');
    if (filled) {
      showToast(`已将「${prm.name || '提示词'}」填入聊天输入框`);
      if (isMobileViewport()) closeDrawer();
    } else {
      await copyTextSafe(prm.content || '');
      showToast('未找到聊天输入框，已为您复制到剪贴板');
    }
    return;
  }
}

// ============================================================================
// 打开 / 关闭取书窗与挂载主界面
// ============================================================================
export async function openDrawer() {
  ensureMounted();
  state.open = true;
  rootEl.hidden = false;
  applyThemeAttr();
  updateFabVisibilityAndPosition();
  applyDesktopWindowPos();

  if (!prefs.baseUrl.trim() || !prefs.token.trim()) {
    renderAll();
    return;
  }

  await syncLocalTavernCharacters({ forceReload: false });
  if (!state.loadedOnce) {
    await refreshLibraryData();
  } else {
    renderAll();
    if (!state.loading) {
      refreshLibraryData({ silent: true }).catch(() => {});
    }
  }
}

export function closeDrawer() {
  state.open = false;
  if (rootEl) rootEl.hidden = true;
  updateFabVisibilityAndPosition();
}

export function toggleDrawer() {
  if (state.open) closeDrawer();
  else openDrawer();
}

function ensureMounted() {
  if (rootEl) return;

  // 1. 悬浮贴边「笺」字小印章
  fabEl = document.createElement('button');
  fabEl.type = 'button';
  fabEl.id = 'cj-drawer-fab';
  fabEl.className = 'cj-drawer-fab';
  fabEl.dataset.cjTheme = prefs.theme;
  fabEl.title = '打开藏笺 · 书匣取书浮窗（可拖动贴边）';
  fabEl.setAttribute('aria-label', '打开藏笺 · 书匣取书浮窗');
  fabEl.innerHTML = `<span class="cj-drawer-fab__inner">笺</span>`;
  bindFabDrag(fabEl);
  document.body.appendChild(fabEl);

  // 2. 纸面轻提示
  toastEl = document.createElement('div');
  toastEl.id = 'cj-drawer-toast';
  toastEl.className = 'cj-drawer-toast';
  toastEl.dataset.cjTheme = prefs.theme;
  toastEl.setAttribute('role', 'status');
  toastEl.hidden = true;
  document.body.appendChild(toastEl);

  // 3. 取书窗主面板
  rootEl = document.createElement('div');
  rootEl.id = 'cj-drawer-root';
  rootEl.className = 'cj-drawer-root';
  rootEl.dataset.cjTheme = prefs.theme;
  rootEl.hidden = true;
  rootEl.innerHTML = `
    <div class="cj-drawer-scrim" data-cj-act="close"></div>
    <section class="cj-drawer-panel" role="dialog" aria-label="藏笺 · 书匣">
      <header class="cj-drawer-head">
        <div class="cj-drawer-brand">
          <span class="cj-drawer-brand__seal">✦</span>
          <span class="cj-drawer-brand__title">藏笺 · 书匣</span>
        </div>
        <div class="cj-drawer-head__acts">
          <button type="button" class="cj-drawer-link-btn" data-cj-act="refresh" title="刷新书目">刷新</button>
          <button type="button" class="cj-drawer-link-btn" data-cj-act="toggle-theme" title="${escapeHtml(THEME_NEXT_TITLES[prefs.theme] || '切换外观')}">${escapeHtml(THEME_LABELS[prefs.theme] || '随馆')}</button>
          <button type="button" class="cj-drawer-link-btn cj-drawer-close-btn" data-cj-act="close" aria-label="关闭取书浮窗">
            <svg viewBox="0 0 12 12" width="11" height="11" fill="none" aria-hidden="true">
              <path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>
            </svg>
          </button>
        </div>
      </header>

      <nav class="cj-drawer-tabs" aria-label="取书分卷"></nav>

      <div class="cj-drawer-toolbar">
        <div class="cj-drawer-search-row">
          <div class="cj-drawer-search-wrap">
            <span class="cj-drawer-search-icon" aria-hidden="true">
              <svg viewBox="0 0 14 14" width="12" height="12" fill="none">
                <circle cx="6.1" cy="6.1" r="4.3" stroke="currentColor" stroke-width="1.25"/>
                <path d="M9.4 9.4L12.3 12.3" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/>
              </svg>
            </span>
            <input class="cj-drawer-search" type="text" autocomplete="off" placeholder="检索…" aria-label="检索藏笺藏品" />
            <button type="button" class="cj-drawer-search-clear" data-cj-act="clear-search" hidden aria-label="清空检索">×</button>
          </div>
        </div>
        <div class="cj-drawer-chips"></div>
      </div>

      <div class="cj-drawer-body"></div>
    </section>
  `;

  document.body.appendChild(rootEl);

  panelEl = rootEl.querySelector('.cj-drawer-panel');
  tabsEl = rootEl.querySelector('.cj-drawer-tabs');
  searchInputEl = rootEl.querySelector('.cj-drawer-search');
  searchClearEl = rootEl.querySelector('.cj-drawer-search-clear');
  chipsEl = rootEl.querySelector('.cj-drawer-chips');
  bodyEl = rootEl.querySelector('.cj-drawer-body');

  bindDesktopWindowDrag(rootEl.querySelector('.cj-drawer-head'));
  rootEl.addEventListener('click', handleDrawerClick);
  rootEl.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target?.matches?.('[role="button"][data-cj-act]')) {
      e.preventDefault();
      e.target.click();
    }
  });

  // 中文输入法保护：组词期间绝不重建输入框
  searchInputEl.addEventListener('compositionstart', () => {
    isComposingSearch = true;
  });
  searchInputEl.addEventListener('compositionend', () => {
    isComposingSearch = false;
    state.searchByTab[state.tab] = searchInputEl.value;
    if (searchClearEl) searchClearEl.hidden = !searchInputEl.value;
    renderBody();
  });
  searchInputEl.addEventListener('input', () => {
    state.searchByTab[state.tab] = searchInputEl.value;
    if (searchClearEl) searchClearEl.hidden = !searchInputEl.value;
    if (!isComposingSearch) renderBody();
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (cleanerCtrl?.isOpen()) {
        cleanerCtrl.close();
        return;
      }
      if (state.open) {
        closeDrawer();
      }
    }
  });

  window.addEventListener('resize', () => {
    updateFabVisibilityAndPosition();
    if (state.open) applyDesktopWindowPos();
  });

  syncSettingsInputs();
  renderAll();
}

// ============================================================================
// 酒馆顶部扩展设置面板挂载（集中收口连接配置与三大模块独立开关）
// ============================================================================
async function mountExtensionSettingsPanel() {
  if (document.querySelector('.cj-drawer-ext-settings')) return true;
  const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
  if (!host) return false;

  let html = '';
  try {
    const settingsUrl = new URL('./settings.html', import.meta.url).href;
    const res = await fetch(settingsUrl);
    if (res.ok) html = await res.text();
  } catch (_) {}
  if (!html) return false;

  const wrap = document.createElement('div');
  wrap.innerHTML = html.trim();
  const rootNode = wrap.firstElementChild;
  if (!rootNode) return false;
  host.appendChild(rootNode);

  const urlInp = document.getElementById('cj-drawer-ext-url');
  const tokInp = document.getElementById('cj-drawer-ext-token');
  const linkToggleBtn = document.getElementById('cj-drawer-ext-link-toggle');
  const toggleSecretBtn = document.getElementById('cj-drawer-ext-toggle-secret');
  const showFabChk = document.getElementById('cj-drawer-ext-show-fab');
  const enhancePersonaChk = document.getElementById('cj-drawer-ext-enhance-persona');
  const enableCleanerChk = document.getElementById('cj-drawer-ext-enable-cleaner');
  const saveTestBtn = document.getElementById('cj-drawer-ext-save-test');
  const openBtn = document.getElementById('cj-drawer-ext-open');
  const openCleanerBtn = document.getElementById('cj-drawer-ext-open-cleaner');
  const resetFabBtn = document.getElementById('cj-drawer-ext-reset-fab');
  const statusEl = document.getElementById('cj-drawer-ext-status');

  const setStatus = (text, tone = '') => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.dataset.tone = tone;
    statusEl.hidden = !text;
  };

  extLinkFormExpanded = null;
  syncSettingsInputs();

  linkToggleBtn?.addEventListener('click', () => {
    setExtLinkFormExpanded(!extLinkFormExpanded);
  });

  toggleSecretBtn?.addEventListener('click', () => {
    if (!tokInp) return;
    const nextType = tokInp.type === 'password' ? 'text' : 'password';
    tokInp.type = nextType;
    toggleSecretBtn.textContent = nextType === 'password' ? '显示' : '隐藏';
  });

  showFabChk?.addEventListener('change', () => {
    prefs.showFab = Boolean(showFabChk.checked);
    savePrefs();
    if (!prefs.showFab && state.open) closeDrawer();
    syncSettingsInputs();
  });

  enhancePersonaChk?.addEventListener('change', () => {
    const meta = getMetaStore();
    meta.ui.enhancedEnabled = Boolean(enhancePersonaChk.checked);
    saveMetaStore();
    schedulePersonaPanelRender(10);
  });

  enableCleanerChk?.addEventListener('change', () => {
    prefs.enableCleaner = Boolean(enableCleanerChk.checked);
    savePrefs();
    if (!prefs.enableCleaner && cleanerCtrl?.isOpen()) cleanerCtrl.close();
    syncSettingsInputs();
  });

  openCleanerBtn?.addEventListener('click', () => {
    const ctrl = ensureCleanerCtrl();
    applyThemeAttr();
    ctrl.open();
  });

  saveTestBtn?.addEventListener('click', async () => {
    const candidateUrl = normalizeBaseUrl(urlInp?.value || '');
    const candidateTok = (tokInp?.value || '').trim();
    const changedCreds = candidateUrl !== prefs.baseUrl || candidateTok !== prefs.token;
    prefs.baseUrl = candidateUrl;
    prefs.token = candidateTok;
    savePrefs();
    if (changedCreds) {
      clearThumbCache();
      state.loadedOnce = false;
    }
    syncSettingsInputs();

    if (!candidateUrl || !candidateTok) {
      setStatus('已保存设置。如需连通藏笺，请补全地址与书匣访问口令。', 'err');
      return;
    }

    setStatus('已保存，正在测试藏笺连接…');
    try {
      const [cardsRes, wbRes, prmRes, perRes] = await Promise.all([
        drawerGetJson('/api/v1/tavern/drawer/cards?page=1&pageSize=1', { baseUrl: candidateUrl, token: candidateTok }),
        drawerGetJson('/api/v1/tavern/drawer/worldbooks', { baseUrl: candidateUrl, token: candidateTok }),
        drawerGetJson('/api/v1/tavern/drawer/prompts', { baseUrl: candidateUrl, token: candidateTok }),
        drawerGetJson('/api/v1/tavern/drawer/personas', { baseUrl: candidateUrl, token: candidateTok }),
      ]);
      const cardTotal = cardsRes.meta?.total ?? (cardsRes.data?.length || 0);
      setStatus(
        `已连通 · 角色 ${cardTotal} · 世界书 ${wbRes.data?.length || 0} · 提示词 ${prmRes.data?.length || 0} · 人设 ${perRes.data?.length || 0}`,
        'ok'
      );
      setExtLinkFormExpanded(false);
      if (state.open) {
        refreshLibraryData({ silent: true }).catch(() => {});
      }
    } catch (err) {
      setStatus(`已保存设置，但测试连接未通：${err.message || '连接未成功'}`, 'err');
    }
  });

  openBtn?.addEventListener('click', () => {
    openDrawer();
  });

  resetFabBtn?.addEventListener('click', () => {
    prefs.fabPosDesktop = null;
    prefs.fabPosMobile = null;
    prefs.showFab = true;
    savePrefs();
    syncSettingsInputs();
    setStatus('悬浮印章已归位。', 'ok');
  });

  return true;
}

function bootExtension() {
  ensureMounted();
  mountExtensionSettingsPanel();
  initPersonaPanelEnhancer({
    getPrefs: () => prefs,
    applyThemeToSurface: (el) => applyThemeOnSurface(el, detectTavernSurfaceGuard()),
    drawerGetJson,
    drawerPostJson,
    drawerFetchRaw,
    saveBlobFileSmart,
    showToast,
    openDrawerSettings: () => {
      openExtensionSettingsPanel();
    },
    refreshDrawerLibrary: async () => {
      if (state.loadedOnce || state.open) {
        await refreshLibraryData({ silent: true });
      }
    },
    onTavernPersonasChanged: () => {},
  });

  // 若酒馆宿主异步挂载扩展设置栏，短轮询兜底挂载一次即可，不常驻消耗性能
  let tries = 0;
  const timer = setInterval(async () => {
    tries += 1;
    const settingsOk = await mountExtensionSettingsPanel();
    if (settingsOk || tries >= 25) {
      clearInterval(timer);
    }
  }, 400);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootExtension, { once: true });
} else {
  bootExtension();
}
