// ============================================================================
// 藏笺 · 书匣内置纯本地选配模块：酒馆瘦身清理（批量删未聊角色卡与独占关联世界书）
// 默认关闭、按需显隐 · 真聊过与老聊天世界书全量扫描锁死保护 · 串行防漏删
// ============================================================================

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normWbKey(name) {
  return String(name ?? '')
    .trim()
    .replace(/\.json$/i, '')
    .trim()
    .toLowerCase();
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

export function createCleanerController({
  getPrefs,
  savePrefs,
  onToggleTheme,
  onDisableCleanerAndClose,
  onTavernMutated,
  getStContext,
  getStRequestHeaders,
}) {
  let cachedCsrfToken = '';
  let backdropEl = null;
  let isComposingSearch = false;

  const state = {
    open: false,
    view: 'cards', // 'cards' | 'orphans' | 'confirm'
    scanning: false,
    scanDoneText: '',
    scanProgress: { current: 0, total: 0 },
    scanError: '',

    filterMode: 'cleanable', // 'cleanable' | 'untouched' | 'greeting' | 'locked' | 'all'
    sortMode: 'name_asc', // 'name_asc' | 'wb_first' | 'added_desc' | 'added_asc'
    searchQuery: '',
    orphanSearchQuery: '',

    cards: [],
    worldNameMap: new Map(), // normKey -> 磁盘真实世界书名
    globalProtectedWbs: new Map(), // normKey -> Set<保护原因>

    selectedAvatars: new Set(),
    excludedLinkedWbs: new Set(),
    selectedOrphanWbs: new Set(),

    lastClickedAvatar: '',

    deleting: false,
    abortRequested: false,
    deleteProgress: { phase: '', current: 0, total: 0, logs: [] },
    lastReport: null,
  };

  async function buildJsonHeaders({ forceRefreshCsrf = false } = {}) {
    let headers = {};
    try {
      headers = (await getStRequestHeaders()) || {};
    } catch (_) {
      headers = {};
    }

    if (forceRefreshCsrf) {
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === 'x-csrf-token') delete headers[k];
      }
      cachedCsrfToken = '';
    }

    const hasCsrf = Object.keys(headers).some((k) => k.toLowerCase() === 'x-csrf-token');
    if (!hasCsrf) {
      if (cachedCsrfToken) {
        headers['X-CSRF-Token'] = cachedCsrfToken;
      } else {
        for (const ep of ['/csrf-token', '/api/csrf-token']) {
          try {
            const r = await fetch(ep, { credentials: 'same-origin' });
            if (r.ok) {
              const d = await r.json();
              if (d?.token) {
                cachedCsrfToken = d.token;
                headers['X-CSRF-Token'] = d.token;
                break;
              }
            }
          } catch (_) {}
        }
      }
    }

    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/json';
    }
    return headers;
  }

  async function stPostJson(pathname, payload = {}) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const headers = await buildJsonHeaders({ forceRefreshCsrf: attempt > 0 });
      const res = await fetch(pathname, {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify(payload),
      });
      if (res.status === 403 && attempt === 0) continue;
      return res;
    }
    throw new Error(`请求 ${pathname} 未获通过`);
  }

  function isCardLocked(card) {
    if (card.hardLocked) return true;
    if (getPrefs().cleanerProtectFav && card.isFav) return true;
    return false;
  }

  // ==========================================================================
  // 深度盘点：真实聊天记录分级 + 全局世界书引用关系图
  // ==========================================================================
  async function fetchSettingsAndWorldbooks() {
    const worldNameMap = new Map();
    const globalProtectedWbs = new Map();
    const charExtraLoreByAvatar = new Map();
    const charExtraLoreByName = new Map();

    const addWorldName = (raw) => {
      const clean = String(raw ?? '').trim().replace(/\.json$/i, '').trim();
      const key = normWbKey(clean);
      if (key && !worldNameMap.has(key)) {
        worldNameMap.set(key, clean);
      }
    };

    const addGlobalProtect = (raw, reason) => {
      const key = normWbKey(raw);
      if (!key) return;
      if (!globalProtectedWbs.has(key)) globalProtectedWbs.set(key, new Set());
      globalProtectedWbs.get(key).add(reason);
    };

    const recordCharExtra = (target, books) => {
      const t = String(target ?? '').trim();
      if (!t || !Array.isArray(books)) return;
      const valid = books.map((b) => String(b ?? '').trim()).filter(Boolean);
      if (!valid.length) return;
      charExtraLoreByAvatar.set(t, [...(charExtraLoreByAvatar.get(t) || []), ...valid]);
      charExtraLoreByName.set(t.toLowerCase(), [...(charExtraLoreByName.get(t.toLowerCase()) || []), ...valid]);
    };

    try {
      const res = await stPostJson('/api/settings/get', {});
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.world_names)) {
          data.world_names.forEach(addWorldName);
        }
        let settingsObj = data?.settings;
        if (typeof settingsObj === 'string') {
          try {
            settingsObj = JSON.parse(settingsObj);
          } catch (_) {
            settingsObj = null;
          }
        }
        if (settingsObj && typeof settingsObj === 'object') {
          const wi = settingsObj.world_info || {};
          if (Array.isArray(wi.globalSelect)) {
            wi.globalSelect.forEach((b) => addGlobalProtect(b, '全局常驻启用'));
          }
          if (Array.isArray(wi.charLore)) {
            wi.charLore.forEach((entry) => {
              if (entry?.name && Array.isArray(entry.extraBooks)) {
                recordCharExtra(entry.name, entry.extraBooks);
              }
            });
          }
          const personas = settingsObj.power_user?.persona_descriptions;
          if (personas && typeof personas === 'object') {
            for (const [pKey, pVal] of Object.entries(personas)) {
              if (pVal?.lorebook) {
                addGlobalProtect(pVal.lorebook, `人设绑定（${pKey}）`);
              }
            }
          }
        }
      }
    } catch (_) {}

    const ctx = getStContext();
    if (Array.isArray(ctx?.worldNames)) ctx.worldNames.forEach(addWorldName);
    if (Array.isArray(window.world_names)) window.world_names.forEach(addWorldName);

    document.querySelectorAll('#world_editor_select option, #world_info option').forEach((opt) => {
      const text = (opt.textContent || '').trim();
      const val = (opt.value || '').trim();
      if (text && !/^[-—\s]*(none|无|select)/i.test(text) && val !== '') {
        addWorldName(text);
        if (opt.parentElement?.id === 'world_info' && opt.selected) {
          addGlobalProtect(text, '全局常驻启用');
        }
      }
    });

    const runtimeWi = ctx?.worldInfo || window.world_info;
    if (runtimeWi && typeof runtimeWi === 'object') {
      if (Array.isArray(runtimeWi.globalSelect)) {
        runtimeWi.globalSelect.forEach((b) => addGlobalProtect(b, '全局常驻启用'));
      }
      if (Array.isArray(runtimeWi.charLore)) {
        runtimeWi.charLore.forEach((entry) => {
          if (entry?.name && Array.isArray(entry.extraBooks)) {
            recordCharExtra(entry.name, entry.extraBooks);
          }
        });
      }
    }

    const runtimePu = ctx?.powerUserSettings || window.power_user;
    if (runtimePu?.persona_descriptions && typeof runtimePu.persona_descriptions === 'object') {
      for (const [pKey, pVal] of Object.entries(runtimePu.persona_descriptions)) {
        if (pVal?.lorebook) addGlobalProtect(pVal.lorebook, `人设绑定（${pKey}）`);
      }
    }

    if (ctx?.chatMetadata?.world_info) {
      addGlobalProtect(ctx.chatMetadata.world_info, '当前打开聊天绑定');
    }

    return { worldNameMap, globalProtectedWbs, charExtraLoreByAvatar, charExtraLoreByName };
  }

  function extractChatWorldbooks(chatArr, targetSet) {
    if (!Array.isArray(chatArr)) return;
    if (chatArr[0]?.chat_metadata?.world_info) {
      const firstWb = String(chatArr[0].chat_metadata.world_info).trim();
      if (firstWb) targetSet.add(firstWb);
    }
    for (const item of chatArr) {
      const wb = item?.chat_metadata?.world_info;
      if (wb && String(wb).trim()) {
        targetSet.add(String(wb).trim());
      }
    }
  }

  async function collectWorldInfoFromChatFiles(name, avatar, files) {
    const books = new Set();
    if (!Array.isArray(files) || !files.length) return [];
    await runPool(files, 4, async (f) => {
      const cleanFileName = String(f?.file_name || '').replace(/\.jsonl$/i, '');
      if (!cleanFileName) return;
      try {
        const chatRes = await stPostJson('/api/chats/get', {
          ch_name: name,
          file_name: cleanFileName,
          avatar_url: avatar,
        });
        if (!chatRes.ok) return;
        const chatArr = await chatRes.json();
        extractChatWorldbooks(chatArr, books);
      } catch (_) {}
    });
    return [...books];
  }

  async function inspectCharacterChatStatus(ch, groupMemberSet) {
    const avatar = String(ch.avatar || '');
    const name = String(ch.name || avatar.replace(/\.png$/i, ''));
    const isGroupMember = groupMemberSet.has(avatar);

    let files = [];
    let listReadFailed = false;
    try {
      const res = await stPostJson('/api/characters/chats', { avatar_url: avatar });
      if (!res.ok) {
        listReadFailed = true;
      } else {
        const raw = await res.json();
        if (raw && typeof raw === 'object' && raw.error) {
          files = [];
        } else if (Array.isArray(raw)) {
          files = raw.filter((x) => x && typeof x === 'object' && x.file_name);
        } else if (raw && typeof raw === 'object') {
          files = Object.values(raw).filter((x) => x && typeof x === 'object' && x.file_name);
        }
      }
    } catch (_) {
      listReadFailed = true;
    }

    if (isGroupMember) {
      const chatBoundBooks = !listReadFailed && files.length > 0
        ? await collectWorldInfoFromChatFiles(name, avatar, files)
        : [];
      return {
        status: 'locked_group',
        locked: true,
        statusLabel: '群聊成员 · 已锁死',
        chatBoundBooks,
      };
    }

    if (listReadFailed) {
      return {
        status: 'locked_error',
        locked: true,
        statusLabel: '记录读取受限 · 安全锁死',
        chatBoundBooks: [],
      };
    }

    if (files.length === 0) {
      return {
        status: 'untouched',
        locked: false,
        statusLabel: '从未点开 · 0 记录',
        chatBoundBooks: [],
      };
    }

    // 多聊天档锁死角色：全量扫描全部历史聊天档中的 chat_metadata.world_info 纳入保护
    if (files.length > 1) {
      const sumMsgs = files.reduce((acc, f) => acc + (Number(f.chat_items) || 0), 0);
      const chatBoundBooks = await collectWorldInfoFromChatFiles(name, avatar, files);
      return {
        status: 'locked_chatted',
        locked: true,
        statusLabel: `真聊过（${files.length} 个聊天档${sumMsgs ? ` / ${sumMsgs} 条` : ''}）`,
        chatBoundBooks,
      };
    }

    const single = files[0];
    const itemsCount = Number(single.chat_items);
    if (Number.isFinite(itemsCount) && itemsCount > 1) {
      const chatBoundBooks = await collectWorldInfoFromChatFiles(name, avatar, files);
      return {
        status: 'locked_chatted',
        locked: true,
        statusLabel: `真聊过（${itemsCount} 条消息）`,
        chatBoundBooks,
      };
    }

    try {
      const chatBoundBooks = new Set();
      const cleanFileName = String(single.file_name || '').replace(/\.jsonl$/i, '');
      const chatRes = await stPostJson('/api/chats/get', {
        ch_name: name,
        file_name: cleanFileName,
        avatar_url: avatar,
      });
      if (!chatRes.ok) {
        return {
          status: 'locked_error',
          locked: true,
          statusLabel: '单档核验受限 · 安全锁死',
          chatBoundBooks: [],
        };
      }
      const chatArr = await chatRes.json();
      if (!Array.isArray(chatArr)) {
        return {
          status: 'locked_error',
          locked: true,
          statusLabel: '聊天格式未知 · 安全锁死',
          chatBoundBooks: [],
        };
      }

      extractChatWorldbooks(chatArr, chatBoundBooks);

      const realMsgs = chatArr.filter(
        (m) =>
          m &&
          typeof m === 'object' &&
          ('mes' in m || 'is_user' in m) &&
          !('user_name' in m && 'character_name' in m && !('mes' in m))
      );
      const hasUserMsg = realMsgs.some((m) => m.is_user === true);

      if (realMsgs.length > 1 || hasUserMsg) {
        return {
          status: 'locked_chatted',
          locked: true,
          statusLabel: hasUserMsg ? '真聊过（含本人发言）' : `真聊过（${realMsgs.length} 条消息）`,
          chatBoundBooks: [...chatBoundBooks],
        };
      }

      return {
        status: 'greeting_only',
        locked: false,
        statusLabel: realMsgs.length === 0 ? '仅点开空档 · 未发言' : '仅点开开场白 · 未发言',
        chatBoundBooks: [...chatBoundBooks],
      };
    } catch (_) {
      return {
        status: 'locked_error',
        locked: true,
        statusLabel: '单档读取异常 · 安全锁死',
        chatBoundBooks: [],
      };
    }
  }

  async function scanTavernLibrary() {
    if (state.scanning || state.deleting) return;
    state.scanning = true;
    state.scanError = '';
    state.lastReport = null;
    state.scanProgress = { current: 0, total: 0 };
    renderModal();

    try {
      const ctx = getStContext();
      try {
        if (typeof ctx?.getCharacters === 'function') await ctx.getCharacters();
      } catch (_) {}

      const [{ worldNameMap, globalProtectedWbs, charExtraLoreByAvatar, charExtraLoreByName }, charsRes, groupsRes] =
        await Promise.all([
          fetchSettingsAndWorldbooks(),
          stPostJson('/api/characters/all', {}),
          stPostJson('/api/groups/all', {}).catch(() => null),
        ]);

      let rawChars = [];
      if (charsRes.ok) {
        const list = await charsRes.json();
        if (Array.isArray(list)) rawChars = list;
      }
      if (!rawChars.length && Array.isArray(ctx?.characters)) {
        rawChars = ctx.characters;
      }

      const groupMemberSet = new Set();
      let groupsList = [];
      if (groupsRes && groupsRes.ok) {
        try {
          const g = await groupsRes.json();
          if (Array.isArray(g)) groupsList = g;
        } catch (_) {}
      }
      if (!groupsList.length && Array.isArray(ctx?.groups)) groupsList = ctx.groups;
      groupsList.forEach((grp) => {
        if (Array.isArray(grp?.members)) {
          grp.members.forEach((m) => m && groupMemberSet.add(String(m)));
        }
      });

      const validChars = rawChars.filter((c) => c && typeof c === 'object' && c.avatar);
      state.scanProgress = { current: 0, total: validChars.length };
      renderModal();

      const scanned = await runPool(validChars, 8, async (rawCh) => {
        let ch = rawCh;
        if (!ch.data || !ch.data.extensions) {
          try {
            const fullRes = await stPostJson('/api/characters/get', { avatar_url: ch.avatar });
            if (fullRes.ok) {
              const fullObj = await fullRes.json();
              if (fullObj && typeof fullObj === 'object') ch = { ...ch, ...fullObj };
            }
          } catch (_) {}
        }

        const chatInfo = await inspectCharacterChatStatus(ch, groupMemberSet);

        const boundBooksRaw = new Set();
        const primaryWb =
          ch.data?.extensions?.world ||
          ch.extensions?.world ||
          ch.world ||
          ch.data?.character_book?.name ||
          '';
        if (String(primaryWb).trim()) boundBooksRaw.add(String(primaryWb).trim());

        const extraByAv = charExtraLoreByAvatar.get(String(ch.avatar)) || [];
        const extraByNm = charExtraLoreByName.get(String(ch.name || '').trim().toLowerCase()) || [];
        [...extraByAv, ...extraByNm, ...chatInfo.chatBoundBooks].forEach((b) => {
          if (String(b).trim()) boundBooksRaw.add(String(b).trim());
        });

        const existingBoundWbs = [];
        for (const rawWb of boundBooksRaw) {
          const k = normWbKey(rawWb);
          if (k && worldNameMap.has(k)) {
            existingBoundWbs.push({ key: k, name: worldNameMap.get(k) });
          }
        }

        const isFav =
          ch.fav === true ||
          ch.fav === 'true' ||
          ch.data?.extensions?.fav === true ||
          ch.data?.extensions?.fav === 'true';

        const creator = String(ch.creator || ch.data?.creator || '').trim();
        const tags = Array.isArray(ch.tags)
          ? ch.tags
          : Array.isArray(ch.data?.tags)
            ? ch.data.tags
            : [];
        const dateAdded = Number(ch.date_added || ch.create_date || 0) || 0;

        state.scanProgress.current += 1;
        updateScanProgressDom();

        return {
          avatar: String(ch.avatar),
          name: String(ch.name || ch.avatar),
          creator,
          tags: tags.map((t) => String(t)).filter(Boolean),
          isFav,
          dateAdded,
          status: chatInfo.status,
          hardLocked: chatInfo.locked,
          statusLabel: chatInfo.statusLabel,
          boundWbs: existingBoundWbs,
        };
      });

      state.worldNameMap = worldNameMap;
      state.globalProtectedWbs = globalProtectedWbs;
      state.cards = scanned;

      const selectableSet = new Set(scanned.filter((c) => !isCardLocked(c)).map((c) => c.avatar));
      for (const av of [...state.selectedAvatars]) {
        if (!selectableSet.has(av)) state.selectedAvatars.delete(av);
      }
      for (const wk of [...state.selectedOrphanWbs]) {
        if (!worldNameMap.has(wk)) state.selectedOrphanWbs.delete(wk);
      }

      state.scanDoneText = `已盘点 ${scanned.length} 张角色卡 · ${worldNameMap.size} 本世界书`;
    } catch (err) {
      state.scanError = err?.message || '盘点酒馆数据失败，请确认酒馆服务正常运行';
    } finally {
      state.scanning = false;
      renderModal();
    }
  }

  function computeWorldbookPlan() {
    const selectedSet = state.selectedAvatars;
    const keptCards = [];
    const deletingCards = [];

    for (const c of state.cards) {
      if (selectedSet.has(c.avatar) && !isCardLocked(c)) deletingCards.push(c);
      else keptCards.push(c);
    }

    const protectedReasons = new Map();
    for (const [wbKey, reasons] of state.globalProtectedWbs.entries()) {
      protectedReasons.set(wbKey, new Set(reasons));
    }
    for (const kc of keptCards) {
      for (const wb of kc.boundWbs) {
        if (!protectedReasons.has(wb.key)) protectedReasons.set(wb.key, new Set());
        protectedReasons.get(wb.key).add(`保留角色《${kc.name}》`);
      }
    }

    const anyCardReferenced = new Set();
    for (const c of state.cards) {
      for (const wb of c.boundWbs) anyCardReferenced.add(wb.key);
    }

    const exclusiveMap = new Map();
    const sharedProtectedMap = new Map();

    for (const dc of deletingCards) {
      for (const wb of dc.boundWbs) {
        if (protectedReasons.has(wb.key)) {
          if (!sharedProtectedMap.has(wb.key)) {
            sharedProtectedMap.set(wb.key, {
              key: wb.key,
              name: wb.name,
              owners: [],
              reasons: [...protectedReasons.get(wb.key)],
            });
          }
          sharedProtectedMap.get(wb.key).owners.push(dc.name);
        } else {
          if (!exclusiveMap.has(wb.key)) {
            exclusiveMap.set(wb.key, {
              key: wb.key,
              name: wb.name,
              owners: [],
              willDelete: !state.excludedLinkedWbs.has(wb.key),
            });
          }
          exclusiveMap.get(wb.key).owners.push(dc.name);
        }
      }
    }

    const orphanWbs = [];
    for (const [wbKey, wbName] of state.worldNameMap.entries()) {
      if (!anyCardReferenced.has(wbKey) && !state.globalProtectedWbs.has(wbKey)) {
        orphanWbs.push({
          key: wbKey,
          name: wbName,
          selected: state.selectedOrphanWbs.has(wbKey),
        });
      }
    }
    orphanWbs.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));

    const wbBadgeStatus = new Map();
    for (const k of exclusiveMap.keys()) wbBadgeStatus.set(k, 'exclusive_del');
    for (const k of sharedProtectedMap.keys()) wbBadgeStatus.set(k, 'shared_keep');

    const exclusiveList = [...exclusiveMap.values()];
    const activeLinkedDeleteList = exclusiveList.filter((w) => w.willDelete);
    const activeOrphanDeleteList = orphanWbs.filter((w) => w.selected);

    return {
      deletingCards,
      keptCards,
      exclusiveList,
      sharedProtectedList: [...sharedProtectedMap.values()],
      orphanWbs,
      activeLinkedDeleteList,
      activeOrphanDeleteList,
      wbBadgeStatus,
    };
  }

  // ==========================================================================
  // 串行事务删除队列
  // ==========================================================================
  async function executeSerialDeletion() {
    if (state.deleting || state.scanning) return;
    const plan = computeWorldbookPlan();
    const cardsToDelete = plan.deletingCards;
    const wbsToDeleteMap = new Map();
    plan.activeLinkedDeleteList.forEach((w) => wbsToDeleteMap.set(w.key, { name: w.name, kind: '角色独占关联' }));
    plan.activeOrphanDeleteList.forEach((w) => wbsToDeleteMap.set(w.key, { name: w.name, kind: '历史无主残留' }));
    const wbsToDelete = [...wbsToDeleteMap.values()];

    const totalOps = cardsToDelete.length + wbsToDelete.length;
    if (totalOps === 0) return;

    state.deleting = true;
    state.abortRequested = false;
    state.deleteProgress = {
      phase: '准备执行串行清理…',
      current: 0,
      total: totalOps,
      logs: [],
    };
    renderModal();

    let deletedCardsCount = 0;
    let deletedWbsCount = 0;
    const failedItems = [];

    try {
      const ctx = getStContext();
      if (ctx && ctx.characterId !== undefined && ctx.characterId !== null) {
        const currentChar = ctx.characters?.[Number(ctx.characterId)];
        if (currentChar?.avatar && cardsToDelete.some((c) => c.avatar === currentChar.avatar)) {
          try {
            const unsel = ctx.unselectCharacter || window.unselectCharacter;
            if (typeof unsel === 'function') await unsel();
          } catch (_) {}
        }
      }

      for (const card of cardsToDelete) {
        if (state.abortRequested) {
          state.deleteProgress.logs.push('⏹ 已按您的指令停止后续清理。');
          break;
        }
        state.deleteProgress.phase = `正在删除角色卡《${card.name}》…`;
        updateDeleteProgressDom();

        try {
          const res = await stPostJson('/api/characters/delete', {
            avatar_url: card.avatar,
            delete_chats: true,
          });
          if (!res.ok) {
            const errTxt = await res.text().catch(() => '');
            throw new Error(errTxt || `HTTP ${res.status}`);
          }
          deletedCardsCount += 1;
          state.selectedAvatars.delete(card.avatar);
          state.deleteProgress.logs.push(`✓ 已删除角色卡《${card.name}》`);
        } catch (err) {
          failedItems.push(`角色卡《${card.name}》：${err.message || '删除失败'}`);
          state.deleteProgress.logs.push(`✕ 角色卡《${card.name}》失败：${err.message || '未知错误'}`);
        }

        state.deleteProgress.current += 1;
        updateDeleteProgressDom();
        await new Promise((r) => setTimeout(r, 45));
      }

      if (!state.abortRequested) {
        for (const wb of wbsToDelete) {
          if (state.abortRequested) {
            state.deleteProgress.logs.push('⏹ 已按您的指令停止后续清理。');
            break;
          }
          state.deleteProgress.phase = `正在删除世界书《${wb.name}》（${wb.kind}）…`;
          updateDeleteProgressDom();

          try {
            const res = await stPostJson('/api/worldinfo/delete', { name: wb.name });
            if (!res.ok) {
              const errTxt = await res.text().catch(() => '');
              throw new Error(errTxt || `HTTP ${res.status}`);
            }
            deletedWbsCount += 1;
            const wk = normWbKey(wb.name);
            state.selectedOrphanWbs.delete(wk);
            state.excludedLinkedWbs.delete(wk);
            state.deleteProgress.logs.push(`✓ 已删除世界书《${wb.name}》`);
          } catch (err) {
            failedItems.push(`世界书《${wb.name}》：${err.message || '删除失败'}`);
            state.deleteProgress.logs.push(`✕ 世界书《${wb.name}》失败：${err.message || '未知错误'}`);
          }

          state.deleteProgress.current += 1;
          updateDeleteProgressDom();
          await new Promise((r) => setTimeout(r, 45));
        }
      }

      state.deleteProgress.phase = '正在同步刷新酒馆角色与世界书目录…';
      updateDeleteProgressDom();
      try {
        if (typeof ctx?.getCharacters === 'function') await ctx.getCharacters();
        else if (typeof window.getCharacters === 'function') await window.getCharacters();
      } catch (_) {}
      try {
        if (typeof window.updateWorldInfoList === 'function') await window.updateWorldInfoList();
      } catch (_) {}
      try {
        await onTavernMutated?.();
      } catch (_) {}
    } finally {
      state.deleting = false;
      state.view = 'cards';
      const report = {
        aborted: state.abortRequested,
        deletedCardsCount,
        deletedWbsCount,
        failedItems,
      };
      await scanTavernLibrary();
      state.lastReport = report;
      renderModal();
    }
  }

  function getFilteredCards() {
    const q = state.searchQuery.trim().toLowerCase();
    const list = state.cards.filter((c) => {
      const locked = isCardLocked(c);
      if (state.filterMode === 'cleanable' && locked) return false;
      if (state.filterMode === 'untouched' && (c.status !== 'untouched' || locked)) return false;
      if (state.filterMode === 'greeting' && (c.status !== 'greeting_only' || locked)) return false;
      if (state.filterMode === 'locked' && !locked) return false;

      if (q) {
        const wbNames = c.boundWbs.map((w) => w.name).join(' ');
        const hay = `${c.name} ${c.creator} ${c.tags.join(' ')} ${wbNames}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (state.sortMode === 'added_desc') return b.dateAdded - a.dateAdded || a.name.localeCompare(b.name, 'zh-Hans-CN');
      if (state.sortMode === 'added_asc') return a.dateAdded - b.dateAdded || a.name.localeCompare(b.name, 'zh-Hans-CN');
      if (state.sortMode === 'wb_first') {
        if (b.boundWbs.length !== a.boundWbs.length) return b.boundWbs.length - a.boundWbs.length;
        return a.name.localeCompare(b.name, 'zh-Hans-CN');
      }
      return a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
    return list;
  }

  // ==========================================================================
  // 界面渲染（全类名 .cj-drawer-tc-* 严格隔离）
  // ==========================================================================
  const THEME_LABELS = { tavern: '随馆', light: '棉纸', dark: '黑卡' };
  let lastGuardInfo = { guard: '', accentContrast: '' };

  function syncThemeSurface(guardInfo) {
    if (guardInfo) lastGuardInfo = guardInfo;
    if (!backdropEl) return;
    const theme = getPrefs().theme || 'tavern';
    backdropEl.dataset.cjTheme = theme;
    if (theme === 'tavern' && lastGuardInfo.guard) {
      backdropEl.dataset.cjTavernGuard = lastGuardInfo.guard;
    } else {
      delete backdropEl.dataset.cjTavernGuard;
    }
    if (theme === 'tavern' && lastGuardInfo.accentContrast) {
      backdropEl.dataset.cjAccentContrast = lastGuardInfo.accentContrast;
    } else {
      delete backdropEl.dataset.cjAccentContrast;
    }
    const themeBtn = backdropEl.querySelector('[data-tc-act="toggle-theme"]');
    if (themeBtn) themeBtn.textContent = `外观：${THEME_LABELS[theme] || '随馆'}`;
  }

  function ensureMounted() {
    if (backdropEl) return;
    backdropEl = document.createElement('div');
    backdropEl.id = 'cj-drawer-tc-backdrop';
    backdropEl.className = 'cj-drawer-tc-backdrop';
    syncThemeSurface();
    backdropEl.hidden = true;
    backdropEl.addEventListener('click', handleModalClick);
    backdropEl.addEventListener('input', handleModalInput);
    backdropEl.addEventListener('change', handleModalChange);
    document.body.appendChild(backdropEl);
  }

  function applyTheme(guardInfo) {
    syncThemeSurface(guardInfo);
  }

  function updateScanProgressDom() {
    if (!backdropEl || backdropEl.hidden) return;
    const txt = backdropEl.querySelector('[data-tc-role="scan-text"]');
    const fill = backdropEl.querySelector('[data-tc-role="scan-fill"]');
    const { current, total } = state.scanProgress;
    const pct = total > 0 ? Math.round((current / total) * 100) : 10;
    if (txt) txt.textContent = `正在逐卡核验聊天记录与全部历史聊天档世界书（${current} / ${total}）…`;
    if (fill) fill.style.width = `${pct}%`;
  }

  function updateDeleteProgressDom() {
    if (!backdropEl || backdropEl.hidden) return;
    const phaseEl = backdropEl.querySelector('[data-tc-role="del-phase"]');
    const countEl = backdropEl.querySelector('[data-tc-role="del-count"]');
    const fillEl = backdropEl.querySelector('[data-tc-role="del-fill"]');
    const logEl = backdropEl.querySelector('[data-tc-role="del-logs"]');
    const { phase, current, total, logs } = state.deleteProgress;
    const pct = total > 0 ? Math.round((current / total) * 100) : 0;
    if (phaseEl) phaseEl.textContent = phase;
    if (countEl) countEl.textContent = `${current} / ${total}（${pct}%）`;
    if (fillEl) fillEl.style.width = `${pct}%`;
    if (logEl) {
      logEl.innerHTML = logs.map((l) => `<div>${escapeHtml(l)}</div>`).join('');
      logEl.scrollTop = logEl.scrollHeight;
    }
  }

  function renderCardsBody(plan) {
    const filtered = getFilteredCards();
    const protectFav = getPrefs().cleanerProtectFav;
    const reportHtml = state.lastReport
      ? `<div class="cj-drawer-tc-banner ${state.lastReport.failedItems.length ? 'cj-drawer-tc-banner--warn' : ''}">
          <div>
            ${state.lastReport.aborted ? '已中途停止：' : '清理完成：'}已删除 <b>${state.lastReport.deletedCardsCount}</b> 张角色卡、<b>${state.lastReport.deletedWbsCount}</b> 本世界书${
              state.lastReport.failedItems.length
                ? `（${state.lastReport.failedItems.length} 项失败：${escapeHtml(state.lastReport.failedItems[0])}）`
                : '，酒馆目录与书匣状态已同步刷新。'
            }
          </div>
          <div style="display:flex; gap:6px; flex-shrink:0;">
            <button type="button" class="cj-drawer-tc-btn" data-tc-act="disable-and-close">完成并关闭清理开关</button>
            <button type="button" class="cj-drawer-tc-btn" data-tc-act="dismiss-report">继续整理</button>
          </div>
        </div>`
      : '';

    if (!filtered.length) {
      return `${reportHtml}<div style="padding:38px 16px; text-align:center; color:var(--cj-drawer-ink-muted); font-size:13px;">当前筛选条件下没有角色卡。</div>`;
    }

    return `
      ${reportHtml}
      <div style="font-size:11.5px; color:var(--cj-drawer-ink-muted); margin-bottom:8px; display:flex; justify-content:space-between; flex-wrap:wrap; gap:6px;">
        <span>当前列表共 ${filtered.length} 张（提示：按住 Shift 点击可连续区间勾选）</span>
        <span>绿色锁死卡绝不可删；橙色为「仅点开过开场白、0 条本人发言」</span>
      </div>
      <div class="cj-drawer-tc-grid">
        ${filtered
          .map((c) => {
            const locked = isCardLocked(c);
            const checked = !locked && state.selectedAvatars.has(c.avatar);
            const mono = String(c.name || '卡').trim().slice(0, 1) || '卡';
            const thumbSrc = `/thumbnail?type=avatar&file=${encodeURIComponent(c.avatar)}`;

            let statusBadge = '';
            if (c.hardLocked) {
              statusBadge = `<span class="cj-drawer-tc-badge cj-drawer-tc-badge--safe">🔒 ${escapeHtml(c.statusLabel)}</span>`;
            } else if (protectFav && c.isFav) {
              statusBadge = `<span class="cj-drawer-tc-badge cj-drawer-tc-badge--safe">★ 星标保护中（${escapeHtml(c.statusLabel)}）</span>`;
            } else if (c.status === 'greeting_only') {
              statusBadge = `<span class="cj-drawer-tc-badge cj-drawer-tc-badge--warn">💬 ${escapeHtml(c.statusLabel)}</span>`;
            } else {
              statusBadge = `<span class="cj-drawer-tc-badge">${escapeHtml(c.statusLabel)}</span>`;
            }

            const wbBadges = c.boundWbs
              .map((wb) => {
                const st = plan.wbBadgeStatus.get(wb.key);
                if (checked && st === 'exclusive_del') {
                  const willDel = !state.excludedLinkedWbs.has(wb.key);
                  return `<span class="cj-drawer-tc-badge cj-drawer-tc-badge--accent" title="此世界书仅被待删角色使用，${willDel ? '将一并删除' : '已手动保留'}">📖 ${escapeHtml(wb.name)}${willDel ? ' · 连带删' : ' · 手动留'}</span>`;
                }
                if (checked && st === 'shared_keep') {
                  return `<span class="cj-drawer-tc-badge cj-drawer-tc-badge--safe" title="仍有保留角色或全局正在使用，自动保护不删">📖 ${escapeHtml(wb.name)} · 共享保留</span>`;
                }
                return `<span class="cj-drawer-tc-badge" title="关联世界书：${escapeHtml(wb.name)}">📖 ${escapeHtml(wb.name)}</span>`;
              })
              .join('');

            return `
              <div class="cj-drawer-tc-card ${locked ? 'is-locked' : ''} ${checked ? 'is-selected' : ''}" data-tc-act="toggle-card" data-avatar="${escapeHtml(c.avatar)}">
                <input type="checkbox" class="cj-drawer-tc-check" tabindex="-1" ${checked ? 'checked' : ''} ${locked ? 'disabled' : ''} />
                <div class="cj-drawer-tc-avatar">
                  <img src="${escapeHtml(thumbSrc)}" loading="lazy" alt="" onerror="this.hidden=true;this.nextElementSibling.hidden=false;" />
                  <span hidden>${escapeHtml(mono)}</span>
                </div>
                <div class="cj-drawer-tc-card-main">
                  <div class="cj-drawer-tc-card-name">${c.isFav ? '★ ' : ''}${escapeHtml(c.name)}</div>
                  <div class="cj-drawer-tc-badges">
                    ${statusBadge}
                    ${wbBadges}
                  </div>
                  ${
                    c.creator || c.tags.length
                      ? `<div style="font-size:11px; color:var(--cj-drawer-ink-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(
                          [c.creator ? `作者：${c.creator}` : '', c.tags.slice(0, 3).join(' / ')].filter(Boolean).join(' · ')
                        )}</div>`
                      : ''
                  }
                </div>
              </div>`;
          })
          .join('')}
      </div>`;
  }

  function renderOrphansBody(plan) {
    const q = state.orphanSearchQuery.trim().toLowerCase();
    const list = plan.orphanWbs.filter((w) => !q || w.name.toLowerCase().includes(q));

    return `
      <div class="cj-drawer-tc-banner cj-drawer-tc-banner--warn">
        <div>
          <b>历史无主世界书说明：</b>以下世界书目前<b>没有任何角色卡绑定、未开启全局常驻、也未绑定人设</b>。其中既可能包含以前删卡残留的世界书，也可能包含您平时备用的独立文风/提示词世界书，因此<b>默认全部不勾选</b>，请核对名称后按需勾选清理。
        </div>
      </div>
      ${
        list.length
          ? `<div class="cj-drawer-tc-grid">
              ${list
                .map(
                  (w) => `
                  <div class="cj-drawer-tc-card ${w.selected ? 'is-selected' : ''}" data-tc-act="toggle-orphan-wb" data-wbkey="${escapeHtml(w.key)}">
                    <input type="checkbox" class="cj-drawer-tc-check" tabindex="-1" ${w.selected ? 'checked' : ''} />
                    <div class="cj-drawer-tc-card-main">
                      <div class="cj-drawer-tc-card-name">📖 ${escapeHtml(w.name)}</div>
                      <div style="font-size:11px; color:var(--cj-drawer-ink-muted);">当前无任何角色、人设或全局启用引用</div>
                    </div>
                  </div>`
                )
                .join('')}
            </div>`
          : `<div style="padding:36px 16px; text-align:center; color:var(--cj-drawer-ink-muted); font-size:13px;">没有发现无主世界书，非常干净！</div>`
      }`;
  }

  function renderConfirmBody(plan) {
    const totalWbs = plan.activeLinkedDeleteList.length + plan.activeOrphanDeleteList.length;
    return `
      <div class="cj-drawer-tc-banner cj-drawer-tc-banner--warn">
        <div>
          <b>最后核对（不可撤销）：</b>即将串行永久删除酒馆中的 <b>${plan.deletingCards.length}</b> 张角色卡与 <b>${totalWbs}</b> 本世界书（藏笺本体中的馆藏不受任何影响）。所有真聊过的角色卡及共享/全局世界书均已排除在外。
        </div>
      </div>
      <div class="cj-drawer-tc-confirm-cols">
        <div class="cj-drawer-tc-panel-box">
          <div class="cj-drawer-tc-panel-box__title">
            <span>待删角色卡（${plan.deletingCards.length} 张）</span>
            <span style="font-size:11px; font-weight:normal; color:var(--cj-drawer-ink-muted);">点右侧 × 可移出</span>
          </div>
          <div class="cj-drawer-tc-row-list">
            ${
              plan.deletingCards.length
                ? plan.deletingCards
                    .map(
                      (c) => `
                      <div class="cj-drawer-tc-wb-row" style="justify-content:space-between; align-items:center;">
                        <div style="min-width:0;">
                          <div style="font-weight:500; word-break:break-word;">${escapeHtml(c.name)}</div>
                          <div style="font-size:11px; color:var(--cj-drawer-ink-muted);">${escapeHtml(c.statusLabel)}${
                            c.boundWbs.length ? ` · 关联 ${c.boundWbs.length} 本世界书` : ''
                          }</div>
                        </div>
                        <button type="button" class="cj-drawer-tc-btn" style="padding:2px 7px;" data-tc-act="unselect-card" data-avatar="${escapeHtml(c.avatar)}" title="取消删除此卡">×</button>
                      </div>`
                    )
                    .join('')
                : `<div style="font-size:12px; color:var(--cj-drawer-ink-muted); padding:10px 2px;">未勾选任何角色卡。</div>`
            }
          </div>
        </div>

        <div class="cj-drawer-tc-panel-box">
          <div class="cj-drawer-tc-panel-box__title">
            <span>连带清理的独占世界书（${plan.activeLinkedDeleteList.length} / ${plan.exclusiveList.length} 本）</span>
            <span style="font-size:11px; font-weight:normal; color:var(--cj-drawer-ink-muted);">取消勾选可单独保留</span>
          </div>
          <div class="cj-drawer-tc-row-list">
            ${
              plan.exclusiveList.length
                ? plan.exclusiveList
                    .map(
                      (w) => `
                      <label class="cj-drawer-tc-wb-row" style="cursor:pointer;">
                        <input type="checkbox" class="cj-drawer-tc-check" data-tc-change="toggle-linked-wb" data-wbkey="${escapeHtml(w.key)}" ${w.willDelete ? 'checked' : ''} />
                        <div style="min-width:0;">
                          <div style="font-weight:500; word-break:break-word;">📖 ${escapeHtml(w.name)}</div>
                          <div style="font-size:11px; color:var(--cj-drawer-ink-muted);">仅由待删卡《${escapeHtml(w.owners.slice(0, 2).join('》《'))}》${w.owners.length > 2 ? '等' : ''}绑定</div>
                        </div>
                      </label>`
                    )
                    .join('')
                : `<div style="font-size:12px; color:var(--cj-drawer-ink-muted); padding:10px 2px;">本次待删角色没有独占的世界书。</div>`
            }
            ${
              plan.activeOrphanDeleteList.length
                ? `<div style="font-size:11.5px; font-weight:600; color:var(--cj-drawer-tc-warn); margin-top:6px;">另含您手动勾选的历史无主世界书（${plan.activeOrphanDeleteList.length} 本）：</div>` +
                  plan.activeOrphanDeleteList
                    .map(
                      (w) => `
                      <div class="cj-drawer-tc-wb-row" style="justify-content:space-between; align-items:center;">
                        <span>📖 ${escapeHtml(w.name)}</span>
                        <button type="button" class="cj-drawer-tc-btn" style="padding:1px 6px;" data-tc-act="toggle-orphan-wb" data-wbkey="${escapeHtml(w.key)}">移出</button>
                      </div>`
                    )
                    .join('')
                : ''
            }
          </div>

          ${
            plan.sharedProtectedList.length
              ? `<div style="margin-top:6px; padding-top:6px; border-top:1px dashed var(--cj-drawer-rule); font-size:11.5px; color:var(--cj-drawer-tc-safe);">
                  <b>🔒 已自动保护不删的共享/全局世界书（${plan.sharedProtectedList.length} 本）：</b>
                  <div style="margin-top:3px; color:var(--cj-drawer-ink-sec); max-height:74px; overflow-y:auto;">
                    ${plan.sharedProtectedList
                      .map((w) => `<div>· 《${escapeHtml(w.name)}》（原因：${escapeHtml(w.reasons.slice(0, 2).join('、'))}）</div>`)
                      .join('')}
                  </div>
                </div>`
              : ''
          }
        </div>
      </div>`;
  }

  function renderModal() {
    if (!backdropEl) return;
    const curPrefs = getPrefs();
    syncThemeSurface();

    if (state.scanning) {
      const { current, total } = state.scanProgress;
      const pct = total > 0 ? Math.round((current / total) * 100) : 10;
      backdropEl.innerHTML = `
        <section class="cj-drawer-tc-modal" role="dialog" aria-label="酒馆瘦身清理窗">
          <header class="cj-drawer-tc-head">
            <div class="cj-drawer-tc-title-group">
              <span class="cj-drawer-tc-seal">✦</span>
              <span class="cj-drawer-tc-title">酒馆瘦身 · 角色卡与世界书联动清理</span>
            </div>
          </header>
          <div class="cj-drawer-tc-body">
            <div class="cj-drawer-tc-progress-wrap">
              <div style="font-family:var(--cj-drawer-font-serif); font-size:15px;" data-tc-role="scan-text">
                正在逐卡核验聊天记录与全部历史聊天档世界书（${current} / ${total}）…
              </div>
              <div class="cj-drawer-tc-bar-track"><div class="cj-drawer-tc-bar-fill" data-tc-role="scan-fill" style="width:${pct}%"></div></div>
              <div style="font-size:12px; color:var(--cj-drawer-ink-muted);">正在区分「真聊过（自动锁死）」与「仅点开过开场白未发言」，并全量扫描老聊天世界书引用，请稍候…</div>
            </div>
          </div>
        </section>`;
      return;
    }

    if (state.deleting) {
      const { phase, current, total, logs } = state.deleteProgress;
      const pct = total > 0 ? Math.round((current / total) * 100) : 0;
      backdropEl.innerHTML = `
        <section class="cj-drawer-tc-modal" role="dialog" aria-label="正在执行串行清理">
          <header class="cj-drawer-tc-head">
            <div class="cj-drawer-tc-title-group">
              <span class="cj-drawer-tc-seal">✦</span>
              <span class="cj-drawer-tc-title">正在串行安全清理（防并发漏删）</span>
            </div>
            <div class="cj-drawer-tc-head-acts">
              <button type="button" class="cj-drawer-tc-btn cj-drawer-tc-btn--danger" data-tc-act="abort-delete" ${state.abortRequested ? 'disabled' : ''}>
                ${state.abortRequested ? '正在停止…' : '立即停止后续项'}
              </button>
            </div>
          </header>
          <div class="cj-drawer-tc-body">
            <div class="cj-drawer-tc-progress-wrap">
              <div style="font-family:var(--cj-drawer-font-serif); font-size:15px;" data-tc-role="del-phase">${escapeHtml(phase)}</div>
              <div style="font-size:12.5px; color:var(--cj-drawer-ink-muted);" data-tc-role="del-count">${current} / ${total}（${pct}%）</div>
              <div class="cj-drawer-tc-bar-track"><div class="cj-drawer-tc-bar-fill" data-tc-role="del-fill" style="width:${pct}%"></div></div>
              <div class="cj-drawer-tc-log-box" data-tc-role="del-logs">
                ${logs.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}
              </div>
            </div>
          </div>
        </section>`;
      return;
    }

    const plan = computeWorldbookPlan();
    const totalCards = state.cards.length;
    const hardLockedCount = state.cards.filter((c) => c.hardLocked).length;
    const greetingCount = state.cards.filter((c) => !isCardLocked(c) && c.status === 'greeting_only').length;
    const untouchedCount = state.cards.filter((c) => !isCardLocked(c) && c.status === 'untouched').length;
    const cleanableCount = greetingCount + untouchedCount;
    const totalDeleteWbs = plan.activeLinkedDeleteList.length + plan.activeOrphanDeleteList.length;

    let toolbarHtml = '';
    if (state.view === 'cards') {
      toolbarHtml = `
        <div class="cj-drawer-tc-toolbar">
          <div class="cj-drawer-tc-toolbar-row">
            <input type="text" class="cj-drawer-tc-search" data-tc-input="card-search" value="${escapeHtml(state.searchQuery)}" placeholder="搜角色名、作者、标签或关联的世界书名…" />
            <select class="cj-drawer-tc-select" data-tc-change="sort-mode">
              <option value="name_asc" ${state.sortMode === 'name_asc' ? 'selected' : ''}>按名称排序</option>
              <option value="wb_first" ${state.sortMode === 'wb_first' ? 'selected' : ''}>带世界书优先</option>
              <option value="added_desc" ${state.sortMode === 'added_desc' ? 'selected' : ''}>最近导入优先</option>
              <option value="added_asc" ${state.sortMode === 'added_asc' ? 'selected' : ''}>最早导入优先</option>
            </select>
            <button type="button" class="cj-drawer-tc-btn" data-tc-act="select-visible-all">全选当前列表</button>
            <button type="button" class="cj-drawer-tc-btn" data-tc-act="clear-card-selection">清空勾选</button>
          </div>
          <div class="cj-drawer-tc-chips">
            <button type="button" class="cj-drawer-tc-chip ${state.filterMode === 'cleanable' ? 'is-active' : ''}" data-tc-act="set-filter" data-filter="cleanable">全部可清理 (${cleanableCount})</button>
            <button type="button" class="cj-drawer-tc-chip ${state.filterMode === 'untouched' ? 'is-active' : ''}" data-tc-act="set-filter" data-filter="untouched">从未点开 · 0记录 (${untouchedCount})</button>
            <button type="button" class="cj-drawer-tc-chip ${state.filterMode === 'greeting' ? 'is-active' : ''}" data-tc-act="set-filter" data-filter="greeting">💬 仅点开开场白 · 未发言 (${greetingCount})</button>
            <button type="button" class="cj-drawer-tc-chip ${state.filterMode === 'locked' ? 'is-active' : ''}" data-tc-act="set-filter" data-filter="locked">🔒 已锁死保护 (${totalCards - cleanableCount})</button>
            <button type="button" class="cj-drawer-tc-chip ${state.filterMode === 'all' ? 'is-active' : ''}" data-tc-act="set-filter" data-filter="all">全部馆藏 (${totalCards})</button>
          </div>
        </div>`;
    } else if (state.view === 'orphans') {
      toolbarHtml = `
        <div class="cj-drawer-tc-toolbar">
          <div class="cj-drawer-tc-toolbar-row">
            <input type="text" class="cj-drawer-tc-search" data-tc-input="orphan-search" value="${escapeHtml(state.orphanSearchQuery)}" placeholder="搜无主世界书名称…" />
            <button type="button" class="cj-drawer-tc-btn" data-tc-act="select-visible-orphans">全选当前搜出的无主书</button>
            <button type="button" class="cj-drawer-tc-btn" data-tc-act="clear-orphan-selection">清空无主书勾选</button>
          </div>
        </div>`;
    }

    backdropEl.innerHTML = `
      <section class="cj-drawer-tc-modal" role="dialog" aria-label="酒馆瘦身清理窗">
        <header class="cj-drawer-tc-head">
          <div class="cj-drawer-tc-title-group">
            <span class="cj-drawer-tc-seal">✦</span>
            <span class="cj-drawer-tc-title">酒馆瘦身 · 删卡与世界书联动清理</span>
            <span class="cj-drawer-tc-sub">${escapeHtml(state.scanError || state.scanDoneText || '真聊过的卡硬件锁死禁删 · 不改动藏笺馆藏')}</span>
          </div>
          <div class="cj-drawer-tc-head-acts">
            <button type="button" class="cj-drawer-tc-btn" data-tc-act="rescan">重新盘点</button>
            <button type="button" class="cj-drawer-tc-btn" data-tc-act="toggle-theme">外观：${THEME_LABELS[curPrefs.theme] || '随馆'}</button>
            <button type="button" class="cj-drawer-tc-btn" data-tc-act="disable-and-close" title="关闭窗口并把清理功能开关关回隐藏状态">用完即关</button>
            <button type="button" class="cj-drawer-tc-btn" data-tc-act="close">关闭 ×</button>
          </div>
        </header>

        <div class="cj-drawer-tc-summary-bar">
          <span class="cj-drawer-tc-summary-item">总计 <b>${totalCards}</b> 张${plan.deletingCards.length ? ` → 删后 <b>${Math.max(0, totalCards - plan.deletingCards.length)}</b>` : ''}</span>
          <span class="cj-drawer-tc-summary-sep">·</span>
          <span class="cj-drawer-tc-summary-item is-safe">🔒 锁死禁删 <b>${hardLockedCount}</b></span>
          <span class="cj-drawer-tc-summary-sep">·</span>
          <span class="cj-drawer-tc-summary-item is-warn">💬 仅开场白 <b>${greetingCount}</b></span>
          <span class="cj-drawer-tc-summary-sep">·</span>
          <span class="cj-drawer-tc-summary-item is-accent">已选待删 <b>${plan.deletingCards.length}</b> 卡 / <b>${totalDeleteWbs}</b> 书</span>
        </div>

        <div class="cj-drawer-tc-nav">
          <div class="cj-drawer-tc-tabs">
            <button type="button" class="cj-drawer-tc-tab ${state.view === 'cards' ? 'is-active' : ''}" data-tc-act="set-view" data-view="cards">
              1. 勾选待删角色卡 (${plan.deletingCards.length})
            </button>
            <button type="button" class="cj-drawer-tc-tab ${state.view === 'orphans' ? 'is-active' : ''}" data-tc-act="set-view" data-view="orphans">
              2. 历史残留无主世界书 (${plan.activeOrphanDeleteList.length}/${plan.orphanWbs.length})
            </button>
            <button type="button" class="cj-drawer-tc-tab ${state.view === 'confirm' ? 'is-active' : ''}" data-tc-act="set-view" data-view="confirm">
              3. 核对清单并执行清理
            </button>
          </div>
          <label class="cj-drawer-tc-fav-guard">
            <input type="checkbox" data-tc-change="protect-fav" ${curPrefs.cleanerProtectFav ? 'checked' : ''} />
            <span>默认保护酒馆星标（★）收藏卡</span>
          </label>
        </div>

        ${toolbarHtml}

        <div class="cj-drawer-tc-body">
          ${
            state.scanError
              ? `<div class="cj-drawer-tc-banner cj-drawer-tc-banner--warn"><div>${escapeHtml(state.scanError)}</div><button type="button" class="cj-drawer-tc-btn" data-tc-act="rescan">重试</button></div>`
              : state.view === 'cards'
                ? renderCardsBody(plan)
                : state.view === 'orphans'
                  ? renderOrphansBody(plan)
                  : renderConfirmBody(plan)
          }
        </div>

        <footer class="cj-drawer-tc-foot">
          <div class="cj-drawer-tc-foot-summary">
            已勾选删除 <b>${plan.deletingCards.length}</b> 张角色卡，将一并清理 <b>${plan.activeLinkedDeleteList.length}</b> 本独占世界书${
              plan.activeOrphanDeleteList.length ? ` + <b>${plan.activeOrphanDeleteList.length}</b> 本历史无主世界书` : ''
            }${plan.sharedProtectedList.length ? `（另有 ${plan.sharedProtectedList.length} 本共享世界书已自动保护保留）` : ''}
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            ${
              state.view !== 'confirm'
                ? `<button type="button" class="cj-drawer-tc-btn cj-drawer-tc-btn--primary" data-tc-act="set-view" data-view="confirm" ${
                    plan.deletingCards.length + totalDeleteWbs === 0 ? 'disabled' : ''
                  }>下一步：核对删除清单 →</button>`
                : `<button type="button" class="cj-drawer-tc-btn" data-tc-act="set-view" data-view="cards">← 返回改选</button>
                   <button type="button" class="cj-drawer-tc-btn cj-drawer-tc-btn--danger" data-tc-act="execute-delete" ${
                     plan.deletingCards.length + totalDeleteWbs === 0 ? 'disabled' : ''
                   }>确认永久删除（${plan.deletingCards.length} 卡 + ${totalDeleteWbs} 书）</button>`
            }
          </div>
        </footer>
      </section>`;
  }

  function rerenderPreservingFocus() {
    if (!backdropEl || state.scanning || state.deleting) return;
    const activeInput = document.activeElement;
    const isCardSearch = activeInput?.dataset?.tcInput === 'card-search';
    const isOrphanSearch = activeInput?.dataset?.tcInput === 'orphan-search';
    const selStart = activeInput?.selectionStart ?? null;
    const selEnd = activeInput?.selectionEnd ?? null;

    renderModal();

    if (isCardSearch || isOrphanSearch) {
      const selector = isCardSearch ? '[data-tc-input="card-search"]' : '[data-tc-input="orphan-search"]';
      const nextInput = backdropEl.querySelector(selector);
      if (nextInput) {
        nextInput.focus();
        nextInput.addEventListener(
          'compositionstart',
          () => {
            isComposingSearch = true;
          },
          { once: true }
        );
        nextInput.addEventListener(
          'compositionend',
          (e) => {
            isComposingSearch = false;
            handleModalInput(e);
          },
          { once: true }
        );
        try {
          if (selStart !== null) nextInput.setSelectionRange(selStart, selEnd);
        } catch (_) {}
      }
    }
  }

  function handleModalInput(ev) {
    const kind = ev.target?.dataset?.tcInput;
    if (!kind) return;
    if (ev.isComposing || isComposingSearch) return;
    if (kind === 'card-search') {
      state.searchQuery = ev.target.value || '';
      rerenderPreservingFocus();
    } else if (kind === 'orphan-search') {
      state.orphanSearchQuery = ev.target.value || '';
      rerenderPreservingFocus();
    }
  }

  function handleModalChange(ev) {
    const kind = ev.target?.dataset?.tcChange;
    if (kind === 'protect-fav') {
      const p = getPrefs();
      p.cleanerProtectFav = Boolean(ev.target.checked);
      savePrefs();
      if (p.cleanerProtectFav) {
        state.cards.forEach((c) => {
          if (c.isFav) state.selectedAvatars.delete(c.avatar);
        });
      }
      renderModal();
    } else if (kind === 'sort-mode') {
      state.sortMode = ev.target.value || 'name_asc';
      renderModal();
    } else if (kind === 'toggle-linked-wb') {
      const wbKey = ev.target.dataset.wbkey;
      if (!wbKey) return;
      if (ev.target.checked) state.excludedLinkedWbs.delete(wbKey);
      else state.excludedLinkedWbs.add(wbKey);
      renderModal();
    }
  }

  function handleModalClick(ev) {
    if (ev.target === backdropEl && !state.deleting && !state.scanning) {
      close();
      return;
    }

    const node = ev.target.closest('[data-tc-act]');
    if (!node) return;
    const act = node.dataset.tcAct;

    if (act === 'close') {
      if (!state.deleting) close();
      return;
    }
    if (act === 'disable-and-close') {
      if (!state.deleting) {
        close();
        onDisableCleanerAndClose?.();
      }
      return;
    }
    if (act === 'toggle-theme') {
      onToggleTheme?.();
      renderModal();
      return;
    }
    if (act === 'rescan') {
      scanTavernLibrary();
      return;
    }
    if (act === 'dismiss-report') {
      state.lastReport = null;
      renderModal();
      return;
    }
    if (act === 'set-view') {
      state.view = node.dataset.view || 'cards';
      renderModal();
      return;
    }
    if (act === 'set-filter') {
      state.filterMode = node.dataset.filter || 'cleanable';
      renderModal();
      return;
    }
    if (act === 'toggle-card') {
      const avatar = node.dataset.avatar;
      const card = state.cards.find((c) => c.avatar === avatar);
      if (!card || isCardLocked(card)) return;

      const nextChecked = !state.selectedAvatars.has(avatar);
      const filtered = getFilteredCards();

      if (ev.shiftKey && state.lastClickedAvatar) {
        const i1 = filtered.findIndex((c) => c.avatar === state.lastClickedAvatar);
        const i2 = filtered.findIndex((c) => c.avatar === avatar);
        if (i1 >= 0 && i2 >= 0) {
          const [from, to] = i1 < i2 ? [i1, i2] : [i2, i1];
          for (let i = from; i <= to; i += 1) {
            if (!isCardLocked(filtered[i])) {
              if (nextChecked) state.selectedAvatars.add(filtered[i].avatar);
              else state.selectedAvatars.delete(filtered[i].avatar);
            }
          }
          state.lastClickedAvatar = avatar;
          renderModal();
          return;
        }
      }

      if (nextChecked) state.selectedAvatars.add(avatar);
      else state.selectedAvatars.delete(avatar);
      state.lastClickedAvatar = avatar;
      renderModal();
      return;
    }
    if (act === 'unselect-card') {
      state.selectedAvatars.delete(node.dataset.avatar);
      renderModal();
      return;
    }
    if (act === 'select-visible-all') {
      getFilteredCards().forEach((c) => {
        if (!isCardLocked(c)) state.selectedAvatars.add(c.avatar);
      });
      renderModal();
      return;
    }
    if (act === 'clear-card-selection') {
      state.selectedAvatars.clear();
      state.excludedLinkedWbs.clear();
      renderModal();
      return;
    }
    if (act === 'toggle-orphan-wb') {
      const k = node.dataset.wbkey;
      if (!k) return;
      if (state.selectedOrphanWbs.has(k)) state.selectedOrphanWbs.delete(k);
      else state.selectedOrphanWbs.add(k);
      renderModal();
      return;
    }
    if (act === 'select-visible-orphans') {
      const q = state.orphanSearchQuery.trim().toLowerCase();
      computeWorldbookPlan()
        .orphanWbs.filter((w) => !q || w.name.toLowerCase().includes(q))
        .forEach((w) => state.selectedOrphanWbs.add(w.key));
      renderModal();
      return;
    }
    if (act === 'clear-orphan-selection') {
      state.selectedOrphanWbs.clear();
      renderModal();
      return;
    }
    if (act === 'execute-delete') {
      executeSerialDeletion();
      return;
    }
    if (act === 'abort-delete') {
      state.abortRequested = true;
      renderModal();
    }
  }

  async function open() {
    ensureMounted();
    state.open = true;
    backdropEl.hidden = false;
    await scanTavernLibrary();
  }

  function close() {
    if (state.deleting) return false;
    state.open = false;
    if (backdropEl) backdropEl.hidden = true;
    return true;
  }

  function isOpen() {
    return state.open;
  }

  return {
    open,
    close,
    isOpen,
    applyTheme,
  };
}
