// ============================================================================
// 藏笺 · 书匣 — 酒馆 User 人设管理核心引擎与纯 JS 摘要工具（纯原创 · 零外部依赖）
// 独立人设 + 平铺系列 · 印象短签 · 常驻场景置顶 · 默认问号假头像自动识别 · 双向互通引擎
// ============================================================================

const LOCAL_META_KEY = 'cangjian_persona_meta_v1';
const DUMMY_CACHE_KEY = 'cangjian_persona_dummy_avatars_v1';
const EXT_SETTINGS_KEY = 'cangjian_persona_v1';

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

// 零依赖纯 JS SHA-256（兼容手机局域网非 HTTPS 环境下无 crypto.subtle 的场景）
export function sha256BytesHex(input) {
  const bytes =
    input instanceof Uint8Array
      ? input
      : input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : ArrayBuffer.isView(input)
          ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
          : new Uint8Array(0);
  const len = bytes.length;
  const totalBlocks = (len + 9 + 63) >> 6;
  const buf = new Uint8Array(totalBlocks << 6);
  buf.set(bytes);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  const bitHi = Math.floor(len / 0x20000000);
  const bitLo = (len << 3) >>> 0;
  view.setUint32(buf.length - 8, bitHi, false);
  view.setUint32(buf.length - 4, bitLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < buf.length; off += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(off + (i << 2), false);
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, '0')).join('');
}

export function sha256TextHex(text) {
  return sha256BytesHex(new TextEncoder().encode(String(text ?? '')));
}

let stPersonasMod = null;
let stScriptMod = null;
let stModsProbed = false;

export async function ensureStModules() {
  if (stModsProbed) return { personasMod: stPersonasMod, scriptMod: stScriptMod };
  stModsProbed = true;
  try {
    stPersonasMod = await import('../../../personas.js');
  } catch (_) {
    stPersonasMod = null;
  }
  try {
    stScriptMod = await import('../../../../script.js');
  } catch (_) {
    stScriptMod = null;
  }
  return { personasMod: stPersonasMod, scriptMod: stScriptMod };
}

export function getStContext() {
  try {
    return window.SillyTavern?.getContext?.() || null;
  } catch (_) {
    return null;
  }
}

export function getPowerUser() {
  const ctx = getStContext();
  return ctx?.powerUserSettings || window.power_user || null;
}

export function getChatMetadata() {
  const ctx = getStContext();
  return ctx?.chatMetadata || stScriptMod?.chat_metadata || window.chat_metadata || null;
}

export function getActiveUserAvatar() {
  if (stPersonasMod && typeof stPersonasMod.user_avatar === 'string' && stPersonasMod.user_avatar) {
    return stPersonasMod.user_avatar;
  }
  const selectedDom = document.querySelector('#user_avatar_block .avatar-container.selected');
  const domId = selectedDom?.getAttribute('data-avatar-id');
  if (domId) return domId;
  const ctx = getStContext();
  if (typeof ctx?.userAvatar === 'string' && ctx.userAvatar) return ctx.userAvatar;
  if (typeof window.user_avatar === 'string' && window.user_avatar) return window.user_avatar;
  return '';
}

export function saveTavernSettings() {
  const ctx = getStContext();
  const fn = ctx?.saveSettingsDebounced || stScriptMod?.saveSettingsDebounced || window.saveSettingsDebounced;
  if (typeof fn === 'function') fn();
}

export function saveTavernChatMetadata() {
  const ctx = getStContext();
  const fn = ctx?.saveMetadataDebounced || window.saveMetadataDebounced;
  if (typeof fn === 'function') fn();
}

export async function buildStHeaders({ multipart = false } = {}) {
  const ctx = getStContext();
  let headers = {};
  try {
    const fn = ctx?.getRequestHeaders || stScriptMod?.getRequestHeaders || window.getRequestHeaders;
    const raw = typeof fn === 'function' ? fn(multipart ? { omitContentType: true } : undefined) : null;
    if (raw && typeof raw === 'object') headers = { ...raw };
  } catch (_) {}

  const hasCsrf = Object.keys(headers).some((k) => k.toLowerCase() === 'x-csrf-token');
  if (!hasCsrf) {
    for (const ep of ['/csrf-token', '/api/csrf-token']) {
      try {
        const r = await fetch(ep, { credentials: 'same-origin' });
        if (r.ok) {
          const d = await r.json();
          if (d?.token) {
            headers['X-CSRF-Token'] = d.token;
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
  } else if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

// ============================================================================
// 元数据存储（系列 series 与印象短签 shortTags 严格分离，不写入人设正文、零字数损耗）
// 同时保存在酒馆服务端 extensionSettings 与浏览器本地镜像，双端不丢
// ============================================================================
function createDefaultMeta() {
  return {
    version: 2,
    updatedAt: 0,
    ui: {
      enhancedEnabled: true,
      seriesPinned: true,
      wideLeft: false,
      sortOrder: 'recent_desc', // 'recent_desc' | 'name_asc' | 'name_desc' | 'bound_first'
      collapsedSeries: [],
      pinnedSeries: [],
    },
    seriesList: [],
    items: {},
  };
}

function sanitizeMeta(raw) {
  const base = createDefaultMeta();
  if (!raw || typeof raw !== 'object') return base;
  base.updatedAt = Number(raw.updatedAt) || 0;

  if (raw.ui && typeof raw.ui === 'object') {
    base.ui.enhancedEnabled = raw.ui.enhancedEnabled !== false;
    base.ui.wideLeft = Boolean(raw.ui.wideLeft);
    const validSorts = ['recent_desc', 'name_asc', 'name_desc', 'bound_first'];
    if (raw.ui.sortOrder === 'series_asc') {
      base.ui.sortOrder = 'recent_desc';
      base.ui.seriesPinned = true;
    } else {
      base.ui.sortOrder = validSorts.includes(raw.ui.sortOrder) ? raw.ui.sortOrder : 'recent_desc';
      base.ui.seriesPinned = raw.ui.seriesPinned !== false;
    }
    if (Array.isArray(raw.ui.collapsedSeries)) {
      base.ui.collapsedSeries = Array.from(
        new Set(raw.ui.collapsedSeries.map((s) => String(s ?? '').trim()).filter(Boolean))
      );
    }
    if (Array.isArray(raw.ui.pinnedSeries)) {
      base.ui.pinnedSeries = Array.from(
        new Set(raw.ui.pinnedSeries.map((s) => String(s ?? '').trim()).filter(Boolean))
      );
    }
  }

  const seriesSet = new Set();
  if (Array.isArray(raw.seriesList)) {
    raw.seriesList.forEach((s) => {
      const t = String(s ?? '').trim();
      if (t) seriesSet.add(t);
    });
  }

  if (raw.items && typeof raw.items === 'object') {
    for (const [avatarId, entry] of Object.entries(raw.items)) {
      if (!avatarId || !entry || typeof entry !== 'object') continue;
      const series = String(entry.series ?? '').trim();
      if (series) seriesSet.add(series);
      const shortTags = [];
      const seenTags = new Set();
      if (Array.isArray(entry.shortTags)) {
        for (const tag of entry.shortTags) {
          const clean = String(tag ?? '').trim();
          if (clean && !seenTags.has(clean)) {
            seenTags.add(clean);
            shortTags.push(clean);
          }
        }
      }
      const cangjianId = String(entry.cangjianId ?? '').trim();
      const touchedAt = Number(entry.touchedAt) || 0;
      const syncedLocalAvatarSig = String(entry.syncedLocalAvatarSig ?? '').trim();
      const syncedCjAvatarSha = String(entry.syncedCjAvatarSha ?? '').trim();
      if (series || shortTags.length || cangjianId || touchedAt > 0 || syncedLocalAvatarSig || syncedCjAvatarSha) {
        base.items[avatarId] = {
          series,
          shortTags,
          cangjianId,
          touchedAt,
          syncedLocalAvatarSig,
          syncedCjAvatarSha,
          updatedAt: Number(entry.updatedAt) || 0,
        };
      }
    }
  }

  base.seriesList = Array.from(seriesSet);
  if (Array.isArray(raw.ui?.collapsedSeries)) {
    const collapsed = new Set(raw.ui.collapsedSeries.map((s) => String(s ?? '').trim()).filter(Boolean));
    base.ui.collapsedSeries = base.seriesList.filter((name) => collapsed.has(name));
  }
  if (Array.isArray(raw.ui?.pinnedSeries)) {
    const validSeries = new Set(base.seriesList);
    base.ui.pinnedSeries = base.ui.pinnedSeries.filter((name) => validSeries.has(name));
  }
  return base;
}

let cachedMeta = null;

export function getMetaStore() {
  const ctx = getStContext();
  const extRoot = ctx?.extensionSettings || window.extension_settings || null;
  const serverRaw = extRoot?.[EXT_SETTINGS_KEY] || null;

  let localRaw = null;
  try {
    const txt = window.localStorage.getItem(LOCAL_META_KEY);
    if (txt) localRaw = JSON.parse(txt);
  } catch (_) {}

  if (!cachedMeta) {
    const sMeta = sanitizeMeta(serverRaw);
    const lMeta = sanitizeMeta(localRaw);
    cachedMeta = (sMeta.updatedAt || 0) >= (lMeta.updatedAt || 0) ? sMeta : lMeta;
    // 合并另一侧可能独有的条目，防止任何一端漏数据
    const other = cachedMeta === sMeta ? lMeta : sMeta;
    for (const [k, v] of Object.entries(other.items)) {
      const cur = cachedMeta.items[k];
      if (!cur || (v.updatedAt || 0) > (cur.updatedAt || 0)) {
        cachedMeta.items[k] = v;
        if (v.series && !cachedMeta.seriesList.includes(v.series)) {
          cachedMeta.seriesList.push(v.series);
        }
      }
    }
    if (extRoot && !extRoot[EXT_SETTINGS_KEY]) {
      extRoot[EXT_SETTINGS_KEY] = cachedMeta;
    }
  }
  return cachedMeta;
}

export function saveMetaStore() {
  const meta = getMetaStore();
  meta.updatedAt = Date.now();
  try {
    window.localStorage.setItem(LOCAL_META_KEY, JSON.stringify(meta));
  } catch (_) {}
  const ctx = getStContext();
  const extRoot = ctx?.extensionSettings || window.extension_settings || null;
  if (extRoot && typeof extRoot === 'object') {
    extRoot[EXT_SETTINGS_KEY] = JSON.parse(JSON.stringify(meta));
    saveTavernSettings();
  }
}

export function getPersonaMeta(avatarId) {
  const meta = getMetaStore();
  const row = meta.items[avatarId];
  return {
    series: row?.series || '',
    shortTags: Array.isArray(row?.shortTags) ? [...row.shortTags] : [],
    cangjianId: row?.cangjianId || '',
    touchedAt: Number(row?.touchedAt) || 0,
    syncedLocalAvatarSig: row?.syncedLocalAvatarSig || '',
    syncedCjAvatarSha: row?.syncedCjAvatarSha || '',
  };
}

export function updatePersonaMeta(avatarId, patch) {
  if (!avatarId) return;
  const meta = getMetaStore();
  const prev = meta.items[avatarId] || {
    series: '',
    shortTags: [],
    cangjianId: '',
    touchedAt: 0,
    syncedLocalAvatarSig: '',
    syncedCjAvatarSha: '',
    updatedAt: 0,
  };
  const nextSeries = patch.series !== undefined ? String(patch.series ?? '').trim() : prev.series;
  let nextTags = prev.shortTags;
  if (Array.isArray(patch.shortTags)) {
    const seen = new Set();
    nextTags = [];
    for (const t of patch.shortTags) {
      const clean = String(t ?? '').trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        nextTags.push(clean);
      }
    }
  }
  const nextCjId = patch.cangjianId !== undefined ? String(patch.cangjianId ?? '').trim() : prev.cangjianId;
  const nextTouchedAt = patch.touchedAt !== undefined ? Number(patch.touchedAt) || 0 : Number(prev.touchedAt) || 0;
  const clearedLink = patch.cangjianId !== undefined && !nextCjId;
  const nextLocalAvSig =
    patch.syncedLocalAvatarSig !== undefined
      ? String(patch.syncedLocalAvatarSig ?? '').trim()
      : clearedLink
        ? ''
        : prev.syncedLocalAvatarSig || '';
  const nextCjAvSha =
    patch.syncedCjAvatarSha !== undefined
      ? String(patch.syncedCjAvatarSha ?? '').trim()
      : clearedLink
        ? ''
        : prev.syncedCjAvatarSha || '';

  if (nextCjId && patch.cangjianId !== undefined && patch.relink) {
    for (const [otherId, entry] of Object.entries(meta.items)) {
      if (otherId !== avatarId && entry && entry.cangjianId === nextCjId) {
        entry.cangjianId = '';
        entry.syncedLocalAvatarSig = '';
        entry.syncedCjAvatarSha = '';
        entry.updatedAt = Date.now();
        if (!entry.series && (!entry.shortTags || !entry.shortTags.length) && !(entry.touchedAt > 0)) {
          delete meta.items[otherId];
        }
      }
    }
  }

  if (nextSeries && !meta.seriesList.includes(nextSeries)) {
    meta.seriesList.push(nextSeries);
  }

  if (!nextSeries && !nextTags.length && !nextCjId && !(nextTouchedAt > 0) && !nextLocalAvSig && !nextCjAvSha) {
    delete meta.items[avatarId];
  } else {
    meta.items[avatarId] = {
      series: nextSeries,
      shortTags: nextTags,
      cangjianId: nextCjId,
      touchedAt: nextTouchedAt,
      syncedLocalAvatarSig: nextLocalAvSig,
      syncedCjAvatarSha: nextCjAvSha,
      updatedAt: Date.now(),
    };
  }
  saveMetaStore();
}

export function touchPersonaTimestamp(avatarId, ts = Date.now()) {
  if (!avatarId) return;
  updatePersonaMeta(avatarId, { touchedAt: Number(ts) || Date.now() });
}

export function togglePinSeries(seriesName) {
  const clean = String(seriesName ?? '').trim();
  if (!clean) return false;
  const meta = getMetaStore();
  if (!Array.isArray(meta.ui.pinnedSeries)) meta.ui.pinnedSeries = [];
  if (!meta.seriesList.includes(clean)) meta.seriesList.push(clean);
  const idx = meta.ui.pinnedSeries.indexOf(clean);
  let pinned = false;
  if (idx >= 0) {
    meta.ui.pinnedSeries.splice(idx, 1);
    pinned = false;
  } else {
    meta.ui.pinnedSeries.push(clean);
    pinned = true;
  }
  saveMetaStore();
  return pinned;
}

export function isSeriesPinnedTop(seriesName) {
  const clean = String(seriesName ?? '').trim();
  if (!clean) return false;
  const meta = getMetaStore();
  return Array.isArray(meta.ui.pinnedSeries) && meta.ui.pinnedSeries.includes(clean);
}

export function setAllSeriesCollapsed(seriesNames, collapsed = true) {
  const meta = getMetaStore();
  if (!collapsed) {
    meta.ui.collapsedSeries = [];
  } else {
    const next = new Set(Array.isArray(meta.ui.collapsedSeries) ? meta.ui.collapsedSeries : []);
    for (const s of seriesNames || []) {
      const clean = String(s ?? '').trim();
      if (clean) next.add(clean);
    }
    meta.ui.collapsedSeries = Array.from(next);
  }
  saveMetaStore();
}

export function toggleCollapsedSeries(seriesName) {
  const clean = String(seriesName ?? '').trim();
  if (!clean) return false;
  const meta = getMetaStore();
  if (!Array.isArray(meta.ui.collapsedSeries)) meta.ui.collapsedSeries = [];
  const idx = meta.ui.collapsedSeries.indexOf(clean);
  let collapsed = false;
  if (idx >= 0) {
    meta.ui.collapsedSeries.splice(idx, 1);
    collapsed = false;
  } else {
    meta.ui.collapsedSeries.push(clean);
    collapsed = true;
  }
  saveMetaStore();
  return collapsed;
}

export function isSeriesCollapsed(seriesName) {
  const clean = String(seriesName ?? '').trim();
  if (!clean) return false;
  const meta = getMetaStore();
  return Array.isArray(meta.ui.collapsedSeries) && meta.ui.collapsedSeries.includes(clean);
}

export function findDuplicateCangjianBindings(localItems) {
  const byCjId = new Map();
  for (const it of localItems || []) {
    const cid = String(it?.cangjianId || '').trim();
    if (!cid) continue;
    if (!byCjId.has(cid)) byCjId.set(cid, []);
    byCjId.get(cid).push(it);
  }
  const dups = [];
  for (const [cangjianId, members] of byCjId.entries()) {
    if (members.length > 1) dups.push({ cangjianId, members });
  }
  return dups;
}

export function ensureSeriesExists(seriesName) {
  const clean = String(seriesName ?? '').trim();
  if (!clean) return '';
  const meta = getMetaStore();
  if (!meta.seriesList.includes(clean)) {
    meta.seriesList.push(clean);
    saveMetaStore();
  }
  return clean;
}

export function renameSeries(oldName, newName) {
  const from = String(oldName ?? '').trim();
  const to = String(newName ?? '').trim();
  if (!from || !to || from === to) return false;
  const meta = getMetaStore();
  meta.seriesList = Array.from(new Set(meta.seriesList.map((s) => (s === from ? to : s))));
  if (Array.isArray(meta.ui.collapsedSeries) && meta.ui.collapsedSeries.includes(from)) {
    meta.ui.collapsedSeries = Array.from(new Set(meta.ui.collapsedSeries.map((name) => (name === from ? to : name))));
  }
  if (Array.isArray(meta.ui.pinnedSeries) && meta.ui.pinnedSeries.includes(from)) {
    meta.ui.pinnedSeries = Array.from(new Set(meta.ui.pinnedSeries.map((name) => (name === from ? to : name))));
  }
  if (!meta.seriesList.includes(to)) meta.seriesList.push(to);
  const now = Date.now();
  for (const row of Object.values(meta.items)) {
    if (row.series === from) {
      row.series = to;
      row.updatedAt = now;
    }
  }
  saveMetaStore();
  return true;
}

export function dissolveSeries(seriesName) {
  const target = String(seriesName ?? '').trim();
  if (!target) return false;
  const meta = getMetaStore();
  if (Array.isArray(meta.ui.collapsedSeries)) {
    meta.ui.collapsedSeries = meta.ui.collapsedSeries.filter((name) => name !== target);
  }
  if (Array.isArray(meta.ui.pinnedSeries)) {
    meta.ui.pinnedSeries = meta.ui.pinnedSeries.filter((name) => name !== target);
  }
  meta.seriesList = meta.seriesList.filter((s) => s !== target);
  const now = Date.now();
  for (const [id, row] of Object.entries(meta.items)) {
    if (row.series === target) {
      row.series = '';
      row.updatedAt = now;
      if (!row.shortTags?.length && !row.cangjianId && !(row.touchedAt > 0) && !row.syncedLocalAvatarSig && !row.syncedCjAvatarSha) {
        delete meta.items[id];
      }
    }
  }
  saveMetaStore();
  return true;
}

export function getAllSeriesNames() {
  const meta = getMetaStore();
  const set = new Set(meta.seriesList);
  for (const row of Object.values(meta.items)) {
    if (row?.series) set.add(row.series);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}

export function getOrderedSeriesNames(extraNames = []) {
  const meta = getMetaStore();
  const set = new Set(meta.seriesList);
  for (const row of Object.values(meta.items)) {
    if (row?.series) set.add(row.series);
  }
  for (const extra of extraNames || []) {
    const clean = String(extra ?? '').trim();
    if (clean) set.add(clean);
  }
  const pinnedOrder = Array.isArray(meta.ui.pinnedSeries) ? meta.ui.pinnedSeries.filter((s) => set.has(s)) : [];
  const pinnedSet = new Set(pinnedOrder);
  const rest = Array.from(set)
    .filter((s) => !pinnedSet.has(s))
    .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  return [...pinnedOrder, ...rest];
}

// ============================================================================
// 默认黑底问号头像（img/ai4.png）像素级自动识别（无真头像自动隐藏问号方块，真头像正常显示）
// ============================================================================
let defaultAvatarSig = null;
let defaultSigPromise = null;
const dummyAvatarCache = new Map(); // avatarId -> boolean (true = 默认黑问号假头像)
const probingAvatars = new Set();
const localAvatarSigCache = new Map(); // avatarId -> sha256 hex of /User Avatars/<avatarId>

export function invalidateLocalAvatarSigCache(avatarId) {
  if (!avatarId) localAvatarSigCache.clear();
  else localAvatarSigCache.delete(avatarId);
}

export async function computeLocalAvatarSig(avatarId, { force = false } = {}) {
  if (!avatarId) return '';
  if (!force && localAvatarSigCache.has(avatarId)) return localAvatarSigCache.get(avatarId);
  try {
    const res = await fetch(`/User Avatars/${encodeURIComponent(avatarId)}`, {
      credentials: 'same-origin',
      cache: 'no-cache',
    });
    if (!res.ok) return '';
    const buf = await res.arrayBuffer();
    if (!buf || !buf.byteLength) return '';
    const hex = sha256BytesHex(new Uint8Array(buf));
    localAvatarSigCache.set(avatarId, hex);
    return hex;
  } catch (_) {
    return '';
  }
}

export async function compareAvatarVisualSimilarity(localAvatarId, cjAvatarBlob) {
  if (!localAvatarId || !cjAvatarBlob) return { comparable: false, same: true };
  let objUrl = '';
  try {
    objUrl = URL.createObjectURL(cjAvatarBlob);
    const [localImg, cjImg] = await Promise.all([
      loadImageElement(getPersonaThumbUrl(localAvatarId)).catch(() =>
        loadImageElement(`/User Avatars/${encodeURIComponent(localAvatarId)}`)
      ),
      loadImageElement(objUrl),
    ]);
    const sigA = computeImageSignature12(localImg);
    const sigB = computeImageSignature12(cjImg);
    if (!sigA || !sigB || sigA.length !== sigB.length) return { comparable: false, same: true };
    let diff = 0;
    for (let i = 0; i < sigA.length; i += 1) diff += Math.abs(sigA[i] - sigB[i]);
    const mad = diff / sigA.length;
    return { comparable: true, same: mad < 18, mad };
  } catch (_) {
    return { comparable: false, same: true };
  } finally {
    if (objUrl) {
      try {
        URL.revokeObjectURL(objUrl);
      } catch (_) {}
    }
  }
}

function loadDummyCacheFromStorage() {
  try {
    const raw = window.localStorage.getItem(DUMMY_CACHE_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw);
    if (obj && typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'boolean') dummyAvatarCache.set(k, v);
      }
    }
  } catch (_) {}
}
loadDummyCacheFromStorage();

function persistDummyCache() {
  try {
    const obj = {};
    for (const [k, v] of dummyAvatarCache.entries()) obj[k] = v;
    window.localStorage.setItem(DUMMY_CACHE_KEY, JSON.stringify(obj));
  } catch (_) {}
}

function computeImageSignature12(img) {
  const size = 12;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const c2d = canvas.getContext('2d', { willReadFrequently: true });
  if (!c2d) return null;
  c2d.fillStyle = '#000';
  c2d.fillRect(0, 0, size, size);
  c2d.drawImage(img, 0, 0, size, size);
  const data = c2d.getImageData(0, 0, size, size).data;
  const sig = new Uint8Array(size * size);
  for (let i = 0; i < size * size; i += 1) {
    const o = i * 4;
    const a = data[o + 3] / 255;
    const lum = (data[o] * 0.299 + data[o + 1] * 0.587 + data[o + 2] * 0.114) * a;
    sig[i] = Math.round(lum);
  }
  return sig;
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('img load failed'));
    img.src = src;
  });
}

async function ensureDefaultAvatarSig() {
  if (defaultAvatarSig) return defaultAvatarSig;
  if (defaultSigPromise) return defaultSigPromise;
  defaultSigPromise = (async () => {
    const candidates = [stScriptMod?.default_user_avatar, '/img/ai4.png', 'img/ai4.png'].filter(Boolean);
    for (const url of candidates) {
      try {
        const img = await loadImageElement(url);
        const sig = computeImageSignature12(img);
        if (sig) {
          defaultAvatarSig = sig;
          return sig;
        }
      } catch (_) {}
    }
    return null;
  })();
  return defaultSigPromise;
}

export function getPersonaThumbUrl(avatarId) {
  if (!avatarId) return '';
  try {
    const fn = stScriptMod?.getThumbnailUrl || window.getThumbnailUrl;
    if (typeof fn === 'function') return fn('persona', avatarId);
  } catch (_) {}
  return `/thumbnail?type=persona&file=${encodeURIComponent(avatarId)}`;
}

export function isKnownDummyAvatar(avatarId) {
  if (!avatarId || avatarId === 'user-default.png') return true;
  if (dummyAvatarCache.has(avatarId)) return dummyAvatarCache.get(avatarId);
  // 尚未完成像素探测前：形如 1731234567-.png 的空白新建人设先默认视作默认头像避免黑问号闪烁，探测完如是真头像立刻自动补显
  return /^\d+-\.png$/i.test(avatarId);
}

export function invalidateAvatarDummyCache(avatarId) {
  if (!avatarId) {
    dummyAvatarCache.clear();
  } else {
    dummyAvatarCache.delete(avatarId);
  }
  invalidateLocalAvatarSigCache(avatarId);
  persistDummyCache();
}

export async function probeDummyAvatars(avatarIds, onChanged) {
  const baseSig = await ensureDefaultAvatarSig();
  if (!baseSig) return;
  const queue = avatarIds.filter((id) => id && !dummyAvatarCache.has(id) && !probingAvatars.has(id));
  if (!queue.length) return;

  let changed = false;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (cursor < queue.length) {
      const id = queue[cursor];
      cursor += 1;
      probingAvatars.add(id);
      try {
        const prevGuess = isKnownDummyAvatar(id);
        const img = await loadImageElement(getPersonaThumbUrl(id));
        const sig = computeImageSignature12(img);
        let isDummy = false;
        if (sig) {
          let diff = 0;
          for (let i = 0; i < sig.length; i += 1) diff += Math.abs(sig[i] - baseSig[i]);
          const mad = diff / sig.length;
          isDummy = mad < 14;
        }
        dummyAvatarCache.set(id, isDummy);
        if (isDummy !== prevGuess) changed = true;
      } catch (_) {
        dummyAvatarCache.set(id, true);
      } finally {
        probingAvatars.delete(id);
      }
    }
  });

  await Promise.all(workers);
  persistDummyCache();
  if (changed && typeof onChanged === 'function') onChanged();
}

// ============================================================================
// 角色 / 群聊 / 当前聊天场景解析 & 三级场景感知动态置顶（严格遵循需求 4.1 / 4.2 / 4.3）
// ============================================================================
export function getSceneSnapshot() {
  const ctx = getStContext();
  const chars = ctx?.characters || stScriptMod?.characters || window.characters || [];
  const groups = ctx?.groups || window.groups || [];
  const rawChid = ctx?.characterId ?? stScriptMod?.this_chid ?? window.this_chid;
  const selectedGroup = ctx?.groupId ?? window.selected_group ?? null;
  const cm = getChatMetadata();
  const pu = getPowerUser();
  const activeAvatar = getActiveUserAvatar();

  const charByAvatar = new Map();
  if (Array.isArray(chars)) {
    chars.forEach((c, idx) => {
      if (!c || !c.avatar) return;
      charByAvatar.set(String(c.avatar), {
        chid: idx,
        avatar: String(c.avatar),
        name: String(c.name || c.avatar.replace(/\.png$/i, '')),
        thumbUrl: `/thumbnail?type=avatar&file=${encodeURIComponent(c.avatar)}`,
      });
    });
  }

  const groupById = new Map();
  if (Array.isArray(groups)) {
    groups.forEach((g) => {
      if (!g || !g.id) return;
      groupById.set(String(g.id), {
        id: String(g.id),
        name: String(g.name || g.id),
      });
    });
  }

  let currentChar = null;
  let currentGroup = null;
  if (selectedGroup && groupById.has(String(selectedGroup))) {
    currentGroup = groupById.get(String(selectedGroup));
  } else if (rawChid !== undefined && rawChid !== null && rawChid !== '' && Number.isFinite(Number(rawChid))) {
    const chObj = chars[Number(rawChid)];
    if (chObj?.avatar) {
      currentChar = charByAvatar.get(String(chObj.avatar)) || {
        chid: Number(rawChid),
        avatar: String(chObj.avatar),
        name: String(chObj.name || chObj.avatar.replace(/\.png$/i, '')),
        thumbUrl: `/thumbnail?type=avatar&file=${encodeURIComponent(chObj.avatar)}`,
      };
    }
  }

  const chatLockedPersona = typeof cm?.persona === 'string' && cm.persona ? cm.persona : '';
  const defaultPersona = typeof pu?.default_persona === 'string' && pu.default_persona ? pu.default_persona : '';
  const currentSceneName = currentGroup
    ? `群聊：${currentGroup.name}`
    : currentChar
      ? currentChar.name
      : '';

  return {
    charByAvatar,
    groupById,
    currentChar,
    currentGroup,
    currentSceneName,
    chatLockedPersona,
    defaultPersona,
    activeAvatar,
  };
}

function extractEpochMsFromAvatarId(avatarId) {
  const str = String(avatarId || '');
  const m13 = /^(\d{13})(?:[-_.]|$)/.exec(str);
  if (m13) {
    const ts = Number(m13[1]);
    if (Number.isFinite(ts) && ts > 1500000000000 && ts < 4102444800000) return ts;
  }
  const m10 = /^(\d{10})(?:[-_.]|$)/.exec(str);
  if (m10) {
    const ts = Number(m10[1]) * 1000;
    if (Number.isFinite(ts) && ts > 1500000000000 && ts < 4102444800000) return ts;
  }
  return 0;
}

export function buildAllPersonaItems() {
  const pu = getPowerUser();
  if (!pu || !pu.personas || typeof pu.personas !== 'object') {
    return { items: [], scene: getSceneSnapshot(), pinned: { tier: 'none', label: '', ids: [] } };
  }

  const scene = getSceneSnapshot();
  const descriptions = pu.persona_descriptions || {};

  const items = Object.keys(pu.personas).map((avatarId, orderIndex) => {
    const name = String(pu.personas[avatarId] || avatarId);
    const descObj = descriptions[avatarId] || {};
    const description = String(descObj.description || '');
    const title = String(descObj.title || '').trim();
    const lorebook = String(descObj.lorebook || '').trim();
    const connections = Array.isArray(descObj.connections) ? descObj.connections : [];
    const pMeta = getPersonaMeta(avatarId);

    const boundValid = [];
    const boundOrphans = [];
    let isBoundToCurrentCharOrGroup = false;

    for (const conn of connections) {
      if (!conn || !conn.id) continue;
      const cid = String(conn.id);
      if (conn.type === 'group') {
        const grp = scene.groupById.get(cid);
        if (grp) {
          const isCur = Boolean(scene.currentGroup && scene.currentGroup.id === cid);
          if (isCur) isBoundToCurrentCharOrGroup = true;
          boundValid.push({ type: 'group', id: cid, name: `群聊·${grp.name}`, thumbUrl: '', isCurrent: isCur });
        } else {
          boundOrphans.push({ type: 'group', id: cid, name: cid });
        }
      } else {
        const ch = scene.charByAvatar.get(cid);
        if (ch) {
          const isCur = Boolean(scene.currentChar && scene.currentChar.avatar === cid);
          if (isCur) isBoundToCurrentCharOrGroup = true;
          boundValid.push({ type: 'character', id: cid, name: ch.name, thumbUrl: ch.thumbUrl, isCurrent: isCur });
        } else {
          boundOrphans.push({ type: 'character', id: cid, name: cid.replace(/\.png$/i, '') });
        }
      }
    }

    const isLockedToCurrentChat = Boolean(scene.chatLockedPersona && scene.chatLockedPersona === avatarId);
    const isSceneBound = isBoundToCurrentCharOrGroup || isLockedToCurrentChat;
    const isDefault = Boolean(scene.defaultPersona && scene.defaultPersona === avatarId);
    const isActive = Boolean(scene.activeAvatar && scene.activeAvatar === avatarId);
    const recencyTs = Math.max(pMeta.touchedAt || 0, extractEpochMsFromAvatarId(avatarId) || 0);

    return {
      avatarId,
      orderIndex,
      name,
      description,
      charCount: [...description].length,
      title,
      lorebook,
      series: pMeta.series,
      shortTags: pMeta.shortTags,
      cangjianId: pMeta.cangjianId,
      touchedAt: pMeta.touchedAt,
      recencyTs,
      syncedLocalAvatarSig: pMeta.syncedLocalAvatarSig,
      syncedCjAvatarSha: pMeta.syncedCjAvatarSha,
      boundValid,
      boundOrphans,
      isBoundToCurrentCharOrGroup,
      isLockedToCurrentChat,
      isSceneBound,
      isDefault,
      isActive,
      isDummyAvatar: isKnownDummyAvatar(avatarId),
      thumbUrl: getPersonaThumbUrl(avatarId),
    };
  });

  // 顶部场景置顶区永远常驻：本场聊天/角色绑定 → 默认人设 → 当前使用中
  let pinned = { tier: 'none', label: '', ids: [] };
  const sceneBoundItems = items.filter((it) => it.isSceneBound);
  sceneBoundItems.sort((a, b) => Number(b.isLockedToCurrentChat) - Number(a.isLockedToCurrentChat));

  if (sceneBoundItems.length > 0) {
    pinned = {
      tier: 'bound',
      label: scene.currentSceneName ? `当前场景绑定 · ${scene.currentSceneName}` : '当前聊天绑定',
      ids: sceneBoundItems.map((it) => it.avatarId),
    };
  } else {
    const defItem = items.find((it) => it.isDefault);
    if (defItem) {
      pinned = {
        tier: 'default',
        label: '默认人设（当前场景未单独绑定）',
        ids: [defItem.avatarId],
      };
    } else {
      const actItem = items.find((it) => it.isActive);
      if (actItem) {
        pinned = {
          tier: 'active',
          label: '当前使用中',
          ids: [actItem.avatarId],
        };
      }
    }
  }

  return { items, scene, pinned };
}

// ============================================================================
// 酒馆原生人设操作封装：无副作用切换（保护原有绑定）、新建、更新、解绑角色、安全串行删除
// ============================================================================
export async function selectPersonaPreservingBindings(avatarId) {
  if (!avatarId) return;
  await ensureStModules();
  const pu = getPowerUser();
  const prevAutoLock = pu ? pu.persona_auto_lock : undefined;

  // 核心保护（需求 4.1 & 4.2）：在人设列表点击查看或临时切换其他人设时，
  // 绝不因酒馆全局开启了「自动将选择的用户设定绑定到聊天」而篡改当前聊天的原有绑定关系！
  if (pu && prevAutoLock) {
    pu.persona_auto_lock = false;
  }

  try {
    if (typeof stPersonasMod?.setUserAvatar === 'function') {
      await stPersonasMod.setUserAvatar(avatarId, { navigateToCurrent: false });
    } else {
      // 兜底：通过隐藏的原生 #user_avatar_block 节点触发酒馆委托点击
      const host = document.getElementById('user_avatar_block');
      if (host) {
        let proxy = host.querySelector(`.avatar-container[data-avatar-id="${CSS.escape(avatarId)}"]`);
        let tempCreated = false;
        if (!proxy) {
          proxy = document.createElement('div');
          proxy.className = 'avatar-container';
          proxy.setAttribute('data-avatar-id', avatarId);
          proxy.style.display = 'none';
          host.appendChild(proxy);
          tempCreated = true;
        }
        proxy.click();
        if (tempCreated) setTimeout(() => proxy.remove(), 50);
      }
    }
  } finally {
    if (pu && prevAutoLock !== undefined) {
      pu.persona_auto_lock = prevAutoLock;
      const autoChk = document.getElementById('persona_auto_lock');
      if (autoChk) autoChk.checked = Boolean(prevAutoLock);
    }
  }
}

export async function refreshNativePersonaList(openAtAvatarId = '') {
  await ensureStModules();
  if (typeof stPersonasMod?.getUserAvatars === 'function') {
    await stPersonasMod.getUserAvatars(true, openAtAvatarId);
  }
  if (typeof stPersonasMod?.updatePersonaUIStates === 'function') {
    stPersonasMod.updatePersonaUIStates();
  }
  if (typeof stPersonasMod?.updatePersonaConnectionsAvatarList === 'function') {
    stPersonasMod.updatePersonaConnectionsAvatarList();
  }
}

export async function createIndependentTavernPersona({
  name,
  description = '',
  title = '',
  series = '',
  shortTags = [],
  cangjianId = '',
  avatarBlob = null,
}) {
  await ensureStModules();
  const cleanName = String(name ?? '').trim();
  if (!cleanName) throw new Error('人设姓名不能为空');

  const asciiSlug = cleanName.replace(/[^a-zA-Z0-9]/g, '');
  const requestedId = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}${asciiSlug ? '-' + asciiSlug : ''}.png`;

  let blobToUpload = avatarBlob;
  if (!blobToUpload) {
    const defaultUrl = stScriptMod?.default_user_avatar || '/img/ai4.png';
    const r = await fetch(defaultUrl);
    if (!r.ok) throw new Error('读取酒馆默认头像模板未成功');
    blobToUpload = await r.blob();
  }

  const file = new File([blobToUpload], 'avatar.png', { type: blobToUpload.type || 'image/png' });
  const form = new FormData();
  form.append('avatar', file);
  form.append('overwrite_name', requestedId);

  const headers = await buildStHeaders({ multipart: true });
  const upRes = await fetch('/api/avatars/upload', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    cache: 'no-cache',
    body: form,
  });
  if (!upRes.ok) {
    throw new Error(`创建人设头像文件未成功（状态 ${upRes.status}）`);
  }
  const upData = await upRes.json().catch(() => ({}));
  const finalAvatarId = String(upData?.path || requestedId);

  if (typeof stPersonasMod?.initPersona === 'function') {
    await stPersonasMod.initPersona(finalAvatarId, cleanName, String(description ?? ''), String(title ?? ''));
  } else {
    const pu = getPowerUser();
    if (!pu) throw new Error('未读取到酒馆人设配置');
    pu.personas[finalAvatarId] = cleanName;
    pu.persona_descriptions[finalAvatarId] = {
      description: String(description ?? ''),
      position: 0,
      depth: 2,
      role: 0,
      lorebook: '',
      connections: [],
      title: String(title ?? ''),
    };
    saveTavernSettings();
  }

  if (avatarBlob) {
    dummyAvatarCache.set(finalAvatarId, false);
    persistDummyCache();
  } else {
    dummyAvatarCache.set(finalAvatarId, true);
    persistDummyCache();
  }
  invalidateLocalAvatarSigCache(finalAvatarId);

  updatePersonaMeta(finalAvatarId, { series, shortTags, cangjianId, touchedAt: Date.now() });
  await refreshNativePersonaList(finalAvatarId);
  return finalAvatarId;
}

export async function updateExistingTavernPersona(
  avatarId,
  { name, description, series, shortTags, cangjianId, avatarBlob = null }
) {
  await ensureStModules();
  const pu = getPowerUser();
  if (!pu || !pu.personas?.[avatarId]) throw new Error('未找到要更新的酒馆人设');

  if (name !== undefined && String(name).trim()) {
    pu.personas[avatarId] = String(name).trim();
  }
  if (!pu.persona_descriptions[avatarId]) {
    pu.persona_descriptions[avatarId] = {
      description: '',
      position: 0,
      depth: 2,
      role: 0,
      lorebook: '',
      connections: [],
      title: '',
    };
  }
  if (description !== undefined) {
    pu.persona_descriptions[avatarId].description = String(description ?? '');
  }

  if (avatarBlob) {
    const file = new File([avatarBlob], 'avatar.png', { type: avatarBlob.type || 'image/png' });
    const form = new FormData();
    form.append('avatar', file);
    form.append('overwrite_name', avatarId);
    const headers = await buildStHeaders({ multipart: true });
    const upRes = await fetch('/api/avatars/upload', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      cache: 'no-cache',
      body: form,
    });
    if (upRes.ok) {
      dummyAvatarCache.set(avatarId, false);
      invalidateLocalAvatarSigCache(avatarId);
      persistDummyCache();
    }
  }

  // 若更新的正是当前激活人设，同步刷新右侧编辑框
  if (getActiveUserAvatar() === avatarId) {
    pu.persona_description = pu.persona_descriptions[avatarId].description;
    const descEl = document.getElementById('persona_description');
    if (descEl) {
      descEl.value = pu.persona_description;
      descEl.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const nameEl = document.getElementById('your_name');
    if (nameEl) nameEl.textContent = pu.personas[avatarId];
  }

  saveTavernSettings();
  updatePersonaMeta(avatarId, { series, shortTags, cangjianId, touchedAt: Date.now() });
  await refreshNativePersonaList(avatarId);
}

export function removePersonaConnection(avatarId, connType, connId) {
  const pu = getPowerUser();
  const desc = pu?.persona_descriptions?.[avatarId];
  if (!desc || !Array.isArray(desc.connections)) return false;
  const before = desc.connections.length;
  desc.connections = desc.connections.filter((c) => !(c && c.type === connType && String(c.id) === String(connId)));
  if (desc.connections.length === before) return false;
  saveTavernSettings();
  if (typeof stPersonasMod?.updatePersonaConnectionsAvatarList === 'function') {
    stPersonasMod.updatePersonaConnectionsAvatarList();
  }
  if (typeof stPersonasMod?.updatePersonaUIStates === 'function') {
    stPersonasMod.updatePersonaUIStates();
  }
  return true;
}

export function cleanOrphanConnections(avatarId, validSet) {
  const pu = getPowerUser();
  const desc = pu?.persona_descriptions?.[avatarId];
  if (!desc || !Array.isArray(desc.connections)) return 0;
  const before = desc.connections.length;
  desc.connections = desc.connections.filter((c) => c && validSet.has(`${c.type}:${c.id}`));
  const removed = before - desc.connections.length;
  if (removed > 0) {
    saveTavernSettings();
    if (typeof stPersonasMod?.updatePersonaConnectionsAvatarList === 'function') {
      stPersonasMod.updatePersonaConnectionsAvatarList();
    }
    if (typeof stPersonasMod?.updatePersonaUIStates === 'function') {
      stPersonasMod.updatePersonaUIStates();
    }
  }
  return removed;
}

export async function deletePersonasSerial(avatarIds, onProgress) {
  await ensureStModules();
  const pu = getPowerUser();
  const cm = getChatMetadata();
  const meta = getMetaStore();
  let deleted = 0;
  const failed = [];

  for (let i = 0; i < avatarIds.length; i += 1) {
    const id = avatarIds[i];
    const pName = pu?.personas?.[id] || id;
    if (typeof onProgress === 'function') onProgress(i + 1, avatarIds.length, pName);

    try {
      const headers = await buildStHeaders();
      const res = await fetch('/api/avatars/delete', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({ avatar: id }),
      });
      if (!res.ok) {
        failed.push({ id, name: pName, reason: `状态 ${res.status}` });
        continue;
      }
      if (pu?.personas) delete pu.personas[id];
      if (pu?.persona_descriptions) delete pu.persona_descriptions[id];
      if (pu && pu.default_persona === id) pu.default_persona = null;
      if (cm && cm.persona === id) {
        delete cm.persona;
        saveTavernChatMetadata();
      }
      delete meta.items[id];
      dummyAvatarCache.delete(id);
      deleted += 1;
    } catch (err) {
      failed.push({ id, name: pName, reason: err?.message || '请求未成功' });
    }
  }

  saveMetaStore();
  persistDummyCache();
  saveTavernSettings();
  await refreshNativePersonaList(getActiveUserAvatar());
  return { deleted, failed };
}

// ============================================================================
// 容错读取酒馆原生人设绑定世界书 JSON（失败时静默返回 null，不阻塞人设同步）
// ============================================================================
export async function fetchTavernLorebookJson(lorebookName) {
  const cleanName = String(lorebookName ?? '').trim();
  if (!cleanName) return null;
  try {
    const headers = await buildStHeaders();
    const res = await fetch('/api/worldinfo/get', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({ name: cleanName }),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== 'object') return null;
    if (!data.entries || typeof data.entries !== 'object') return null;
    return data;
  } catch (_) {
    return null;
  }
}
