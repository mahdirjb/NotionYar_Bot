// app/static/app.js
// NotionYar Telegram Mini App

(function () {
  const tg = window.Telegram?.WebApp;
  const nativeFetch = window.fetch.bind(window);
  const OFFLINE_DB_NAME = "notionyar-offline";
  const OFFLINE_DB_VERSION = 1;
  const OFFLINE_QUEUE_STORE = "mutation-queue";
  const OFFLINE_CACHE_DB_NAME = "notionyar-offline-cache";
  const OFFLINE_CACHE_DB_VERSION = 1;
  const OFFLINE_CACHE_STORE = "api-responses";
  const FREQUENT_API_CACHE_KEY = "notionyar_frequent_api_cache_v1";
  const FREQUENT_API_CACHE_LIMIT = 80;
  const LAST_CACHE_WRITE_KEY = "notionyar_last_cache_write";
  const LAST_DATA_SYNC_KEY = "notionyar_last_data_sync";
  const LAST_MAIN_TAB_KEY = "notionyar_last_main_tab";
  const OFFLINE_CACHE_MAX_ENTRIES = 320;
  const OFFLINE_CACHE_MAX_AGE = 45 * 24 * 60 * 60 * 1000;
  let offlineMutationQueued = false;
  let pendingQueueCount = 0;
  let directQueueFlush;
  let logoutInProgress = false;
  let originReachable = navigator.onLine;
  let networkRefreshUntil = 0;
  let currentReportPeriod = "7d";
  let currentReportData = null;
  let advancedReportView = "cards";
  let advancedFilteredDays = [];
  let advancedLifeSelections = [];
  let advancedLifeMatch = "any";
  let advancedPrayerMatch = "any";
  let advancedPrayerRulesState = {};
  let spiritualReportGroup = "day";
  let spiritualReportPayload = null;
  let spiritualReportPage = 1;
  let spiritualReportPageSize = Number(localStorage.getItem("notionyar_spiritual_report_page_size")) || 7;
  let spiritualReportSort = localStorage.getItem("notionyar_spiritual_report_sort") || "newest";
  let spiritualReportDisplay = localStorage.getItem("notionyar_spiritual_report_display") || "cards";
  let spiritualAnalysisSection = "timeline";
  let spiritualReportPeriod = "7d";
  let spiritualReportCacheKey = "period=7d";
  let spiritualReportEditMode = false;
  const spiritualReportSelection = new Set();
  let spiritualCachePatchQueue = Promise.resolve();
  const spiritualReportPrayers = new Set(["sobh", "zohr", "asr", "maghreb", "eshsa"]);
  let lifeHistorySearchTimer = null;
  const recentLifeEntries = [];
  let notesSchemaData = null;
  let notesItems = [];
  let notesCursor = null;
  let notesNextCursor = null;
  let notesCursorStack = [];
  let notesSelectedTagId = "";
  const notesFilterTagIds = new Set();
  let notesCurrentView = "all";
  let notesSearchTimer = null;
  let activeNoteDetail = null;
  let activeNoteMode = "read";
  let noteOpenGeneration = 0;
  let stealthUiBound = false;
  const dataCache = {
    lifeHistory: null,
    lifeRadar: null,
    habits: new Map(),
    spiritual: new Map(),
    spiritualReports: new Map(),
    quranHistory: null,
    habitAnalytics: new Map(),
    reports: new Map(),
    notes: new Map(),
    noteDetails: new Map(),
  };
  const FEATURE_FLAGS = Object.freeze({
    adminUsers: false,
  });
  const UI_FONT_SCALE_KEY = "notionyar_ui_font_scale";
  const REPORT_FONT_SCALE_KEY = "notionyar_report_font_scale";
  const DEFAULT_UI_FONT_SCALE = 110;
  const DEFAULT_REPORT_FONT_SCALE = 110;
  const UI_PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

  function normalizeUIFontScale(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return DEFAULT_UI_FONT_SCALE;
    return Math.min(140, Math.max(90, Math.round(numeric / 5) * 5));
  }

  function applyUIFontScale(value, persist = false) {
    const scale = normalizeUIFontScale(value);
    const displayScale = String(scale).replace(/\d/g, (digit) => UI_PERSIAN_DIGITS[Number(digit)]);
    document.documentElement.style.setProperty("--ui-font-scale", String(scale / 100));
    document.documentElement.dataset.fontScale = String(scale);
    if (persist) localStorage.setItem(UI_FONT_SCALE_KEY, String(scale));
    const slider = document.getElementById("uiFontScale");
    const output = document.getElementById("uiFontScaleValue");
    const overviewValue = document.getElementById("adminCurrentFontScale");
    if (slider) slider.value = String(scale);
    if (output) output.textContent = `${displayScale}٪`;
    if (overviewValue) overviewValue.textContent = `${displayScale}٪`;
    document.querySelectorAll("[data-ui-font-scale]").forEach((button) => {
      button.classList.toggle("active", Number(button.dataset.uiFontScale) === scale);
    });
    return scale;
  }

  function applyReportFontScale(value, persist = false) {
    const scale = normalizeUIFontScale(value);
    const displayScale = String(scale).replace(/\d/g, (digit) => UI_PERSIAN_DIGITS[Number(digit)]);
    document.documentElement.style.setProperty("--report-font-scale", String(scale / 100));
    document.documentElement.dataset.reportFontScale = String(scale);
    if (persist) localStorage.setItem(REPORT_FONT_SCALE_KEY, String(scale));
    const slider = document.getElementById("reportFontScale");
    const output = document.getElementById("reportFontScaleValue");
    const overviewValue = document.getElementById("adminCurrentReportFontScale");
    if (slider) slider.value = String(scale);
    if (output) output.textContent = `${displayScale}٪`;
    if (overviewValue) overviewValue.textContent = `${displayScale}٪`;
    document.querySelectorAll("[data-report-font-scale]").forEach((button) => {
      button.classList.toggle("active", Number(button.dataset.reportFontScale) === scale);
    });
    return scale;
  }

  applyUIFontScale(localStorage.getItem(UI_FONT_SCALE_KEY) || DEFAULT_UI_FONT_SCALE);
  applyReportFontScale(localStorage.getItem(REPORT_FONT_SCALE_KEY) || localStorage.getItem(UI_FONT_SCALE_KEY) || DEFAULT_REPORT_FONT_SCALE);

  function invalidateDataCache(...keys) {
    keys.forEach((key) => {
      if (dataCache[key] instanceof Map) dataCache[key].clear();
      else dataCache[key] = null;
    });
  }

  const UI_ICON_MAP = {
    "#btnExportReports": "download",
    "#btnRefreshReports": "refresh-cw",
  };
  let iconObserver = null;
  let iconRefreshQueued = false;

  function installMappedIcons() {
    Object.entries(UI_ICON_MAP).forEach(([selector, iconName]) => {
      document.querySelectorAll(selector).forEach((element) => {
        if (element.querySelector(":scope > .ui-icon")) return;
        const icon = document.createElement("i");
        icon.className = "ui-icon";
        icon.setAttribute("data-lucide", iconName);
        element.prepend(icon);
      });
    });
  }

  function refreshIconography() {
    if (iconObserver) iconObserver.disconnect();
    installMappedIcons();
    if (window.lucide) {
      window.lucide.createIcons({ attrs: { "stroke-width": 1.8 } });
    }
    if (iconObserver) {
      iconObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
    }
  }

  function setupIconography() {
    refreshIconography();
    iconObserver = new MutationObserver(() => {
      if (iconRefreshQueued) return;
      iconRefreshQueued = true;
      requestAnimationFrame(() => {
        iconRefreshQueued = false;
        refreshIconography();
      });
    });
    iconObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  if (tg) {
    tg.ready();
    tg.expand();
  }

  function openOfflineDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error("IndexedDB is not available"));
        return;
      }
      const request = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(OFFLINE_QUEUE_STORE)) {
          db.createObjectStore(OFFLINE_QUEUE_STORE, { keyPath: "id", autoIncrement: true });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function getOfflineQueueItems() {
    const db = await openOfflineDb();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(OFFLINE_QUEUE_STORE, "readonly");
      const request = transaction.objectStore(OFFLINE_QUEUE_STORE).getAll();
      request.onsuccess = () => {
        db.close();
        resolve(request.result || []);
      };
      request.onerror = () => {
        db.close();
        reject(request.error);
      };
    });
  }

  async function getOfflineQueueCount() {
    try {
      return (await getOfflineQueueItems()).filter((item) => item.owner === offlineAccount(currentUser)).length;
    } catch (_) {
      return pendingQueueCount;
    }
  }

  function openOfflineCacheDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error("IndexedDB is not available"));
        return;
      }
      const request = indexedDB.open(OFFLINE_CACHE_DB_NAME, OFFLINE_CACHE_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(OFFLINE_CACHE_STORE)) {
          db.createObjectStore(OFFLINE_CACHE_STORE, { keyPath: "url" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function cacheOfflineApiResponse(request, response) {
    if (!response?.ok || !request?.url) return;
    const owner = offlineAccount(currentUser);
    try {
      const body = await response.clone().text();
      const headers = {};
      response.headers.forEach((value, key) => {
        if (!["content-encoding", "content-length"].includes(key.toLowerCase())) headers[key] = value;
      });
      const db = await openOfflineCacheDb();
      await new Promise((resolve, reject) => {
        const transaction = db.transaction(OFFLINE_CACHE_STORE, "readwrite");
        transaction.objectStore(OFFLINE_CACHE_STORE).put({
          url: request.url,
          body,
          status: response.status,
          statusText: response.statusText,
          headers,
          updatedAt: Date.now(),
          owner,
        });
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
      });
      db.close();
      localStorage.setItem(LAST_CACHE_WRITE_KEY, String(Date.now()));
    } catch (error) {
      console.warn("Could not cache API response for offline use", error);
    }
  }

  async function getOfflineApiResponse(url) {
    try {
      const db = await openOfflineCacheDb();
      const item = await new Promise((resolve, reject) => {
        const transaction = db.transaction(OFFLINE_CACHE_STORE, "readonly");
        const request = transaction.objectStore(OFFLINE_CACHE_STORE).get(url);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
      db.close();
      if (!item || (item.owner && item.owner !== offlineAccount(currentUser))) return null;
      const headers = new Headers(item.headers || { "Content-Type": "application/json" });
      headers.set("X-Offline-Cache", "indexeddb");
      headers.set("X-Offline-Cache-Time", String(item.updatedAt || 0));
      return new Response(item.body, {
        status: item.status || 200,
        statusText: item.statusText || "OK",
        headers,
      });
    } catch (_) {
      return null;
    }
  }

  async function clearOfflineApiCache() {
    try {
      const db = await openOfflineCacheDb();
      await new Promise((resolve, reject) => {
        const transaction = db.transaction(OFFLINE_CACHE_STORE, "readwrite");
        transaction.objectStore(OFFLINE_CACHE_STORE).clear();
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
      });
      db.close();
    } catch (_) {}
  }

  function offlineAccount(user) {
    if (user?.id == null) return null;
    const source = user._is_dev_mock ? "dev" : user.auth_source || "telegram";
    return `${source}:${user.id}`;
  }

  async function claimLegacyQueue(owner) {
    if (!owner) return;
    const items = (await getOfflineQueueItems()).filter((item) => !item.owner);
    if (!items.length) return;
    await writeOfflineQueue((store) => {
      for (const item of items) {
        const request = store.get(item.id);
        request.onsuccess = () => {
          if (request.result && !request.result.owner) store.put({ ...request.result, owner });
        };
      }
    });
  }

  async function writeOfflineQueue(write) {
    const db = await openOfflineDb();
    try {
      await new Promise((resolve, reject) => {
        const transaction = db.transaction(OFFLINE_QUEUE_STORE, "readwrite", { durability: "strict" });
        write(transaction.objectStore(OFFLINE_QUEUE_STORE));
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error || new Error("Offline queue write aborted"));
      });
    } finally {
      db.close();
    }
  }

  async function enqueueOfflineMutation(request, owner, reason = "ارتباط با سرور برقرار نشد") {
    if (!owner) throw new Error("برای ذخیرهٔ آفلاین ابتدا وارد حساب شوید.");
    const headers = {};
    request.headers.forEach((value, key) => {
      if (!["content-length", "host"].includes(key.toLowerCase())) headers[key] = value;
    });
    const item = {
      url: request.url,
      method: request.method,
      headers,
      body: await request.clone().text(),
      createdAt: Date.now(),
      owner,
    };
    try {
      await writeOfflineQueue((store) => store.add(item));
    } catch (error) {
      console.error("Could not save offline change", error);
      throw new Error("ذخیره روی دستگاه انجام نشد. فضای ذخیره‌سازی را بررسی و دوباره تلاش کنید.");
    }
    const count = await getOfflineQueueCount();
    updateSyncStatus({ count });
    navigator.serviceWorker?.getRegistration().then((registration) =>
      registration?.sync?.register("notionyar-sync")).catch(() => {});
    return new Response(JSON.stringify({ success: false, queued: true, reason }), {
      status: 202,
      headers: { "Content-Type": "application/json", "X-Offline-Queued": "1" },
    });
  }

  async function flushOfflineQueueDirectly() {
    if (!navigator.onLine || !offlineAccount(currentUser)) return;
    if (navigator.serviceWorker?.controller) {
      postToServiceWorker({ type: "FLUSH_QUEUE", owner: offlineAccount(currentUser) });
      return;
    }
    if (directQueueFlush) return directQueueFlush;
    const run = () => flushPageQueue(offlineAccount(currentUser));
    directQueueFlush = (navigator.locks ? navigator.locks.request("notionyar-outbox", run) : run())
      .finally(() => { directQueueFlush = null; });
    return directQueueFlush;
  }

  async function flushPageQueue(owner) {
    const items = (await getOfflineQueueItems().catch(() => [])).filter((item) => item.owner === owner);
    if (!items.length) {
      updateSyncStatus({ online: true, count: 0 });
      return;
    }
    updateSyncStatus({ online: true, count: items.length, syncing: true });
    let synced = 0;
    for (const item of items) {
      try {
        if (offlineAccount(currentUser) !== owner) break;
        const session = await nativeFetch("/api/me", { headers: item.headers, cache: "no-store" });
        if (!session.ok || offlineAccount((await session.json()).user) !== owner) {
          showToast("برای همگام‌سازی دوباره وارد حساب وب شوید", "warning");
          break;
        }
        const response = await nativeFetch(item.url, {
          method: item.method,
          headers: item.headers,
          body: item.body || undefined,
          credentials: "include",
        });
        if (response.status === 401 || response.status === 403) {
          showToast("برای همگام‌سازی دوباره وارد حساب وب شوید", "warning");
          break;
        }
        if (!response.ok) {
          const detail = await mutationErrorDetail(response);
          setMutationStatus("error", new URL(item.url).pathname, `همگام‌سازی انجام نشد: ${detail}`);
          showToast(`همگام‌سازی انجام نشد: ${detail}`, "error", 8000);
          break;
        }
        await writeOfflineQueue((store) => store.delete(item.id));
        synced += 1;
      } catch (_) {
        break;
      }
    }
    const remaining = await getOfflineQueueCount();
    updateSyncStatus({ online: true, count: remaining });
    if (synced) {
      localStorage.setItem(LAST_DATA_SYNC_KEY, String(Date.now()));
      if (remaining === 0) recentLifeEntries.splice(0, recentLifeEntries.length, ...recentLifeEntries.filter((item) => !item.offline_pending));
      showToast(`${synced} مورد آفلاین با موفقیت همگام شد`, "success");
      initApp();
    }
  }

  function isTransientNetworkStatus(status) {
    return [408, 425, 429, 502, 503, 504, 520, 521, 522, 523, 524].includes(status);
  }

  function isOfflineEligibleRequest(request) {
    return request.url.startsWith(window.location.origin + "/api/")
      && !request.url.includes("/api/auth/")
      && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method);
  }

  function isOfflineCacheEligibleRequest(request) {
    return request.url.startsWith(window.location.origin + "/api/")
      && !request.url.includes("/api/auth/")
      && request.method === "GET";
  }

  function offlineCacheFreshnessMs(urlValue) {
    const path = new URL(urlValue, window.location.origin).pathname;
    if (path === "/api/notes/schema") return 6 * 60 * 60 * 1000;
    if (/^\/api\/notes\/[^/]+$/.test(path)) return 20 * 60 * 1000;
    if (path === "/api/notes") return 4 * 60 * 1000;
    if (path.includes("/day")) return 2 * 60 * 1000;
    if (path.includes("/report") || path.includes("/analytics") || path.includes("/insights")) return 5 * 60 * 1000;
    if (path.includes("/history")) return 3 * 60 * 1000;
    return 3 * 60 * 1000;
  }

  function isOfflineCachedResponseFresh(response, url) {
    const cachedAt = Number(response.headers.get("X-Offline-Cache-Time") || 0);
    return cachedAt > 0 && Date.now() - cachedAt < offlineCacheFreshnessMs(url);
  }

  function readFrequentApiCache() {
    try {
      const cutoff = Date.now() - (45 * 24 * 60 * 60 * 1000);
      return JSON.parse(localStorage.getItem(FREQUENT_API_CACHE_KEY) || "[]")
        .filter((item) => item?.url && Number(item.lastAccess || 0) >= cutoff);
    } catch (_) {
      return [];
    }
  }

  function trackFrequentApiRequest(request) {
    try {
      const url = new URL(request.url);
      if (request.method !== "GET" || request.headers.get("X-NotionYar-Prime") === "1" || url.origin !== window.location.origin || !url.pathname.startsWith("/api/") || url.pathname.startsWith("/api/auth/") || url.pathname === "/api/me") return;
      const path = `${url.pathname}${url.search}`;
      const entries = readFrequentApiCache();
      const existing = entries.find((item) => item.url === path);
      if (existing) {
        existing.count = Math.min(999, Number(existing.count || 0) + 1);
        existing.lastAccess = Date.now();
      } else {
        entries.push({ url: path, count: 1, lastAccess: Date.now() });
      }
      entries.sort((a, b) => Number(b.lastAccess || 0) - Number(a.lastAccess || 0));
      localStorage.setItem(FREQUENT_API_CACHE_KEY, JSON.stringify(entries.slice(0, FREQUENT_API_CACHE_LIMIT)));
    } catch (_) {}
  }

  function offlineCacheCategory(urlValue) {
    const path = new URL(urlValue, window.location.origin).pathname;
    if (path.startsWith("/api/notes")) return "notes";
    if (path.includes("/day") || path.includes("/history")) return "daily";
    if (path.includes("/report") || path.includes("/analytics") || path.includes("/insights")) return "reports";
    if (path.includes("/options") || path.includes("/schema")) return "settings";
    return "other";
  }

  function formatStorageSize(bytes) {
    const value = Number(bytes || 0);
    if (value < 1024) return `${toPersianDigits(value)} بایت`;
    if (value < 1024 * 1024) return `${toPersianDigits((value / 1024).toFixed(1))} کیلوبایت`;
    return `${toPersianDigits((value / (1024 * 1024)).toFixed(1))} مگابایت`;
  }

  async function pruneOfflineApiCache({ maxAge = OFFLINE_CACHE_MAX_AGE, maxEntries = OFFLINE_CACHE_MAX_ENTRIES } = {}) {
    try {
      const db = await openOfflineCacheDb();
      const items = await new Promise((resolve, reject) => {
        const transaction = db.transaction(OFFLINE_CACHE_STORE, "readonly");
        const request = transaction.objectStore(OFFLINE_CACHE_STORE).getAll();
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error);
      });
      const cutoff = Date.now() - maxAge;
      const sorted = items.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
      const urlsToDelete = sorted.filter((item, index) => Number(item.updatedAt || 0) < cutoff || index >= maxEntries).map((item) => item.url);
      if (urlsToDelete.length) {
        await new Promise((resolve, reject) => {
          const transaction = db.transaction(OFFLINE_CACHE_STORE, "readwrite");
          const store = transaction.objectStore(OFFLINE_CACHE_STORE);
          urlsToDelete.forEach((url) => store.delete(url));
          transaction.oncomplete = resolve;
          transaction.onerror = () => reject(transaction.error);
        });
      }
      db.close();
      return urlsToDelete.length;
    } catch (_) {
      return 0;
    }
  }

  function frequentApiPrimeUrls(limit = 14) {
    const now = Date.now();
    return readFrequentApiCache()
      .map((item) => ({
        ...item,
        score: (Math.log2(Number(item.count || 0) + 1) * 12) + Math.max(0, 12 - ((now - Number(item.lastAccess || 0)) / (24 * 60 * 60 * 1000))),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((item) => item.url);
  }

  function invalidateSpiritualDependentCaches() {
    if (navigator.onLine) networkRefreshUntil = Date.now() + 15000;
    invalidateDataCache("spiritual", "spiritualReports", "reports");
  }

  async function getOfflineCacheStats() {
    try {
      const db = await openOfflineCacheDb();
      const items = await new Promise((resolve, reject) => {
        const transaction = db.transaction(OFFLINE_CACHE_STORE, "readonly");
        const request = transaction.objectStore(OFFLINE_CACHE_STORE).getAll();
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error);
      });
      db.close();
      const categories = items.reduce((result, item) => {
        const category = offlineCacheCategory(item.url);
        result[category] = Number(result[category] || 0) + 1;
        return result;
      }, {});
      return {
        count: items.length,
        bytes: items.reduce((total, item) => total + String(item.body || "").length, 0),
        categories,
        updatedAt: items.reduce((latest, item) => Math.max(latest, Number(item.updatedAt || 0)), 0),
        oldestAt: items.reduce((oldest, item) => Math.min(oldest, Number(item.updatedAt || Date.now())), Date.now()),
      };
    } catch (_) {
      return { count: 0, bytes: 0, categories: {}, updatedAt: 0, oldestAt: 0 };
    }
  }

  async function revalidateOfflineApiRequest(request) {
    try {
      const headers = new Headers(request.headers);
      headers.set("X-NotionYar-Network-Only", "1");
      const response = await nativeFetch(new Request(request, { headers, cache: "no-store" }));
      if (response.ok) {
        originReachable = true;
        await cacheOfflineApiResponse(request, response);
      }
    } catch (_) {
      originReachable = false;
      updateSyncStatus({ online: false });
    }
  }

  async function persistOfflineJson(url, data) {
    const request = new Request(new URL(url, window.location.origin).toString(), { method: "GET" });
    const response = new Response(JSON.stringify(data), {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
    await cacheOfflineApiResponse(request, response);
  }

  async function updateOfflineJson(url, updater) {
    const absoluteUrl = new URL(url, window.location.origin).toString();
    const cached = await getOfflineApiResponse(absoluteUrl);
    if (!cached) return null;
    try {
      const current = await cached.json();
      const updated = updater(current) || current;
      await persistOfflineJson(url, updated);
      return updated;
    } catch (_) {
      return null;
    }
  }

  async function fetchWithOfflineSupport(...args) {
    const request = new Request(args[0], args[1]);
    if (isOfflineEligibleRequest(request)) return fetchMutation(request);
    const cacheEligible = isOfflineCacheEligibleRequest(request);
    const isPrimeRequest = request.headers.get("X-NotionYar-Prime") === "1";
    if (cacheEligible) trackFrequentApiRequest(request);
    const isSessionCheck = new URL(request.url).pathname === "/api/me";
    const forceNetwork = cacheEligible && navigator.onLine && !isPrimeRequest && (Date.now() < networkRefreshUntil || isSessionCheck);
    if (cacheEligible && !forceNetwork && !navigator.onLine) {
      const cached = await getOfflineApiResponse(request.url);
      if (cached) {
        updateSyncStatus({ online: false });
        return cached;
      }
    }

    try {
      let response;
      if (forceNetwork) {
        const headers = new Headers(request.headers);
        headers.set("X-NotionYar-Network-Only", "1");
        response = await nativeFetch(new Request(request, { headers, cache: "no-store" }));
      } else {
        response = await nativeFetch(...args);
      }
      if (response.ok && !response.headers.has("X-Offline-Cache") && !originReachable) {
        updateSyncStatus({ online: true });
        if (pendingQueueCount) flushOfflineQueueDirectly();
      }
      if (response.ok && cacheEligible && !response.headers.has("X-Offline-Cache")) {
        await cacheOfflineApiResponse(request, response);
      }
      if (isTransientNetworkStatus(response.status) && isOfflineCacheEligibleRequest(request)) {
        const cached = await getOfflineApiResponse(request.url);
        if (cached) {
          updateSyncStatus({ online: false });
          return cached;
        }
      }
      return response;
    } catch (error) {
      originReachable = false;
      if (isOfflineCacheEligibleRequest(request)) {
        const cached = await getOfflineApiResponse(request.url);
        if (cached) {
          updateSyncStatus({ online: false });
          return cached;
        }
      }
      throw error;
    }
  }

  let mutationTurn = Promise.resolve();

  function fetchMutation(request) {
    if (logoutInProgress) return Promise.reject(new Error("خروج از حساب در حال انجام است."));
    const owner = offlineAccount(currentUser);
    const run = async () => {
      if (owner !== offlineAccount(currentUser)) throw new Error("حساب فعال تغییر کرده است.");
      const queue = async (reason) => {
        const response = await enqueueOfflineMutation(request, owner, reason);
        offlineMutationQueued = true;
        return response;
      };
      if (!navigator.onLine) return queue();
      if (owner && await getOfflineQueueCount() > 0) {
        const response = await queue("تغییرات قبلی هنوز در صف هستند");
        flushOfflineQueueDirectly();
        return response;
      }
      const headers = new Headers(request.headers);
      headers.set("X-NotionYar-Page-Outbox", "1");
      let response;
      try {
        response = await nativeFetch(new Request(request.clone(), { headers }));
      } catch (_) {
        updateSyncStatus({ online: false });
        return queue();
      }
      if (response.headers.has("X-Offline-Queued")) {
        offlineMutationQueued = true;
        updateSyncStatus({ count: await getOfflineQueueCount() });
      } else if (isTransientNetworkStatus(response.status) && owner) {
        updateSyncStatus({ online: false });
        return queue(await mutationErrorDetail(response));
      } else if (response.ok) {
        localStorage.setItem(LAST_DATA_SYNC_KEY, String(Date.now()));
        networkRefreshUntil = Date.now() + 10000;
        invalidateDataCache("lifeHistory", "lifeRadar", "habits", "spiritual", "spiritualReports", "quranHistory", "habitAnalytics", "reports", "notes", "noteDetails");
      }
      return response;
    };
    const result = mutationTurn.then(run);
    mutationTurn = result.catch(() => {});
    return result;
  }

  let mutationStatusPath = "";
  let mutationStatusKind = "";

  function mutationLabel(path) {
    if (path.startsWith("/api/life-tracker/")) return "روزمرگی";
    if (path.startsWith("/api/habits/")) return "عادات";
    if (path.startsWith("/api/spiritual/")) return "بخش معنوی";
    if (path.startsWith("/api/notes")) return "یادداشت‌ها";
    if (path.startsWith("/api/reminders")) return "یادآورها";
    return "ثبت اطلاعات";
  }

  function setMutationStatus(kind, path, message) {
    const banner = document.getElementById("mutationStatusBanner");
    const text = document.getElementById("mutationStatusText");
    if (!banner || !text) return;
    mutationStatusPath = path;
    mutationStatusKind = kind;
    banner.hidden = false;
    banner.classList.toggle("is-error", kind === "error");
    text.textContent = `${kind === "error" ? "❌" : "⏳"} ${mutationLabel(path)}: ${message}`;
  }

  function clearMutationStatus(path = "") {
    if (path && path !== mutationStatusPath) return;
    const banner = document.getElementById("mutationStatusBanner");
    if (banner) banner.hidden = true;
    mutationStatusPath = "";
    mutationStatusKind = "";
  }

  async function mutationErrorDetail(response) {
    const body = await response.clone().json().catch(() => ({}));
    if (typeof body.detail === "string" && body.detail.trim()) return body.detail.trim();
    if (Array.isArray(body.detail) && body.detail.length) {
      return body.detail.map((item) => `${item.loc?.slice(-1)?.[0] || "فیلد"}: ${item.msg || "نامعتبر"}`).join("؛ ");
    }
    return `درخواست با کد HTTP ${response.status} رد شد.`;
  }

  document.getElementById("btnDismissMutationStatus")?.addEventListener("click", () => clearMutationStatus());

  window.fetch = async (...args) => {
    const request = new Request(args[0], args[1]);
    if (!isOfflineEligibleRequest(request)) return fetchWithOfflineSupport(...args);
    const toastSequence = showToast.sequence || 0;
    const loadingTimer = window.setTimeout(() => {
      if ((showToast.sequence || 0) === toastSequence) showToast("در حال انجام عملیات…", "loading", 0);
    }, 350);
    try {
      const response = await fetchWithOfflineSupport(...args);
      clearTimeout(loadingTimer);
      const path = new URL(request.url).pathname;
      const queued = response.headers.get("X-Offline-Queued") === "1";
      if (queued) {
        const body = await response.clone().json().catch(() => ({}));
        const reason = body.reason ? ` علت: ${body.reason}.` : "";
        setMutationStatus("pending", path, `در صف همگام‌سازی است و هنوز در نوشن ثبت نشده.${reason}`);
      } else if (!response.ok) {
        const detail = await mutationErrorDetail(response);
        setMutationStatus("error", path, `${detail} (HTTP ${response.status})`);
        showToast(`${mutationLabel(path)} ثبت نشد: ${detail}`, "error", 8000);
      } else if (mutationStatusKind === "error" && path === mutationStatusPath) {
        clearMutationStatus(path);
      }
      window.setTimeout(() => {
        const toast = document.getElementById(document.getElementById("noteEditorDialog")?.open ? "noteToast" : "toast");
        if ((showToast.sequence || 0) !== toastSequence && !toast?.classList.contains("loading")) return;
        showToast(queued ? "در صف همگام‌سازی است؛ هنوز در نوشن ثبت نشده" : response.ok ? "عملیات انجام شد" : "عملیات انجام نشد", queued ? "warning" : response.ok ? "success" : "error");
      }, 0);
      return response;
    } catch (error) {
      clearTimeout(loadingTimer);
      setMutationStatus("error", new URL(request.url).pathname, `ارتباط برقرار نشد: ${error.message || "خطای شبکه"}`);
      showToast(error.message || "ارتباط با سرور برقرار نشد", "error");
      throw error;
    }
  };

  function setAuthState(state, message = "") {
    document.body.classList.remove("auth-pending", "auth-required", "authenticated");
    document.body.classList.add(state);
    const error = document.getElementById("loginError");
    if (error) error.textContent = message;
  }

  function updateSyncStatus({ online = originReachable, count = pendingQueueCount, syncing = false } = {}) {
    const status = document.getElementById("syncStatus");
    const text = document.getElementById("syncStatusText");
    if (!status || !text) return;

    originReachable = online;
    pendingQueueCount = count;

    status.classList.toggle("is-online", online && !count && !syncing);
    status.classList.toggle("is-offline", !online);
    status.classList.toggle("has-queue", count > 0);
    status.classList.toggle("is-syncing", syncing);

    if (!online) text.textContent = count > 0 ? `${count} مورد در صف` : "آفلاین";
    else if (syncing) text.textContent = "در حال همگام‌سازی";
    else if (count > 0) text.textContent = `${count} مورد در صف`;
    else text.textContent = "همگام";

    document.getElementById("connectionLabel").textContent = text.textContent;
    status.setAttribute("aria-label", `همگام‌سازی داده‌ها، ${text.textContent}`);
    const lastSync = Number(localStorage.getItem(LAST_DATA_SYNC_KEY) || localStorage.getItem(LAST_CACHE_WRITE_KEY) || 0);
    const lastSyncLabel = lastSync
      ? new Intl.DateTimeFormat("fa-IR", { hour: "2-digit", minute: "2-digit", month: "short", day: "numeric" }).format(new Date(lastSync))
      : "هنوز ثبت نشده";
    status.title = `${online ? "اتصال برقرار" : "حالت آفلاین"}؛ آخرین همگام‌سازی ${lastSyncLabel}`;
  }

  function postToServiceWorker(message) {
    if (navigator.serviceWorker?.controller) {
      navigator.serviceWorker.controller.postMessage(message);
    }
  }

  async function setupOfflineSupport() {
    updateSyncStatus();
    navigator.storage?.persist?.().catch(() => false);
    if (!("serviceWorker" in navigator)) return;

    try {
      await navigator.serviceWorker.register("/service-worker.js", { scope: "/", updateViaCache: "none" });
      await navigator.serviceWorker.ready;
      postToServiceWorker({ type: "GET_QUEUE_STATUS" });
      flushOfflineQueueDirectly();
    } catch (error) {
      console.warn("Service worker registration failed", error);
    }

    navigator.serviceWorker.addEventListener("message", async (event) => {
      const data = event.data || {};
      if (data.type === "QUEUE_STATUS") {
        const count = await getOfflineQueueCount();
        updateSyncStatus({ count });
        if (!count && mutationStatusKind === "pending") clearMutationStatus();
      } else if (data.owner !== offlineAccount(currentUser) && data.type?.startsWith("SYNC_")) {
        return;
      } else if (data.type === "SYNC_STARTED") {
        updateSyncStatus({ online: true, count: Number(data.count || pendingQueueCount), syncing: true });
      } else if (data.type === "SYNC_COMPLETE") {
        localStorage.setItem(LAST_DATA_SYNC_KEY, String(Date.now()));
        updateSyncStatus({ online: true, count: await getOfflineQueueCount() });
        if (pendingQueueCount === 0) recentLifeEntries.splice(0, recentLifeEntries.length, ...recentLifeEntries.filter((item) => !item.offline_pending));
        showToast(`${data.count} مورد آفلاین با موفقیت همگام شد`, "success");
        networkRefreshUntil = Date.now() + 15000;
        invalidateDataCache("lifeHistory", "lifeRadar", "habits", "spiritual", "spiritualReports", "quranHistory", "habitAnalytics", "reports", "notes", "noteDetails");
        if (document.getElementById("tab-notes")?.classList.contains("active")) loadNotes({ reset: true, force: true });
        initApp();
      } else if (data.type === "SYNC_FAILED") {
        updateSyncStatus({ online: true, count: pendingQueueCount });
        const detail = data.detail || `سرور درخواست را با HTTP ${data.status} رد کرد`;
        setMutationStatus("error", data.path || "", `همگام‌سازی انجام نشد: ${detail}`);
        showToast(`همگام‌سازی انجام نشد: ${detail}`, "error", 8000);
      } else if (data.type === "SYNC_AUTH_REQUIRED") {
        updateSyncStatus({ count: await getOfflineQueueCount() });
        showToast("برای ادامه همگام‌سازی دوباره وارد حساب وب شوید", "warning");
      } else if (data.type === "NETWORK_UNAVAILABLE") {
        updateSyncStatus({ online: false });
      } else if (data.type === "NETWORK_RESTORED") {
        const recovered = !originReachable;
        updateSyncStatus({ online: true });
        if (recovered && pendingQueueCount) flushOfflineQueueDirectly();
      }
    });
  }

  const CURRENT_APP_VERSION = document.querySelector('meta[name="app-version"]')?.content || "";
  const AUTO_APP_UPDATE_KEY = "notionyar_auto_app_updates";
  const appUpdateButton = document.getElementById("btnCheckAppUpdate");
  const startupUrl = new URL(window.location.href);
  const attemptedAppVersion = startupUrl.searchParams.get("app-update");
  if (attemptedAppVersion !== null) {
    startupUrl.searchParams.delete("app-update");
    window.history.replaceState(window.history.state, "", startupUrl);
  }
  let checkingAppVersion = false;

  function autoAppUpdatesEnabled() {
    return localStorage.getItem(AUTO_APP_UPDATE_KEY) !== "false";
  }

  function setAppUpdateStatus(message) {
    const status = document.getElementById("appUpdateStatus");
    if (status) status.textContent = message;
  }

  async function applyAppUpdate(version) {
    setAppUpdateStatus("در حال دریافت و اعمال نسخه جدید...");
    const updateUrl = new URL(window.location.href);
    updateUrl.searchParams.set("app-update", version);
    const probeUrl = new URL(updateUrl);
    probeUrl.searchParams.set("t", String(Date.now()));
    const response = await nativeFetch(probeUrl, { cache: "no-store", signal: AbortSignal.timeout?.(10000) });
    if (!response.ok) throw new Error("دریافت نسخه جدید ممکن نشد.");
    const page = new DOMParser().parseFromString(await response.text(), "text/html");
    if (page.querySelector('meta[name="app-version"]')?.content !== version) {
      throw new Error("نسخه جدید هنوز از سرور دریافت نشده است. دوباره تلاش کنید.");
    }
    window.location.replace(updateUrl);
  }

  async function checkForAppUpdate({ automatic = false, manual = false } = {}) {
    if (checkingAppVersion) return;
    checkingAppVersion = true;
    if (appUpdateButton) appUpdateButton.disabled = true;
    setAppUpdateStatus(`نسخه فعلی ${CURRENT_APP_VERSION || "نامشخص"}؛ در حال بررسی...`);
    try {
      const response = await nativeFetch(`/api/app-version?t=${Date.now()}`, {
        cache: "no-store", signal: AbortSignal.timeout?.(10000),
      });
      if (!response.ok || response.headers.get("X-Offline-Cache") === "1") throw new Error("اتصال به سرور برای بررسی نسخه برقرار نیست.");
      const { version } = await response.json();
      if (typeof version !== "string" || !version) throw new Error("نسخه سرور مشخص نیست.");
      if (version === CURRENT_APP_VERSION) {
        setAppUpdateStatus(`نسخه ${CURRENT_APP_VERSION} نصب است و به‌روز است.`);
      } else if (manual || (automatic && autoAppUpdatesEnabled() && attemptedAppVersion !== version)) {
        await applyAppUpdate(version);
      } else if (attemptedAppVersion === version && autoAppUpdatesEnabled()) {
        setAppUpdateStatus(`نسخه ${version} دریافت نشد. برای تلاش دوباره، دکمهٔ به‌روزرسانی را بزنید.`);
      } else {
        setAppUpdateStatus(`نسخه فعلی ${CURRENT_APP_VERSION || "نامشخص"}؛ نسخه جدید ${version} آماده است.`);
      }
    } catch (error) {
      const message = error.name === "TimeoutError" ? "پاسخ سرور برای به‌روزرسانی به‌موقع نرسید."
        : error instanceof TypeError ? "اتصال به سرور برای به‌روزرسانی برقرار نیست."
        : error.message || "به‌روزرسانی ممکن نشد.";
      setAppUpdateStatus(message);
      if (manual) showToast(message, "error");
    } finally {
      checkingAppVersion = false;
      if (appUpdateButton) appUpdateButton.disabled = false;
    }
  }

  const autoAppUpdatesInput = document.getElementById("autoAppUpdates");
  if (autoAppUpdatesInput) {
    autoAppUpdatesInput.checked = autoAppUpdatesEnabled();
    autoAppUpdatesInput.addEventListener("change", () => {
      localStorage.setItem(AUTO_APP_UPDATE_KEY, String(autoAppUpdatesInput.checked));
      if (autoAppUpdatesInput.checked) checkForAppUpdate({ manual: true });
    });
  }
  appUpdateButton?.addEventListener("click", () => checkForAppUpdate({ manual: true }));

  function offlinePrimeUrls() {
    const today = getDateFromOffset(0);
    const recentDayUrls = [`/api/habits/day?date_iso=${today}`, `/api/spiritual/day?date_iso=${today}`];
    const coreUrls = [
      "/api/life-tracker/options",
      "/api/life-tracker/history",
      "/api/life-tracker/insights",
      "/api/habits/analytics?period=30d",
      "/api/spiritual/quran/history",
      "/api/spiritual/report?period=7d",
      "/api/spiritual/report?period=month",
      "/api/spiritual/report?period=year",
      "/api/spiritual/report?period=30d",
      "/api/reports/dashboard?period=30d",
      "/api/reports/dashboard?period=90d",
      "/api/reports/dashboard?period=year",
      "/api/notes/schema",
      "/api/notes?page_size=100&archived=false&sort=edited_desc",
    ];
    const adaptiveLimit = navigator.connection?.saveData ? 5 : 14;
    return [...new Set([...recentDayUrls, ...coreUrls, ...frequentApiPrimeUrls(adaptiveLimit)])];
  }

  async function primeOfflineData({ onProgress = null } = {}) {
    if (!navigator.onLine) return { completed: 0, total: 0 };
    const urls = offlinePrimeUrls();
    const primeHeaders = { ...getHeaders(), "X-NotionYar-Prime": "1" };
    let cursor = 0;
    let completed = 0;
    const worker = async () => {
      while (cursor < urls.length && navigator.onLine) {
        const url = urls[cursor];
        cursor += 1;
        try {
          const response = await fetch(url, { headers: primeHeaders });
          if (response.ok) completed += 1;
        } catch (_) {
          originReachable = false;
          break;
        } finally {
          onProgress?.(completed, urls.length);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(2, urls.length) }, () => worker()));
    await pruneOfflineApiCache();
    return { completed, total: urls.length };
  }

  window.addEventListener("online", () => {
    originReachable = true;
    networkRefreshUntil = Date.now() + 10000;
    if (pendingQueueCount > 0) {
      updateSyncStatus({ online: true, count: pendingQueueCount, syncing: true });
      flushOfflineQueueDirectly();
    } else {
      updateSyncStatus({ online: true, count: 0 });
      if (document.body.classList.contains("authenticated")) syncPrayerTemplate();
    }
  });
  window.addEventListener("offline", () => updateSyncStatus({ online: false }));

  document.getElementById("syncStatus")?.addEventListener("click", () => {
    if (!navigator.onLine) {
      showToast("اتصال اینترنت هنوز برقرار نیست", "warning");
      return;
    }
    if (pendingQueueCount === 0) {
      updateSyncStatus({ online: true, count: 0 });
      showToast("همه اطلاعات همگام هستند", "success");
      return;
    }
    updateSyncStatus({ online: true, count: pendingQueueCount, syncing: true });
    flushOfflineQueueDirectly();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && navigator.onLine && pendingQueueCount > 0) {
      flushOfflineQueueDirectly();
    }
  });

  document.getElementById("webLoginForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = document.getElementById("btnWebLogin");
    const username = document.getElementById("webUsername")?.value.trim() || "";
    const password = document.getElementById("webPassword")?.value || "";
    const errorBox = document.getElementById("loginError");
    if (button) button.disabled = true;
    if (errorBox) errorBox.textContent = "";

    try {
      const response = await nativeFetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ username, password }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "ورود انجام نشد.");
      document.getElementById("webPassword").value = "";
      await initApp();
    } catch (error) {
      if (errorBox) errorBox.textContent = error.message;
    } finally {
      if (button) button.disabled = false;
    }
  });

  document.getElementById("btnWebLogout")?.addEventListener("click", async (event) => {
    if (logoutInProgress) return;
    const button = event.currentTarget;
    logoutInProgress = true;
    button.disabled = true;
    try {
      await mutationTurn;
      const response = await nativeFetch("/api/auth/logout", { method: "POST", credentials: "include" });
      if (!response.ok) throw new Error();
      localStorage.removeItem("notionyar_last_auth");
      currentUser = null;
      postToServiceWorker({ type: "CLEAR_API_CACHE" });
      await window.caches?.delete("notionyar-api-persistent-v1").catch(() => {});
      await clearOfflineApiCache();
      location.reload();
    } catch (_) {
      showToast("خروج از حساب انجام نشد. اتصال را بررسی و دوباره تلاش کنید.", "error");
    } finally {
      logoutInProgress = false;
      button.disabled = false;
    }
  });

  // ==========================================
  // 🌓 THEME AND PALETTE SETTINGS
  // ==========================================
  function initTheme() {
    const btnToggle = document.getElementById("btnToggleTheme");
    const iconSpan = document.getElementById("themeIcon");
    const themeKey = "notionyar_theme_v4";
    const paletteKey = "notionyar_theme_palette";
    const accentKey = "notionyar_custom_accent";
    const tabAccentKey = "notionyar_tab_accents";
    const scopeInput = document.getElementById("customAccentScope");
    const tabScopes = Array.from(scopeInput.options, (option) => option.value).filter(Boolean);
    let colorScope = "";
    const palettes = new Set(["midnight", "slate", "signal", "citrus", "editorial", "pulse"]);
    const legacyPalettes = { balanced: "signal", ocean: "signal", forest: "citrus", graphite: "editorial" };
    const colorInput = document.getElementById("customAccentColor");
    const hexInput = document.getElementById("customAccentHex");
    const colorError = document.getElementById("appearanceColorError");
    const saveButton = document.getElementById("btnSaveAppearance");
    const cancelButton = document.getElementById("btnCancelAppearance");
    const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
    const validAccent = (value) => /^#[0-9a-f]{6}$/i.test(value || "");
    const savedMode = localStorage.getItem(themeKey);
    const savedPalette = localStorage.getItem(paletteKey);
    const savedAccent = localStorage.getItem(accentKey);
    let storedTabAccents;
    try {
      storedTabAccents = JSON.parse(localStorage.getItem(tabAccentKey));
    } catch {
      storedTabAccents = null;
    }
    const migratedPalette = legacyPalettes[savedPalette] || savedPalette;
    let saved = {
      mode: ["light", "dark", "system"].includes(savedMode) ? savedMode : (savedPalette ? "light" : "dark"),
      palette: palettes.has(migratedPalette) ? migratedPalette : "midnight",
      accent: validAccent(savedAccent) ? savedAccent.toLowerCase() : "",
      tabAccents: Object.fromEntries(tabScopes.map((tab) => {
        const color = storedTabAccents?.[tab];
        return [tab, validAccent(color) ? color.toLowerCase() : ""];
      })),
    };
    let draft = { ...saved };

    function resolveMode(mode) {
      return mode === "system" ? (systemTheme.matches ? "dark" : "light") : mode;
    }

    function buttonTextColor(color) {
      const channels = [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16) / 255);
      const [red, green, blue] = channels.map((value) => value <= 0.04045
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4);
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.179 ? "#000000" : "#ffffff";
    }

    function applyPalette(palette) {
      document.documentElement.setAttribute("data-palette", palette);
      document.body.setAttribute("data-palette", palette);
      document.querySelectorAll("[data-theme-palette]").forEach((button) => {
        const active = button.dataset.themePalette === palette;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      });
    }

    function applyWorkspaceAccent() {
      const section = document.body.dataset.section;
      const previewTab = section === "appearance" ? colorScope : section;
      const tabColor = draft.tabAccents[previewTab];
      document.body.toggleAttribute("data-tab-accent", Boolean(tabColor));
      applyCustomAccent(document.documentElement, draft.accent);
      applyCustomAccent(document.body, tabColor || draft.accent);
    }

    function applyCustomAccent(element, color) {
      element.toggleAttribute("data-custom-accent", Boolean(color));
      const foreground = color && buttonTextColor(color);
      const tokens = {
        "--button-color": color,
        "--button-text-color": foreground,
        "--link-color": color && `color-mix(in srgb, var(--text-color) 78%, ${color})`,
        "--active-chip": color,
        "--section-soft": color && `color-mix(in srgb, var(--card-bg) 85%, ${color})`,
        "--section-accent": color,
        "--custom-button-text": foreground,
      };
      Object.entries(tokens).forEach(([name, value]) => {
        if (value) element.style.setProperty(name, value);
        else element.style.removeProperty(name);
      });
    }

    function applyTheme(mode) {
      const theme = resolveMode(mode);
      document.documentElement.setAttribute("data-theme", theme);
      document.body.setAttribute("data-theme", theme);
      document.querySelectorAll("[data-theme-mode]").forEach((button) => {
        const active = button.dataset.themeMode === mode;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      });
      if (iconSpan && iconSpan.dataset.theme !== theme) {
        iconSpan.dataset.theme = theme;
        iconSpan.innerHTML = `<i class="ui-icon" data-lucide="${theme === "dark" ? "sun" : "moon"}"></i>`;
        refreshIconography();
      }
      if (btnToggle) {
        const label = theme === "dark" ? "تغییر به تم روشن" : "تغییر به تم تاریک";
        document.getElementById("themeToggleLabel").textContent = label;
      }

      const chromeColor = getComputedStyle(document.body).getPropertyValue("--bg-color").trim();
      const themeColor = document.querySelector('meta[name="theme-color"]');
      if (themeColor && validAccent(chromeColor)) themeColor.content = chromeColor;
      if (tg && validAccent(chromeColor)) {
        try {
          if (typeof tg.setHeaderColor === "function") tg.setHeaderColor(chromeColor);
          if (typeof tg.setBackgroundColor === "function") tg.setBackgroundColor(chromeColor);
        } catch (e) {}
      }
    }

    function updateActions() {
      const invalid = hexInput.value.trim() !== "" && !validAccent(hexInput.value.trim());
      const changed = saved.mode !== draft.mode || saved.palette !== draft.palette || saved.accent !== draft.accent
        || tabScopes.some((tab) => saved.tabAccents[tab] !== draft.tabAccents[tab]);
      hexInput.setAttribute("aria-invalid", String(invalid));
      colorError.hidden = !invalid;
      colorError.textContent = invalid ? "کد رنگ را به شکل #087f8c وارد کنید." : "";
      saveButton.disabled = invalid || !changed;
      cancelButton.disabled = !invalid && !changed;
    }

    function renderAppearance({ keepHex = false } = {}) {
      applyPalette(draft.palette);
      applyTheme(draft.mode);
      applyWorkspaceAccent();
      const assignedColor = colorScope ? draft.tabAccents[colorScope] : draft.accent;
      colorInput.value = assignedColor || getComputedStyle(document.body).getPropertyValue("--button-color").trim() || "#295de2";
      hexInput.placeholder = colorInput.value;
      if (!keepHex) hexInput.value = assignedColor;
      document.getElementById("btnClearCustomAccent").textContent = colorScope ? "استفاده از رنگ کلی" : "رنگ پیش‌فرض";
      updateActions();
    }

    function discardPreview() {
      draft = { ...saved };
      renderAppearance();
    }

    function saveAppearance() {
      saved = { ...draft };
      localStorage.setItem(themeKey, saved.mode);
      localStorage.setItem(paletteKey, saved.palette);
      if (saved.accent) localStorage.setItem(accentKey, saved.accent);
      else localStorage.removeItem(accentKey);
      localStorage.setItem(tabAccentKey, JSON.stringify(saved.tabAccents));
      renderAppearance();
    }

    renderAppearance();
    systemTheme.addEventListener("change", () => {
      if (draft.mode === "system") applyTheme(draft.mode);
    });
    btnToggle?.addEventListener("click", () => {
      saved.mode = resolveMode(draft.mode) === "dark" ? "light" : "dark";
      localStorage.setItem(themeKey, saved.mode);
      draft.mode = saved.mode;
      renderAppearance({ keepHex: true });
      haptic("medium");
    });
    document.querySelectorAll("[data-theme-mode]").forEach((button) => {
      button.addEventListener("click", () => {
        draft.mode = button.dataset.themeMode;
        renderAppearance({ keepHex: true });
      });
    });
    document.querySelectorAll("[data-theme-palette]").forEach((button) => {
      button.addEventListener("click", () => {
        draft.palette = button.dataset.themePalette;
        renderAppearance({ keepHex: true });
      });
    });
    function setAccent(value) {
      if (colorScope) draft.tabAccents = { ...draft.tabAccents, [colorScope]: value };
      else draft.accent = value;
    }

    scopeInput.addEventListener("change", () => {
      colorScope = scopeInput.value;
      renderAppearance();
    });
    colorInput.addEventListener("input", () => {
      setAccent(colorInput.value);
      renderAppearance();
    });
    hexInput.addEventListener("input", () => {
      const value = hexInput.value.trim().toLowerCase();
      if (!value || validAccent(value)) {
        setAccent(value);
        renderAppearance({ keepHex: true });
      } else {
        updateActions();
      }
    });
    document.getElementById("btnClearCustomAccent").addEventListener("click", () => {
      setAccent("");
      renderAppearance();
    });
    saveButton.addEventListener("click", () => {
      saveAppearance();
      showToast("تم و رنگ ذخیره شدند", "success");
    });
    cancelButton.addEventListener("click", discardPreview);
    return { discardPreview, applyWorkspaceAccent };
  }

  setupIconography();
  const { discardPreview: discardAppearancePreview, applyWorkspaceAccent } = initTheme();

  // ==========================================
  // 👑 ROLES PERSIAN DICTIONARY & CUSTOM DROPDOWN
  // ==========================================
  const ROLE_PERSIAN_MAP = {
    admin: "👑 مدیر کل",
    manager: "💼 مدیر تیم",
    member: "👤 عضو تیم",
    guest: "🌿 مهمان",
  };

  const ROLE_OPTIONS_MAP = {
    member: { title: "👤 عضو تیم", desc: "مشاهده گزارش" },
    manager: { title: "💼 مدیر تیم", desc: "ویرایش و حذف" },
    admin: { title: "👑 مدیر کل", desc: "دسترسی کامل به سامانه" },
    guest: { title: "🌿 مهمان", desc: "دسترسی پایه به ربات" }
  };

  function setAdminRoleDropdown(roleValue) {
    const hiddenInput = document.getElementById("adminNewUserRole");
    const selectedSpan = document.getElementById("adminRoleSelected");
    const dropdown = document.getElementById("adminRoleDropdown");
    if (!hiddenInput || !selectedSpan) return;

    const role = (roleValue in ROLE_OPTIONS_MAP) ? roleValue : "member";
    const opt = ROLE_OPTIONS_MAP[role];
    hiddenInput.value = role;
    selectedSpan.textContent = `${opt.title} (${opt.desc})`;

    if (dropdown) {
      getDropdownMenu(dropdown)?.querySelectorAll(".custom-dropdown-item").forEach(item => {
        item.classList.toggle("active", item.getAttribute("data-value") === role);
      });
    }
  }

  function initAdminRoleDropdown() {
    const dropdown = document.getElementById("adminRoleDropdown");
    const trigger = document.getElementById("adminRoleDropdownTrigger");
    const menu = document.getElementById("adminRoleDropdownMenu");
    if (!dropdown || !trigger || !menu) return;

    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      if (dropdown.classList.contains("open")) closeDropdown(dropdown);
      else openDropdown(dropdown, trigger);
      haptic("light");
    });

    menu.querySelectorAll(".custom-dropdown-item").forEach(item => {
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        const val = item.getAttribute("data-value");
        setAdminRoleDropdown(val);
        closeDropdown(dropdown);
        trigger.setAttribute("aria-expanded", "false");
        haptic("selection");
      });
    });

    document.addEventListener("click", (e) => {
      if (!dropdown.contains(e.target)) {
        closeDropdown(dropdown);
      }
    });
  }

  // ==========================================
  // 📅 JALALI <-> GREGORIAN CONVERTER (PURE JS)
  // ==========================================
  function gregorianToJalali(gy, gm, gd) {
    const g_d_m = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
    const gy2 = (gm > 2) ? (gy + 1) : gy;
    let days = 355666 + (365 * gy) + Math.floor((gy2 + 3) / 4) - Math.floor((gy2 + 99) / 100) + Math.floor((gy2 + 399) / 400) + gd + g_d_m[gm - 1];
    let jy = -1595 + (33 * Math.floor(days / 12053));
    days %= 12053;
    jy += 4 * Math.floor(days / 1461);
    days %= 1461;
    if (days > 365) {
      jy += Math.floor((days - 1) / 365);
      days = (days - 1) % 365;
    }
    const jm = (days < 186) ? 1 + Math.floor(days / 31) : 7 + Math.floor((days - 186) / 30);
    const jd = 1 + ((days < 186) ? (days % 31) : ((days - 186) % 30));
    return [jy, jm, jd];
  }

  function jalaliToGregorian(jy, jm, jd) {
    jy -= 979;
    jm -= 1;
    jd -= 1;
    let j_day_no = 365 * jy + Math.floor(jy / 33) * 8 + Math.floor(((jy % 33) + 3) / 4);
    for (let i = 0; i < jm; ++i) j_day_no += (i < 6) ? 31 : 30;
    j_day_no += jd;
    let g_day_no = j_day_no + 79;
    let gy = 1600 + 400 * Math.floor(g_day_no / 146097);
    g_day_no = g_day_no % 146097;
    let leap = true;
    if (g_day_no >= 36525) {
      g_day_no--;
      gy += 100 * Math.floor(g_day_no / 36524);
      g_day_no = g_day_no % 36524;
      if (g_day_no >= 365) g_day_no++;
      else leap = false;
    }
    gy += 4 * Math.floor(g_day_no / 1461);
    g_day_no %= 1461;
    if (g_day_no >= 366) {
      leap = false;
      g_day_no--;
      gy += Math.floor(g_day_no / 365);
      g_day_no = g_day_no % 365;
    }
    const g_d_m = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let gm;
    for (gm = 1; gm <= 12; gm++) {
      const dim = g_d_m[gm];
      if (g_day_no < dim) break;
      g_day_no -= dim;
    }
    const gd = g_day_no + 1;
    return [gy, gm, gd];
  }

  const PERSIAN_MONTH_NAMES = [
    "فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور",
    "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"
  ];
  const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

  const EN_TO_FA_WEEKDAYS = {
    "Sat": "شنبه", "Sun": "یکشنبه", "Mon": "دوشنبه", "Tue": "سه‌شنبه",
    "Wed": "چهارشنبه", "Thu": "پنج‌شنبه", "Fri": "جمعه",
    "Saturday": "شنبه", "Sunday": "یکشنبه", "Monday": "دوشنبه",
    "Tuesday": "سه‌شنبه", "Wednesday": "چهارشنبه", "Thursday": "پنج‌شنبه", "Friday": "جمعه"
  };

  function toPersianDigits(n) {
    if (n === null || n === undefined) return "";
    return String(n).replace(/[0-9]/g, (d) => PERSIAN_DIGITS[d]);
  }

  function formatIsoToJalaliDisplay(isoStr) {
    if (!isoStr) return "";
    const clean = String(isoStr).split("T")[0].split(" ")[0].trim();
    const parts = clean.split("-").map(Number);
    if (parts.length !== 3 || isNaN(parts[0]) || isNaN(parts[1]) || isNaN(parts[2])) return isoStr;
    const [jy, jm, jd] = gregorianToJalali(parts[0], parts[1], parts[2]);
    return `${toPersianDigits(jd)} ${PERSIAN_MONTH_NAMES[jm - 1]} ${toPersianDigits(jy)}`;
  }

  function formatIsoToPersianWeekday(isoStr) {
    if (!isoStr) return "";
    const clean = String(isoStr).split("T")[0].split(" ")[0].trim();
    const date = new Date(`${clean}T12:00:00Z`);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat("fa-IR", { weekday: "long", timeZone: "UTC" }).format(date);
  }

  function formatIsoToJalaliWithWeekday(isoStr) {
    const weekday = formatIsoToPersianWeekday(isoStr);
    const date = formatIsoToJalaliDisplay(isoStr);
    return weekday ? `${weekday} ${date}` : date;
  }

  function updateAnalyticsCustomRangeLabels(kind) {
    const isHabit = kind === "habit";
    const start = isHabit ? customHabitAnalyticsStartDate : customSpiritualReportStartDate;
    const end = isHabit ? customHabitAnalyticsEndDate : customSpiritualReportEndDate;
    const from = document.getElementById(isHabit ? "btnHabitAnalyticsFrom" : "btnSpReportFrom");
    const to = document.getElementById(isHabit ? "btnHabitAnalyticsTo" : "btnSpReportTo");
    if (from) from.textContent = start ? `📅 از ${formatIsoToJalaliDisplay(start)}` : "📅 از تاریخ";
    if (to) to.textContent = end ? `📅 تا ${formatIsoToJalaliDisplay(end)}` : "📅 تا تاریخ";
  }

  function getDateFromOffset(offset) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(new Date());
    const value = (type) => parts.find((part) => part.type === type)?.value;
    const tehranToday = `${value("year")}-${value("month")}-${value("day")}`;
    const d = new Date(`${tehranToday}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - offset);
    return d.toISOString().slice(0, 10);
  }

  // Auto-expand Textareas (no ugly resize handle, matches content height)
  function fitJournalNote() {
    const field = document.getElementById("habitNotes");
    if (!field?.clientWidth) return;
    field.style.height = "auto";
    field.style.height = `${Math.max(44, field.scrollHeight + 2)}px`;
  }
  document.getElementById("habitNotes").addEventListener("input", fitJournalNote);
  window.addEventListener("resize", fitJournalNote);

  function autoExpandTextareas() {
    fitJournalNote();
    document.querySelectorAll("textarea:not(#habitNotes)").forEach((el) => {
      const resize = () => {
        el.style.height = "auto";
        el.style.height = Math.max(el.scrollHeight, 42) + "px";
      };
      el.removeEventListener("input", el._autoResizeHandler || (() => {}));
      el._autoResizeHandler = resize;
      el.addEventListener("input", resize);
      resize();
    });
  }

  // ==========================================
  // ⚡ APP STATE
  // ==========================================
  let currentUser = null;
  let currentDateIso = getDateFromOffset(0);
  let selectedLifeDate = getDateFromOffset(0);
  let selectedLifeType = null;
  let selectedLifeModes = []; // supports 0, 1, or multiple modes
  let lifeOptionsData = null;
  let allLifeEntriesCache = []; // for local fast date filtering
  let customLifeStartDate = null;
  let customLifeEndDate = null;
  let customHabitAnalyticsStartDate = null;
  let customHabitAnalyticsEndDate = null;
  let customSpiritualReportStartDate = null;
  let customSpiritualReportEndDate = null;
  let lifeHistoryView = "date";
  let lifeHistoryPage = 1;
  let lifeHistoryPageSize = Number(localStorage.getItem("notionyar_life_history_page_size")) || 20;
  let lifeHistoryLoadPromise = null;

  let currentHabitDateIso = getDateFromOffset(0);
  let habitDayData = null;
  let currentHabitAnalyticsPeriod = "7d";
  let isStealthMode = localStorage.getItem("notionyar_stealth") === "true";

  // Spiritual Tracker State
  let currentSpiritualDateIso = getDateFromOffset(0);
  let selectedQuranDateIso = getDateFromOffset(0);
  let spiritualDayData = null;
  let spBulkActivePreset = "last_7_days";
  let spBulkCustomFromIso = "";
  let spBulkCustomToIso = "";
  let spBulkTargetStatus = "ada";
  const spBulkPrayerKeys = new Set(["sobh", "zohr", "asr", "maghreb", "eshsa"]);

  // Gratitude Builder State
  let currentGratitudeTag = "سلامتی و جسم";
  let gratitudeItems = [];

  // Persian Date Picker Modal State


  // Header Helper
  function getHeaders() {
    const headers = { "Content-Type": "application/json" };
    if (tg?.initData) {
      headers["X-Telegram-Init-Data"] = tg.initData;
    }
    return headers;
  }
  window.notionYarAuthHeaders = getHeaders;

  // Haptic Helper
  function haptic(type = "light") {
    try {
      if (tg?.HapticFeedback && tg.isVersionAtLeast?.("6.1")) {
        if (type === "success" || type === "error" || type === "warning") {
          tg.HapticFeedback.notificationOccurred(type);
        } else {
          tg.HapticFeedback.impactOccurred(type);
        }
      } else if (type === "light" || type === "medium") {
        navigator.vibrate?.(type === "light" ? 9 : 16);
      }
    } catch (e) {}
  }

  // Toast Helper
  const topicNotice = document.createElement("div");
  topicNotice.className = "sheet-notice";
  topicNotice.setAttribute("role", "status");
  document.querySelector("#noteTopicDialog header").after(topicNotice);
  document.getElementById("noteTopicDialog").addEventListener("close", () => {
    clearTimeout(topicNotice.hideTimer);
    topicNotice.textContent = "";
  });

  // Native dialogs handle focus restoration, keyboard navigation and nested calendars.
  document.querySelectorAll("dialog.app-sheet").forEach((sheet) => {
    const notice = document.createElement("div");
    notice.className = "sheet-notice";
    notice.setAttribute("role", "status");
    sheet.querySelector(".modal-header").after(notice);
    sheet.querySelector(".btn-modal-close").addEventListener("click", () => sheet.close());
    sheet.addEventListener("click", (event) => {
      if (event.target === sheet) sheet.close();
    });
    sheet.addEventListener("close", () => {
      clearTimeout(notice.hideTimer);
      notice.textContent = "";
      sheet.querySelector(".modal-body").scrollTop = 0;
    });
  });

  function askAction(title, message, submitLabel, { initialValue, danger = false } = {}) {
    const dialog = document.getElementById("actionDialog");
    if (dialog.open) return Promise.resolve(null);
    const input = document.getElementById("actionValue");
    const confirmButton = document.getElementById("actionConfirm");
    const cancelButton = document.getElementById("actionCancel");
    document.getElementById("actionTitle").textContent = title;
    document.getElementById("actionMessage").textContent = message;
    confirmButton.textContent = submitLabel;
    confirmButton.classList.toggle("is-destructive", danger);
    input.hidden = initialValue === undefined;
    input.required = !input.hidden;
    input.value = initialValue ?? "";
    dialog.returnValue = "";
    cancelButton.onclick = () => dialog.close();
    return new Promise((resolve) => {
      dialog.addEventListener("close", () => {
        resolve(dialog.returnValue === "accept" ? (input.hidden ? true : input.value.trim()) : null);
      }, { once: true });
      dialog.showModal();
      if (input.hidden) cancelButton.focus();
      else { input.focus(); input.select(); }
    });
  }

  function showToast(message, type = "info", duration = 2800) {
    showToast.sequence = (showToast.sequence || 0) + 1;
    if (type === "success" && offlineMutationQueued) {
      message = "در صف همگام‌سازی است؛ هنوز در نوشن ثبت نشده";
      type = "warning";
      offlineMutationQueued = false;
    }
    const notice = document.querySelector("#actionDialog[open] .sheet-notice")
      || document.querySelector(".app-sheet[open] .sheet-notice, .note-topic-dialog[open] .sheet-notice");
    if (notice) {
      notice.textContent = toPersianDigits(message);
      notice.dataset.type = type;
      clearTimeout(notice.hideTimer);
      if (duration > 0) notice.hideTimer = setTimeout(() => { notice.textContent = ""; }, duration);
      return;
    }
    const noteDialog = document.getElementById("noteEditorDialog");
    const toast = document.getElementById(noteDialog?.open ? "noteToast" : "toast");
    if (!toast) return;
    document.getElementById(toast.id === "toast" ? "noteToast" : "toast")?.classList.remove("show");

    toast.className = `toast ${type} show${toast.id === "noteToast" ? " note-dialog-toast" : ""}`;
    toast.style.setProperty("--toast-duration", `${duration}ms`);
    const icon = type === "success" ? "✅ " : type === "error" ? "❌ " : type === "warning" ? "⚠️ " : type === "loading" ? "⏳ " : "ℹ️ ";
    toast.textContent = icon + toPersianDigits(message);
    toast.setAttribute("aria-label", toPersianDigits(message));

    if (type === "success") haptic("success");
    if (type === "error") haptic("error");

    clearTimeout(showToast.timer);
    if (duration > 0) {
      showToast.timer = setTimeout(() => {
        toast.classList.remove("show");
        toast.style.removeProperty("--toast-duration");
      }, duration);
    }
  }

  function renderRetryState(container, message, retry) {
    if (!container) return;
    container.innerHTML = '<div class="empty-state"><strong></strong><span>اطلاعات دریافت نشد.</span><button type="button" class="btn-step retry-action">🔄 تلاش دوباره</button></div>';
    container.querySelector("strong").textContent = `⚠️ ${message}`;
    container.querySelector(".retry-action")?.addEventListener("click", () => retry(), { once: true });
  }

  async function loadResponseError(response, fallback) {
    if (response.status === 401 || response.status === 403) return new Error("نشست ورود منقضی شده است؛ دوباره وارد شوید.");
    const body = await response.json().catch(() => ({}));
    return new Error(typeof body.detail === "string" ? body.detail : `${fallback} (HTTP ${response.status})`);
  }

  function loadRequestError(error, fallback) {
    if (error instanceof TypeError) return "اتصال به سرور برقرار نشد؛ اینترنت یا سرور را بررسی کنید.";
    return error?.message || fallback;
  }

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (document.getElementById("persianDateModal")?.open) return;
    const opened = document.querySelector(".custom-dropdown.open");
    if (opened) {
      closeFilterMenus();
      opened.querySelector(".custom-dropdown-trigger")?.focus({ preventScroll: true });
    }
  });

  // ==========================================
  // 1. INITIALIZATION & AUTH
  // ==========================================
  async function restoreOfflineSession(snapshot) {
    const data = snapshot || {};
    const todayIso = data.today_iso || getDateFromOffset(0);
    setAuthState("authenticated");
    currentUser = data.user || {};
    await claimLegacyQueue(offlineAccount(currentUser)).catch(console.error);
    updateSyncStatus({ count: await getOfflineQueueCount() });
    window.MarkdownEditor?.setAccount(currentUser.id || currentUser.user_id || currentUser.username || currentUser.first_name || "guest");
    currentDateIso = todayIso;
    selectedLifeDate = todayIso;
    currentHabitDateIso = todayIso;
    currentSpiritualDateIso = todayIso;
    selectedQuranDateIso = todayIso;

    document.getElementById("currentDate").textContent = toPersianDigits(formatIsoToJalaliDisplay(todayIso));
    const roleBadge = document.getElementById("userRole");
    if (roleBadge) roleBadge.textContent = ROLE_PERSIAN_MAP[currentUser.role] || "کاربر";
    const logoutButton = document.getElementById("btnWebLogout");
    if (logoutButton) logoutButton.style.display = currentUser.auth_source === "web" ? "inline-flex" : "none";
    const adminNavBtn = document.getElementById("navItemAdmin");
    if (adminNavBtn) adminNavBtn.style.display = currentUser.is_admin ? "flex" : "none";

    initAdminRoleDropdown();
    initLifeHistoryPeriodDropdown();
    initLifeHistoryFilterDropdown();
    initLifeHistoryControls();
    initLifeEditModal();
    setupStealthModeUI();
    renderDayPickers();
    updateQuranDateBadge(0);
    autoExpandTextareas();
    await Promise.all([
      loadLifeTrackerOptions(),
      loadHabitsForDate(currentHabitDateIso),
      loadSpiritualDay(currentSpiritualDateIso),
    ]);
    const activePanel = document.querySelector(".tab-panel.active");
    const activeSubtab = activePanel?.querySelector(".subtab-content.active")?.id;
    if (activeSubtab !== "spiritual-sub-salah") loadWorkspaceSubtab(activeSubtab);
    applyRequestedInitialTab();
  }

  async function initApp() {
    try {
      const res = await fetch("/api/me", { headers: getHeaders() });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if ((navigator.onLine === false || res.status >= 500) && localStorage.getItem("notionyar_last_auth")) {
          await restoreOfflineSession(JSON.parse(localStorage.getItem("notionyar_last_auth")));
          updateSyncStatus({ online: false });
          showToast("حالت آفلاین فعال شد؛ آخرین داده‌های ذخیره‌شده نمایش داده می‌شوند", "info");
          return;
        }
        if (!tg?.initData && [401, 403].includes(res.status)) {
          setAuthState("auth-required", data.detail || "برای ادامه وارد حساب وب شوید.");
        } else {
          setAuthState("auth-required", data.detail || "خطا در تایید هویت کاربر");
        }
        return;
      }
      const data = await res.json();
      const previousUser = JSON.parse(localStorage.getItem("notionyar_last_auth") || "null")?.user;
      await claimLegacyQueue(offlineAccount(previousUser || data.user)).catch(console.error);
      localStorage.setItem("notionyar_last_auth", JSON.stringify(data));
      setAuthState("authenticated");
      currentUser = data.user;
      syncPrayerTemplate();
      window.MarkdownEditor?.setAccount(currentUser.id || currentUser.user_id || currentUser.username || currentUser.first_name || "guest");
      currentDateIso = data.today_iso;
      selectedLifeDate = data.today_iso;
      currentHabitDateIso = data.today_iso;
      currentSpiritualDateIso = data.today_iso;
      selectedQuranDateIso = data.today_iso;

      document.getElementById("currentDate").textContent = toPersianDigits(data.today_jalali);

      const roleBadge = document.getElementById("userRole");
      roleBadge.textContent = ROLE_PERSIAN_MAP[currentUser.role] || "کاربر";

      const logoutButton = document.getElementById("btnWebLogout");
      if (logoutButton) {
        logoutButton.style.display = currentUser.auth_source === "web" ? "inline-flex" : "none";
      }

      // Show Admin Tab if user is admin
      const adminNavBtn = document.getElementById("navItemAdmin");
      if (adminNavBtn) {
        adminNavBtn.style.display = currentUser.is_admin ? "flex" : "none";
      }

      // Initialize Custom Admin Role Dropdown
      initAdminRoleDropdown();
      initLifeHistoryPeriodDropdown();
      initLifeHistoryFilterDropdown();
      initLifeHistoryControls();
      initLifeEditModal();

      // Setup stealth mode initial UI
      setupStealthModeUI();

      // Initialize the date controls after authentication.
      renderDayPickers();
      updateQuranDateBadge(0);

      autoExpandTextareas();

      await Promise.all([
        loadLifeTrackerOptions(),
        loadHabitsForDate(currentHabitDateIso),
        loadSpiritualDay(currentSpiritualDateIso),
      ]);

      const activePanel = document.querySelector(".tab-panel.active");
      const activeSubtab = activePanel?.querySelector(".subtab-content.active")?.id;
      if (activeSubtab !== "spiritual-sub-salah") loadWorkspaceSubtab(activeSubtab);
      applyRequestedInitialTab();
      if (await getOfflineQueueCount()) flushOfflineQueueDirectly();

    } catch (err) {
      console.error(err);
      try {
        const cachedAuth = localStorage.getItem("notionyar_last_auth");
        if (cachedAuth) {
          await restoreOfflineSession(JSON.parse(cachedAuth));
          updateSyncStatus({ online: false });
          showToast("اتصال برقرار نیست؛ آخرین داده‌های ذخیره‌شده فعال شدند", "info");
          return;
        }
      } catch (offlineError) {
        console.error("Offline session restore failed", offlineError);
      }
      showToast("خطا در ارتباط با سرور", "error");
    }
  }

  function renderUserIdentity() {
    const name = isStealthMode ? "نوشن‌یار" : currentUser.first_name?.trim() || "نوشن‌یار";
    document.getElementById("userName").textContent = name;
    document.getElementById("userAvatar").textContent = Array.from(name)[0].toUpperCase();
  }

  // ==========================================
  // 2. NAVIGATION & TABS
  // ==========================================
  const navItems = document.querySelectorAll(".bottom-nav [data-tab], .app-header [data-tab]");
  const tabPanels = document.querySelectorAll(".tab-panel");
  const WORKSPACE_TITLES = {
    "tab-habits": "عادت‌ها",
    "tab-life": "روزمرگی",
    "tab-spiritual": "مسیر معنوی",
    "tab-reports": "گزارش‌ها",
    "tab-notes": "یادداشت‌ها",
    "tab-admin": "مدیریت",
    "tab-appearance": "ظاهر و خوانایی",
  };

  function updateWorkspaceIntro(targetTabId) {
    document.getElementById("workspaceHeading").textContent = WORKSPACE_TITLES[targetTabId];
    document.body.classList.toggle("reports-view", targetTabId === "tab-reports");
    document.body.dataset.section = targetTabId.replace("tab-", "");
    applyWorkspaceAccent();
  }

  const headerTools = document.getElementById("headerTools");
  const headerToolsToggle = headerTools.querySelector("summary");
  headerTools.addEventListener("click", (event) => {
    if (!event.target.closest("button")) return;
    headerTools.open = false;
    headerToolsToggle.focus({ preventScroll: true });
  });
  headerTools.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !headerTools.open) return;
    event.preventDefault();
    headerTools.open = false;
    headerToolsToggle.focus({ preventScroll: true });
  });
  document.addEventListener("click", (event) => {
    if (headerTools.open && !headerTools.contains(event.target)) headerTools.open = false;
  });

  function setSegmentSelection(buttons, selected) {
    buttons.forEach((button) => {
      const active = button === selected;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  function loadWorkspaceSubtab(subtabId) {
    switch (subtabId) {
      case "life-sub-radar": return loadLifeRadar();
      case "life-sub-history": return loadLifeHistory().catch(() => {});
      case "habit-sub-analytics": return loadHabitsAnalytics();
      case "spiritual-sub-salah": return loadSpiritualDay(currentSpiritualDateIso);
      case "spiritual-sub-quran": return loadQuranHistory();
      case "spiritual-sub-report": return loadSpiritualReport(spiritualReportPeriod);
    }
  }

  const appearanceButton = document.getElementById("btnAppearance");
  const appearancePanel = document.getElementById("tab-appearance");
  let appearanceReturnTab = "tab-habits";

  function activateMainTab(targetTabId, requestedSubtab = null) {
      const btn = Array.from(navItems).find((item) => item.getAttribute("data-tab") === targetTabId);
      const openingAppearance = targetTabId === "tab-appearance";
      if ((!btn && !openingAppearance) || (targetTabId === "tab-admin" && !currentUser?.is_admin)) return;
      if (openingAppearance) {
        appearanceReturnTab = document.querySelector("[data-tab].active")?.dataset.tab || appearanceReturnTab;
      } else if (appearancePanel.classList.contains("active")) {
        discardAppearancePreview();
      }
      appearanceButton.setAttribute("aria-expanded", String(openingAppearance));
      navItems.forEach((item) => {
        item.classList.toggle("active", item === btn);
        if (item === btn) item.setAttribute("aria-current", "page");
        else item.removeAttribute("aria-current");
      });
      tabPanels.forEach((p) => p.classList.remove("active"));

      const targetPanel = document.getElementById(targetTabId);
      if (targetPanel) targetPanel.classList.add("active");
      updateWorkspaceIntro(targetTabId);
      if (!openingAppearance) localStorage.setItem(LAST_MAIN_TAB_KEY, targetTabId);

      haptic("light");
      if (openingAppearance) {
        window.scrollTo(0, 0);
        document.getElementById("appearanceTitle").focus({ preventScroll: true });
        return;
      }
      window.scrollTo({ top: 0, behavior: "smooth" });

      if (requestedSubtab) requestedSubtab.click();
      else loadWorkspaceSubtab(targetPanel?.querySelector(".subtab-content.active")?.id);

      if (targetTabId === "tab-admin") {
        loadAdminPanel();
      }
      if (targetTabId === "tab-reports") {
        loadReportsDashboard(currentReportPeriod);
      }
      if (targetTabId === "tab-notes") {
        initNotesLibrary();
      }
  }

  navItems.forEach((btn) => {
    if (btn.classList.contains("active")) btn.setAttribute("aria-current", "page");
    btn.addEventListener("click", () => activateMainTab(btn.getAttribute("data-tab")));
  });

  function closeAppearance() {
    activateMainTab(appearanceReturnTab);
    appearanceButton.focus({ preventScroll: true });
  }

  appearanceButton.addEventListener("click", () => {
    if (appearancePanel.classList.contains("active")) closeAppearance();
    else activateMainTab("tab-appearance");
  });
  document.getElementById("btnBackFromAppearance").addEventListener("click", closeAppearance);

  const quickActions = document.getElementById("quickActions");
  document.getElementById("quickLaunch").addEventListener("click", () => quickActions.showModal());
  quickActions.addEventListener("click", (event) => {
    if (event.target === quickActions) {
      const bounds = quickActions.getBoundingClientRect();
      if (event.clientY < bounds.top || event.clientY > bounds.bottom ||
          event.clientX < bounds.left || event.clientX > bounds.right) quickActions.close();
      return;
    }
    const action = event.target.closest("[data-quick-target]");
    if (!action) return;
    quickActions.close();
    const target = action.dataset.quickTarget;
    if (target === "new-note") {
      openNoteEditor();
      return;
    }
    const subtab = document.querySelector(`[data-subtab="${target}"]`);
    activateMainTab(subtab.closest(".tab-panel").id, subtab);
    subtab.focus({ preventScroll: true });
  });

  let swipeStartX = 0;
  let swipeStartY = 0;
  let swipeTracking = false;

  function shouldIgnoreMainTabSwipe(target) {
    if (!(target instanceof Element)) return false;
    if (target.closest(
      "button, a, input, select, textarea, [role='button'], [role='listbox'], "
      + ".day-picker, .custom-dropdown, .reports-section-nav, .report-period-selector, "
      + ".advanced-report-presets, .segmented-control, .bottom-nav, dialog, [role='dialog']"
    )) return true;

    let node = target;
    const app = document.getElementById("app");
    while (node && node !== app) {
      const style = getComputedStyle(node);
      const scrollsHorizontally = ["auto", "scroll"].includes(style.overflowX)
        && node.scrollWidth > node.clientWidth + 2;
      if (scrollsHorizontally) return true;
      node = node.parentElement;
    }
    return false;
  }

  document.getElementById("app")?.addEventListener("touchstart", (event) => {
    swipeTracking = false;
    if (event.touches.length !== 1 || shouldIgnoreMainTabSwipe(event.target)) return;
    swipeStartX = event.touches[0].clientX;
    swipeStartY = event.touches[0].clientY;
    swipeTracking = true;
  }, { passive: true });
  document.getElementById("app")?.addEventListener("touchcancel", () => {
    swipeTracking = false;
  }, { passive: true });
  document.getElementById("app")?.addEventListener("touchend", (event) => {
    if (!swipeTracking || !event.changedTouches.length) return;
    swipeTracking = false;
    const dx = event.changedTouches[0].clientX - swipeStartX;
    const dy = event.changedTouches[0].clientY - swipeStartY;
    if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.25) return;
    const visibleItems = [...document.querySelectorAll(".bottom-nav [data-tab]")];
    const current = visibleItems.findIndex((item) => item.classList.contains("active"));
    if (current < 0 || visibleItems.length < 2) return;
    // In RTL, a swipe toward the right advances through the visual tab order.
    const nextIndex = dx > 0
      ? (current + 1) % visibleItems.length
      : (current - 1 + visibleItems.length) % visibleItems.length;
    activateMainTab(visibleItems[nextIndex].getAttribute("data-tab"));
  }, { passive: true });
  updateWorkspaceIntro("tab-habits");

  const adminUsersTab = document.querySelector('[data-admin-section="admin-users"]');
  const adminUsersSection = document.getElementById("admin-users");
  if (adminUsersTab) adminUsersTab.hidden = !FEATURE_FLAGS.adminUsers;
  if (!FEATURE_FLAGS.adminUsers && adminUsersSection) adminUsersSection.hidden = true;

  // Reuse the same sections and permissions in the compact mobile picker.
  function sectionPicker(selector, attribute, label) {
    const nav = document.querySelector(selector);
    const select = document.createElement("select");
    select.className = "section-picker";
    select.setAttribute("aria-label", label);
    const buttons = Array.from(nav.querySelectorAll("button")).filter((button) => !button.hidden);
    buttons.forEach((button) => {
      select.add(new Option(button.textContent.trim(), button.dataset[attribute]));
      if (button.classList.contains("active")) select.value = button.dataset[attribute];
    });
    select.addEventListener("change", () => {
      buttons.find((button) => button.dataset[attribute] === select.value)?.click();
      if (select.getClientRects().length) select.scrollIntoView({ block: "nearest" });
    });
    nav.before(select);
    return select;
  }
  const periodPicker = sectionPicker(".reports-periods", "reportPeriod", "بازهٔ گزارش");
  document.getElementById("reportMobilePeriod").append(periodPicker);
  const presetFilter = sectionPicker(".advanced-report-presets", "advancedPreset", "فیلترهای آماده");
  const customFilter = new Option("فیلترهای آماده", "");
  customFilter.disabled = true;
  presetFilter.prepend(customFilter);
  presetFilter.value = "";
  const notesPicker = sectionPicker(".notes-view-nav", "notesView", "نمای یادداشت‌ها");
  document.getElementById("notesSearchRow").prepend(notesPicker);
  const appearancePicker = sectionPicker(".appearance-section-tabs", "appearanceSection", "بخش تنظیمات ظاهر");
  const adminSectionButtons = document.querySelectorAll("[data-admin-section]");
  adminSectionButtons.forEach((button) => {
    button.setAttribute("aria-pressed", String(button.classList.contains("active")));
    button.addEventListener("click", () => {
      if (button.hidden) return;
      const target = button.dataset.adminSection;
      setSegmentSelection(adminSectionButtons, button);
      document.querySelectorAll(".admin-section-card").forEach((section) => {
        section.hidden = section.id !== target;
      });
      localStorage.setItem("notionyar_admin_section", target);
      haptic("light");
    });
  });

  const savedAdminSection = localStorage.getItem("notionyar_admin_section");
  if (savedAdminSection) {
    const savedButton = document.querySelector(`[data-admin-section="${savedAdminSection}"]`);
    if (savedButton && !savedButton.hidden) savedButton.click();
    else localStorage.setItem("notionyar_admin_section", "admin-overview");
  }

  function activateAppearanceSection(target) {
    const panel = document.getElementById(target);
    if (!panel?.classList.contains("appearance-setting-panel")) return;
    appearancePicker.value = target;
    const buttons = [...document.querySelectorAll("[data-appearance-section]")];
    setSegmentSelection(buttons, buttons.find((button) => button.dataset.appearanceSection === target));
    document.querySelectorAll(".appearance-setting-panel").forEach((section) => {
      section.hidden = section !== panel;
    });
    localStorage.setItem("notionyar_appearance_section", target);
  }

  document.querySelectorAll("[data-appearance-section]").forEach((button) => {
    button.addEventListener("click", () => {
      activateAppearanceSection(button.dataset.appearanceSection);
      haptic("light");
    });
  });
  activateAppearanceSection(localStorage.getItem("notionyar_appearance_section") || "appearance-theme");

  [
    ["interfaceFontFamily", "notionyar_interface_font", "interfaceFont"],
    ["interfaceDensity", "notionyar_interface_density", "interfaceDensity"],
  ].forEach(([id, key, attribute]) => {
    const control = document.getElementById(id);
    const saved = localStorage.getItem(key);
    if (Array.from(control.options).some((option) => option.value === saved)) control.value = saved;
    document.body.dataset[attribute] = control.value;
    control.addEventListener("change", () => {
      document.body.dataset[attribute] = control.value;
      localStorage.setItem(key, control.value);
    });
  });

  const fontScaleInput = document.getElementById("uiFontScale");
  applyUIFontScale(localStorage.getItem(UI_FONT_SCALE_KEY) || DEFAULT_UI_FONT_SCALE);
  fontScaleInput?.addEventListener("input", () => applyUIFontScale(fontScaleInput.value));
  fontScaleInput?.addEventListener("change", () => {
    applyUIFontScale(fontScaleInput.value, true);
  });
  document.querySelectorAll("[data-ui-font-scale]").forEach((button) => {
    button.addEventListener("click", () => {
      applyUIFontScale(button.dataset.uiFontScale, true);
    });
  });
  const reportFontScaleInput = document.getElementById("reportFontScale");
  applyReportFontScale(localStorage.getItem(REPORT_FONT_SCALE_KEY) || localStorage.getItem(UI_FONT_SCALE_KEY) || DEFAULT_REPORT_FONT_SCALE);
  reportFontScaleInput?.addEventListener("input", () => applyReportFontScale(reportFontScaleInput.value));
  reportFontScaleInput?.addEventListener("change", () => {
    applyReportFontScale(reportFontScaleInput.value, true);
  });
  document.querySelectorAll("[data-report-font-scale]").forEach((button) => {
    button.addEventListener("click", () => {
      applyReportFontScale(button.dataset.reportFontScale, true);
    });
  });
  document.getElementById("btnResetFontScales")?.addEventListener("click", () => {
    applyUIFontScale(DEFAULT_UI_FONT_SCALE, true);
    applyReportFontScale(DEFAULT_REPORT_FONT_SCALE, true);
    showToast("اندازه‌های خوانای پیش‌فرض بازگردانده شدند", "success");
  });

  document.querySelectorAll(".workspace-subnav").forEach((control) => {
    const panel = control.closest(".tab-panel");
    const buttons = [...control.querySelectorAll("[data-subtab]")];
    const sections = panel.querySelectorAll(":scope > .subtab-content");
    const savedKey = `notionyar_subtab_${panel.id}`;

    function selectSubtab(button) {
      setSegmentSelection(buttons, button);
      sections.forEach((section) => section.classList.toggle("active", section.id === button.dataset.subtab));
      if (button.dataset.subtab === "habit-sub-journal") fitJournalNote();
    }

    const savedSubtab = sessionStorage.getItem(savedKey);
    const selected = buttons.find((button) => button.dataset.subtab === savedSubtab)
      || buttons.find((button) => button.classList.contains("active"));
    if (selected) selectSubtab(selected);

    buttons.forEach((button) => {
      button.setAttribute("aria-controls", button.dataset.subtab);
      button.addEventListener("click", () => {
        selectSubtab(button);
        sessionStorage.setItem(savedKey, button.dataset.subtab);
        haptic("light");
        window.scrollTo({ top: 0, behavior: "smooth" });
        loadWorkspaceSubtab(button.dataset.subtab);
      });
    });
  });

  const scrollTopButton = document.getElementById("btnScrollTop");
  const updateScrollTopButton = () => scrollTopButton?.classList.toggle("visible", window.scrollY > 360);
  window.addEventListener("scroll", updateScrollTopButton, { passive: true });
  scrollTopButton?.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
  updateScrollTopButton();


  document.getElementById("btnRefresh")?.addEventListener("click", async () => {
    haptic("medium");
    showToast("در حال بروزرسانی اطلاعات...", "info");
    networkRefreshUntil = Date.now() + 15000;
    invalidateDataCache("lifeHistory", "lifeRadar", "habits", "spiritual", "spiritualReports", "quranHistory", "habitAnalytics", "reports");
    await initApp();
    showToast("داده‌ها بروز شدند", "success");
  });

  // ==========================================
  // 3. PERSIAN DATE PICKER MODAL
  // ==========================================
  // Keep the select as the value, form control and accessible label. Use one
  // anchored list for static fields, dynamically rendered forms and calendars.
  const optionList = document.createElement("div");
  optionList.id = "appOptionList";
  optionList.className = "option-list";
  optionList.setAttribute("role", "listbox");
  optionList.tabIndex = -1;
  if (optionList.showPopover) optionList.popover = "manual";
  let optionField = null;
  let optionCursor = -1;
  let typed = "";
  let typedAt = 0;

  function closeOptions(restoreFocus = false) {
    if (!optionField) return;
    const field = optionField;
    optionField = null;
    field.setAttribute("aria-expanded", "false");
    field.removeAttribute("aria-controls");
    if (optionList.isConnected) optionList.hidePopover?.();
    optionList.remove();
    if (restoreFocus && field.isConnected) field.focus({ preventScroll: true });
  }

  function pointOption(index) {
    const item = optionList.children[index];
    if (!item) return;
    optionList.children[optionCursor]?.classList.remove("pointed");
    optionCursor = index;
    item.classList.add("pointed");
    optionList.setAttribute("aria-activedescendant", item.id);
    if (item.offsetTop < optionList.scrollTop) optionList.scrollTop = item.offsetTop;
    if (item.offsetTop + item.offsetHeight > optionList.scrollTop + optionList.clientHeight) {
      optionList.scrollTop = item.offsetTop + item.offsetHeight - optionList.clientHeight;
    }
  }

  function chooseOption(index) {
    const field = optionField;
    const item = optionList.children[index];
    if (!field || !item || item.getAttribute("aria-disabled") === "true") return;
    const changed = field.selectedIndex !== index;
    closeOptions(true);
    if (!changed) return;
    field.selectedIndex = index;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function toggleOptions(field) {
    if (field === optionField) return closeOptions(true);
    closeOptions();
    closeFilterMenus();
    headerTools.open = false;
    if (!field.options.length) return;
    const dialog = field.closest("dialog[open], :fullscreen, .spiritual-report-fullscreen");
    const current = field.selectedIndex;
    optionField = field;
    optionCursor = -1;
    typed = "";
    optionList.replaceChildren(...Array.from(field.options, (option, index) => {
      const item = document.createElement("div");
      item.id = `appChoice-${index}`;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(index === current));
      item.setAttribute("aria-disabled", String(option.matches(":disabled")));
      item.hidden = option.hidden;
      item.textContent = option.label;
      return item;
    }));
    optionList.setAttribute("aria-label", field.getAttribute("aria-label") || field.labels?.[0]?.firstChild?.textContent?.trim() || "انتخاب گزینه");
    field.setAttribute("aria-controls", optionList.id);
    field.setAttribute("aria-expanded", "true");
    (dialog || document.body).append(optionList);
    optionList.showPopover?.();
    placePortalMenu(optionList, field, { minWidth: 148, avoidBottomNav: !dialog });
    optionList.focus({ preventScroll: true });
    optionList.scrollTop = 0;
    const selected = optionList.children[current];
    if (selected) optionList.scrollTop = selected.offsetTop - (optionList.clientHeight - selected.offsetHeight) / 2;
    pointOption(current);
  }

  function singleSelect(target) {
    return target instanceof HTMLSelectElement && !target.matches(":disabled") && !target.multiple && target.size <= 1;
  }
  // Stop the platform picker before its default mouse/touch action. A drag
  // over a field should still scroll the page without opening a list.
  let fieldTouch;
  document.addEventListener("touchstart", (event) => {
    const touch = event.touches[0];
    fieldTouch = event.touches.length === 1 && singleSelect(event.target)
      ? { clientX: touch.clientX, clientY: touch.clientY, field: event.target } : null;
  }, { capture: true, passive: true });
  document.addEventListener("touchcancel", () => { fieldTouch = null; }, { capture: true, passive: true });
  document.addEventListener("touchend", (event) => {
    if (fieldTouch?.field !== event.target || !singleSelect(event.target)) return;
    const end = event.changedTouches[0];
    const start = fieldTouch;
    fieldTouch = null;
    if (!end || Math.hypot(end.clientX - start.clientX, end.clientY - start.clientY) > 9) return;
    event.preventDefault();
    toggleOptions(event.target);
  }, { capture: true, passive: false });
  document.addEventListener("mousedown", (event) => {
    if (event.button === 0 && singleSelect(event.target)) event.preventDefault();
  }, true);
  document.addEventListener("click", (event) => {
    if (!singleSelect(event.target)) return;
    event.preventDefault();
    toggleOptions(event.target);
  }, true);
  optionList.addEventListener("click", (event) => {
    const item = event.target.closest('[role="option"]');
    if (item) chooseOption(Array.prototype.indexOf.call(optionList.children, item));
  });
  document.addEventListener("pointerdown", (event) => {
    if (optionField && event.target !== optionField && !optionList.contains(event.target)) closeOptions();
  }, true);
  document.addEventListener("keydown", (event) => {
    if (!optionField) {
      if (singleSelect(event.target) && ["Enter", " ", "ArrowUp", "ArrowDown", "F4"].includes(event.key)) {
        event.preventDefault();
        event.stopPropagation();
        toggleOptions(event.target);
      }
      return;
    }
    if (event.key === "Tab") return closeOptions(true);
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") return closeOptions(true);
    if (event.key === "Enter" || event.key === " ") return chooseOption(optionCursor);
    const items = Array.from(optionList.children);
    const valid = (item) => !item.hidden && item.getAttribute("aria-disabled") !== "true";
    const step = ["ArrowUp", "End"].includes(event.key) ? -1 : 1;
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      let index = event.key === "Home" ? -1 : event.key === "End" ? items.length : optionCursor;
      while (items[index += step]) if (valid(items[index])) return pointOption(index);
    } else if (event.key.length === 1) {
      const now = performance.now();
      typed = (now - typedAt < 650 ? typed : "") + event.key.toLowerCase();
      typedAt = now;
      const index = items.findIndex(item => valid(item) && item.textContent.toLowerCase().startsWith(typed));
      if (index >= 0) pointOption(index);
    }
  }, true);
  document.addEventListener("close", (event) => {
    if (optionField && event.target.contains(optionField)) closeOptions();
  }, true);
  document.addEventListener("scroll", (event) => {
    if (optionField && !optionList.contains(event.target)) closeOptions();
  }, { capture: true, passive: true });
  window.addEventListener("resize", () => {
    closeOptions();
    closeFilterMenus();
  });
  window.visualViewport?.addEventListener("resize", () => closeOptions(), { passive: true });

  function placePortalMenu(menu, trigger, options = {}) {
    if (!menu || !trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewport = window.visualViewport;
    const viewportLeft = viewport?.offsetLeft || 0;
    const viewportTop = viewport?.offsetTop || 0;
    const viewportWidth = viewport?.width || document.documentElement.clientWidth || window.innerWidth;
    const viewportHeight = viewport?.height || document.documentElement.clientHeight || window.innerHeight;
    const viewportRight = viewportLeft + viewportWidth;
    let viewportBottom = viewportTop + viewportHeight;
    if (options.avoidBottomNav) {
      const bottomNav = document.querySelector(".bottom-nav");
      const navRect = bottomNav?.getBoundingClientRect();
      const navVisible = bottomNav && getComputedStyle(bottomNav).display !== "none" && navRect?.height > 0;
      const isBottomBar = navVisible
        && navRect.width >= viewportWidth * 0.5
        && navRect.bottom >= viewportBottom - 24;
      if (isBottomBar && navRect.top > viewportTop && navRect.top < viewportBottom) {
        viewportBottom = navRect.top;
      }
    }
    const gap = options.gap ?? 6;
    const edge = options.edge ?? 8;
    const width = Math.min(Math.max(rect.width, options.minWidth || 0), viewportWidth - edge * 2);
    const left = Math.max(viewportLeft + edge, Math.min(rect.right - width, viewportRight - width - edge));
    const maxHeight = Math.min(options.maxHeight || 280, viewportBottom - viewportTop - edge * 2);

    ["inset", "inset-inline", "inset-block", "right", "bottom", "margin", "transform"].forEach((property) => {
      menu.style.setProperty(property, property === "transform" ? "none" : "auto", "important");
    });
    menu.style.setProperty("position", "fixed", "important");
    menu.style.setProperty("left", `${left}px`, "important");
    menu.style.setProperty("top", `${viewportTop + edge}px`, "important");
    menu.style.setProperty("width", `${width}px`, "important");
    menu.style.setProperty("max-width", `${width}px`, "important");
    menu.style.setProperty("max-height", `${maxHeight}px`, "important");
    menu.style.setProperty("z-index", String(options.zIndex || 1000), "important");
    menu.style.setProperty("visibility", "hidden", "important");

    const actualHeight = Math.min(Math.max(menu.scrollHeight, menu.offsetHeight), maxHeight);
    const spaceAbove = rect.top - viewportTop - gap - edge;
    const spaceBelow = viewportBottom - rect.bottom - gap - edge;
    let placement = options.placement || "auto";
    if (placement === "auto") placement = spaceBelow >= Math.min(actualHeight, 150) || spaceBelow >= spaceAbove ? "below" : "above";
    if (placement === "above" && spaceAbove < Math.min(actualHeight, 80) && spaceBelow > spaceAbove) placement = "below";
    if (placement === "below" && spaceBelow < Math.min(actualHeight, 80) && spaceAbove > spaceBelow) placement = "above";
    const available = Math.max(44, placement === "above" ? spaceAbove : spaceBelow);
    const height = Math.min(actualHeight, available);
    const top = placement === "above" ? rect.top - height - gap : rect.bottom + gap;
    menu.dataset.placement = placement;
    menu.style.setProperty("margin", "0", "important");
    menu.style.setProperty("max-height", `${height}px`, "important");
    menu.style.setProperty("top", `${top}px`, "important");
    menu.style.removeProperty("visibility");
  }

  function getDatePickerValue(target) {
    const values = {
      life: selectedLifeDate,
      habits: currentHabitDateIso,
      spiritual: currentSpiritualDateIso,
      quran: selectedQuranDateIso,
      life_from: customLifeStartDate,
      life_to: customLifeEndDate,
      spiritual_bulk_from: spBulkCustomFromIso,
      spiritual_bulk_to: spBulkCustomToIso,
      habit_analytics_from: customHabitAnalyticsStartDate,
      habit_analytics_to: customHabitAnalyticsEndDate,
      spiritual_report_from: customSpiritualReportStartDate,
      spiritual_report_to: customSpiritualReportEndDate,
      edit_life: document.getElementById("editLifeDateIso")?.value,
      note: document.getElementById("noteDate")?.value,
    };
    return String(values[target] || currentDateIso).split(/[T ]/)[0];
  }

  function renderDayPickers() {
    document.querySelectorAll("[data-day-picker]").forEach((picker) => {
      renderDayPicker(picker.dataset.dayPicker);
    });
  }

  function renderDayPicker(target) {
    const picker = document.querySelector(`[data-day-picker="${target}"]`);
    const selected = getDatePickerValue(target);
    const today = getDateFromOffset(0);
    const fullDate = formatIsoToJalaliWithWeekday(selected);
    const weekdays = ["یک", "دو", "سه", "چهار", "پنج", "جمعه", "شنبه"];
    // Three extra days at each end keep the strip filled while dragging.
    const days = Array.from({ length: 11 }, (_, i) => i - 5).map((offset) => {
      const iso = shiftIsoDate(selected, offset);
      const weekday = weekdays[new Date(iso + "T12:00:00Z").getUTCDay()];
      const [, , day] = gregorianToJalali(...iso.split("-").map(Number));
      const label = formatIsoToJalaliWithWeekday(iso);
      return `<button type="button" data-iso="${iso}" data-offset="${offset}" ${Math.abs(offset) > 2 ? "inert" : ""} aria-label="${label}" aria-pressed="${iso === selected}"
        ${iso === today ? 'aria-current="date"' : ""}>
        <span class="day-short">${iso === today ? "امروز" : weekday}</span>
        <span class="day-long">${iso === today ? "امروز" : label.split(" ")[0]}</span>
        <strong>${toPersianDigits(day)}</strong>
      </button>`;
    });
    picker.innerHTML = `
      <div class="day-heading" aria-live="polite">
        <button type="button" data-calendar aria-label="تقویم شمسی، ${fullDate}">
          <i data-lucide="calendar-days" aria-hidden="true"></i><span>${fullDate}</span>
        </button>
        <button type="button" data-iso="${today}" class="day-return" ${today === selected ? "hidden" : ""}>امروز</button>
      </div>
      <div class="day-viewport"><div class="day-strip">${days.join("")}</div></div>`;
  }

  document.querySelectorAll("[data-day-picker]").forEach((picker) => {
    const target = picker.dataset.dayPicker;
    let drag = null;
    let moved = false;
    const strip = () => picker.querySelector(".day-strip");
    const stride = () => {
      const [first, second] = strip().children;
      return Math.abs(first.getBoundingClientRect().left - second.getBoundingClientRect().left);
    };

    function changeDay(delta, offset = 0, focus = false) {
      if (delta) {
        applyPersianDate(target, shiftIsoDate(getDatePickerValue(target), delta));
        if (focus) picker.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
        haptic("light");
      }
      const row = strip();
      row.style.removeProperty("--day-drag");
      if (offset && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        row.animate?.([{ translate: `${offset}px` }, { translate: "0px" }],
          { duration: 170, easing: "cubic-bezier(.22, 1, .36, 1)" });
      }
    }

    picker.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !event.isPrimary || !strip()) return;
      moved = false;
      strip().getAnimations?.().forEach((animation) => animation.cancel());
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, step: stride(), dx: 0 };
    });
    picker.addEventListener("pointermove", (event) => {
      if (drag?.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!moved) {
        if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) { drag = null; return; }
        if (Math.abs(dx) < 7 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
        moved = true;
        picker.setPointerCapture(event.pointerId);
      }
      drag.dx = Math.sign(dx) * Math.min(Math.abs(dx), drag.step * 3);
      strip().style.setProperty("--day-drag", `${drag.dx}px`);
      const day = dragDelta(drag.dx, drag.step);
      for (const button of strip().children) {
        button.classList.toggle("drag-current", Number(button.dataset.offset) === day);
      }
      strip().classList.add("dragging");
    });
    function dragDelta(dx, step) {
      if (!step || Math.abs(dx) < Math.min(step * .42, 36)) return 0;
      return Math.sign(dx) * Math.max(1, Math.round(Math.abs(dx) / step));
    }
    function settle(event) {
      if (drag?.id !== event.pointerId) return;
      const { dx, step } = drag;
      drag = null;
      if (!moved) return;
      strip().classList.remove("dragging");
      const delta = event.type === "pointerup" ? dragDelta(dx, step) : 0;
      changeDay(delta, dx - delta * step);
    }
    picker.addEventListener("pointerup", settle);
    picker.addEventListener("pointercancel", settle);
    // Touch starts with implicit capture on the tapped day. Transferring
    // capture to the picker also emits a bubbling loss from that child.
    picker.addEventListener("lostpointercapture", (event) => {
      if (event.target === picker) settle(event);
    });
    picker.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      changeDay(event.key === "ArrowLeft" ? 1 : -1, 0, true);
    });
    picker.addEventListener("click", (event) => {
      if (moved && event.detail) { event.preventDefault(); return; }
      const button = event.target.closest("button");
      if (!button) return;
      if (button.hasAttribute("data-calendar")) {
        openPersianDatePicker(target);
      } else if (button.dataset.iso !== getDatePickerValue(target)) {
        applyPersianDate(target, button.dataset.iso);
        picker.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
        haptic("light");
      }
    });
  });

  function applyPersianDate(target, isoDate) {
    if (target === "life") {
      selectedLifeDate = isoDate;
      renderDayPicker(target);
    } else if (target === "habits") {
      currentHabitDateIso = isoDate;
      renderDayPicker(target);
      loadHabitsForDate(isoDate);
    } else if (target === "spiritual") {
      currentSpiritualDateIso = isoDate;
      renderDayPicker(target);
      loadSpiritualDay(isoDate);
    } else if (target === "quran") {
      selectedQuranDateIso = isoDate;
      document.querySelectorAll("[data-quran-offset]").forEach((b) => b.classList.remove("active"));
      updateQuranDateBadge(null, isoDate);
    } else if (target === "life_from") {
      customLifeStartDate = isoDate;
      lifeHistoryPage = 1;
      const btn = document.getElementById("btnLifeRangeFrom");
      if (btn) btn.textContent = `📅 از ${formatIsoToJalaliDisplay(isoDate)}`;
      renderFilteredLifeHistory();
    } else if (target === "life_to") {
      customLifeEndDate = isoDate;
      lifeHistoryPage = 1;
      const btn = document.getElementById("btnLifeRangeTo");
      if (btn) btn.textContent = `📅 تا ${formatIsoToJalaliDisplay(isoDate)}`;
      renderFilteredLifeHistory();
    } else if (target === "spiritual_bulk_from") {
      spBulkCustomFromIso = isoDate;
      spBulkActivePreset = null;
      setSegmentSelection(document.querySelectorAll("[data-sp-bulk-preset]"), null);
      const btn = document.getElementById("btnSpBulkFrom");
      if (btn) btn.textContent = `📅 از: ${formatIsoToJalaliDisplay(isoDate)}`;
      updateSpBulkRangeBadge();
    } else if (target === "spiritual_bulk_to") {
      spBulkCustomToIso = isoDate;
      spBulkActivePreset = null;
      setSegmentSelection(document.querySelectorAll("[data-sp-bulk-preset]"), null);
      const btn = document.getElementById("btnSpBulkTo");
      if (btn) btn.textContent = `📅 تا: ${formatIsoToJalaliDisplay(isoDate)}`;
      updateSpBulkRangeBadge();
    } else if (target === "habit_analytics_from") {
      customHabitAnalyticsStartDate = isoDate;
      updateAnalyticsCustomRangeLabels("habit");
      if (customHabitAnalyticsEndDate) loadHabitsAnalytics("custom");
    } else if (target === "habit_analytics_to") {
      customHabitAnalyticsEndDate = isoDate;
      updateAnalyticsCustomRangeLabels("habit");
      if (customHabitAnalyticsStartDate) loadHabitsAnalytics("custom");
    } else if (target === "spiritual_report_from") {
      customSpiritualReportStartDate = isoDate;
      spiritualReportPage = 1;
      updateAnalyticsCustomRangeLabels("spiritual");
      if (customSpiritualReportEndDate) loadSpiritualReport("custom");
    } else if (target === "spiritual_report_to") {
      customSpiritualReportEndDate = isoDate;
      spiritualReportPage = 1;
      updateAnalyticsCustomRangeLabels("spiritual");
      if (customSpiritualReportStartDate) loadSpiritualReport("custom");
    } else if (target === "edit_life") {
      const isoInput = document.getElementById("editLifeDateIso");
      const display = document.getElementById("editLifeDateDisplay");
      if (isoInput) isoInput.value = isoDate;
      if (display) display.textContent = `📅 ${formatIsoToJalaliDisplay(isoDate)}`;
    } else if (target === "note") {
      updateNoteDateControl(isoDate);
    }

  }

  function initPersianDatePickerModal() {
    const modal = document.getElementById("persianDateModal");
    const days = document.getElementById("shamsiCalendarDays");
    const preview = document.getElementById("shamsiDatePreview");
    const monthControls = document.getElementById("shamsiMonthControls");
    const monthSelect = document.getElementById("shamsiMonthSelect");
    const yearSelect = document.getElementById("shamsiYearSelect");
    const weekdays = Array.from(days.parentElement.tHead.rows[0].cells, (cell) => cell.textContent);
    const arrowOffsets = new Map([["ArrowRight", -1], ["ArrowLeft", 1], ["ArrowUp", -7], ["ArrowDown", 7]]);
    let target;
    let selectedIso;
    let todayIso;
    let year;
    let month;
    let preferredDay;

    PERSIAN_MONTH_NAMES.forEach((name, index) => monthSelect.add(new Option(name, index + 1)));

    const choices = [...monthControls.querySelectorAll(".calendar-choice")];
    function closeChoices() {
      choices.forEach(choice => { choice.open = false; });
    }
    modal.addEventListener("close", closeChoices);
    modal.addEventListener("click", event => {
      if (!monthControls.contains(event.target)) closeChoices();
    });
    modal.addEventListener("keydown", event => {
      const current = choices.find(choice => choice.open);
      if (event.key === "Escape" && current) {
        event.preventDefault();
        closeChoices();
        current.querySelector("summary").focus();
      }
    });
    choices.forEach(choice => {
      const select = choice.querySelector("select");
      const list = choice.querySelector(".calendar-options");
      choice.addEventListener("toggle", () => {
        if (!choice.open) return;
        choices.filter(other => other !== choice).forEach(other => { other.open = false; });
        list.replaceChildren(...Array.from(select.options, option => {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = option.text;
          button.setAttribute("aria-pressed", String(option.selected));
          button.onclick = () => {
            choice.open = false;
            select.value = option.value;
            select.dispatchEvent(new Event("change", { bubbles: true }));
            choice.querySelector("summary").focus();
          };
          return button;
        }));
        const active = list.querySelector('[aria-pressed="true"]');
        list.scrollTop = active.offsetTop - (list.clientHeight - active.offsetHeight) / 2;
        active.focus({ preventScroll: true });
      });
    });

    function renderMonth() {
      const [firstYear, firstMonth, firstDate] = jalaliToGregorian(year, month, 1);
      const firstDay = new Date(Date.UTC(firstYear, firstMonth - 1, firstDate));
      const nextMonth = month === 12 ? [year + 1, 1] : [year, month + 1];
      const [nextYear, nextGregorianMonth, nextDay] = jalaliToGregorian(...nextMonth, 1);
      const nextFirstDay = new Date(Date.UTC(nextYear, nextGregorianMonth - 1, nextDay));
      const monthLength = (nextFirstDay - firstDay) / 86_400_000;
      const selectedDay = new Date(firstDay);
      selectedDay.setUTCDate(selectedDay.getUTCDate() + Math.min(preferredDay, monthLength) - 1);
      selectedIso = selectedDay.toISOString().slice(0, 10);
      preview.textContent = (selectedIso === todayIso ? "امروز، " : "") + formatIsoToJalaliWithWeekday(selectedIso);

      const leadingDays = (firstDay.getUTCDay() + 1) % 7;
      const cursor = new Date(firstDay);
      cursor.setUTCDate(cursor.getUTCDate() - leadingDays);

      monthSelect.value = month;
      if (!Array.from(yearSelect.options).some((option) => Number(option.value) === year)) {
        yearSelect.replaceChildren();
        for (let optionYear = Math.min(1300, year); optionYear <= Math.max(1500, year); optionYear++) {
          yearSelect.add(new Option(toPersianDigits(optionYear), optionYear));
        }
      }
      yearSelect.value = year;
      choices.forEach(choice => {
        const select = choice.querySelector("select");
        choice.querySelector("summary span").textContent = select.selectedOptions[0].text;
      });
      days.replaceChildren();

      let selectedButton;
      for (let week = 0; week < Math.ceil((monthLength + leadingDays) / 7); week++) {
        const row = days.insertRow();
        for (let column = 0; column < 7; column++) {
          const iso = cursor.toISOString().slice(0, 10);
          const [jy, jm, jd] = gregorianToJalali(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, cursor.getUTCDate());
          const inMonth = cursor >= firstDay && cursor < nextFirstDay;
          const button = document.createElement("button");
          button.type = "button";
          button.className = "persian-calendar-day";
          button.dataset.date = iso;
          button.classList.toggle("is-adjacent", !inMonth);
          const selected = iso === selectedIso;
          button.tabIndex = selected ? 0 : -1;
          button.setAttribute("aria-pressed", String(selected));
          if (selected) selectedButton = button;
          if (iso === todayIso) button.setAttribute("aria-current", "date");
          button.setAttribute("aria-label", `${weekdays[column]} ${toPersianDigits(jd)} ${PERSIAN_MONTH_NAMES[jm - 1]} ${toPersianDigits(jy)}`);
          button.appendChild(document.createElement("span")).textContent = toPersianDigits(jd);
          row.insertCell().appendChild(button);
          cursor.setUTCDate(cursor.getUTCDate() + 1);
        }
      }
      if (modal.open) revealWeek(selectedButton);
      return selectedButton;
    }

    function revealWeek(button) {
      const viewport = days.closest(".calendar-weeks");
      const row = button.closest("tr").sectionRowIndex;
      const height = button.offsetHeight;
      const first = Math.round(viewport.scrollTop / height);
      viewport.scrollTop = Math.max(row - 3, Math.min(row, first)) * height;
    }

    function selectDate(isoDate) {
      if (modal.open && isoDate !== selectedIso) haptic("light");
      [year, month, preferredDay] = gregorianToJalali(...isoDate.split("-").map(Number));
      return renderMonth();
    }

    function moveMonth(offset) {
      month += offset;
      if (month === 0 || month === 13) {
        year += offset;
        month = offset < 0 ? 12 : 1;
      }
      renderMonth();
    }

    function closeDateModal() {
      if (modal.open) modal.close();
    }

    document.getElementById("shamsiPreviousMonth").addEventListener("click", () => moveMonth(-1));
    document.getElementById("shamsiNextMonth").addEventListener("click", () => moveMonth(1));
    monthControls.addEventListener("change", () => {
      month = Number(monthSelect.value);
      year = Number(yearSelect.value);
      renderMonth();
    });
    days.addEventListener("click", (event) => {
      const button = event.target.closest("[data-date]");
      if (button) selectDate(button.dataset.date).focus();
    });
    days.addEventListener("keydown", (event) => {
      const offset = arrowOffsets.get(event.key);
      const date = event.target.dataset.date;
      if (!offset || !date) return;
      event.preventDefault();
      selectDate(isoDatePlusDays(date, offset)).focus();
    });
    document.getElementById("shamsiToday").addEventListener("click", () => selectDate(todayIso).focus());
    document.getElementById("btnDateModalClose").addEventListener("click", closeDateModal);
    modal.addEventListener("click", (event) => {
      if (event.target === modal) closeDateModal();
    });
    document.getElementById("btnConfirmShamsiDate").addEventListener("click", () => {
      closeDateModal();
      applyPersianDate(target, selectedIso);
      haptic("medium");
      showToast("تاریخ شمسی انتخاب شد", "success");
    });

    return (pickerTarget) => {
      target = pickerTarget;
      todayIso = getDateFromOffset(0);
      const initialIso = getDatePickerValue(target);
      const initialDate = new Date(initialIso + "T00:00:00Z");
      const valid = Number.isFinite(initialDate.getTime()) && initialDate.toISOString().slice(0, 10) === initialIso;
      const dayButton = selectDate(valid ? initialIso : todayIso);
      modal.showModal();
      days.closest(".calendar-weeks").scrollTop = 0;
      revealWeek(dayButton);
      dayButton.focus({ preventScroll: true });
      haptic("light");
    };
  }

  const openPersianDatePicker = initPersianDatePickerModal();
  document.getElementById("btnLifeRangeFrom")?.addEventListener("click", () => openPersianDatePicker("life_from"));
  document.getElementById("btnLifeRangeTo")?.addEventListener("click", () => openPersianDatePicker("life_to"));
  document.getElementById("btnOpenQuranDatePicker")?.addEventListener("click", () => openPersianDatePicker("quran"));
  document.getElementById("btnSpBulkFrom")?.addEventListener("click", () => openPersianDatePicker("spiritual_bulk_from"));
  document.getElementById("btnSpBulkTo")?.addEventListener("click", () => openPersianDatePicker("spiritual_bulk_to"));
  document.getElementById("btnHabitAnalyticsFrom")?.addEventListener("click", () => openPersianDatePicker("habit_analytics_from"));
  document.getElementById("btnHabitAnalyticsTo")?.addEventListener("click", () => openPersianDatePicker("habit_analytics_to"));
  document.getElementById("btnSpReportFrom")?.addEventListener("click", () => openPersianDatePicker("spiritual_report_from"));
  document.getElementById("btnSpReportTo")?.addEventListener("click", () => openPersianDatePicker("spiritual_report_to"));
  document.getElementById("btnOpenNoteDatePicker")?.addEventListener("click", () => openPersianDatePicker("note"));

  // ==========================================
  // 5. LIFE TRACKER (MULTI-MODE & PERIOD FILTER)
  // ==========================================
  async function loadLifeTrackerOptions() {
    try {
      const res = await fetch("/api/life-tracker/options", { headers: getHeaders() });
      if (!res.ok) throw await loadResponseError(res, "بارگذاری روزمرگی‌ها ممکن نشد");
      lifeOptionsData = await res.json();
      renderLifeGroups();
      populateHistoryFilter();
    } catch (e) {
      console.error(e);
      renderRetryState(document.getElementById("lifeGroupsContainer"), loadRequestError(e, "بارگذاری روزمرگی‌ها ممکن نشد"), loadLifeTrackerOptions);
    }
  }

  const lifeActivitySearch = document.getElementById("lifeActivitySearch");
  const lifeSearchOpenStates = new WeakMap();

  function normalizeActivitySearch(value) {
    return value.toLowerCase().replace(/ي/g, "ی").replace(/ك/g, "ک")
      .replace(/[\s\u200c]+/g, " ").trim();
  }

  function filterLifeActivities() {
    const search = normalizeActivitySearch(lifeActivitySearch.value);
    let visible = 0;
    document.querySelectorAll("#lifeGroupsContainer .life-group-card").forEach((group) => {
      const activities = [...group.querySelectorAll(".life-tile")];
      if (!search) {
        activities.forEach((tile) => { tile.hidden = false; });
        group.hidden = false;
        if (lifeSearchOpenStates.has(group)) {
          group.open = lifeSearchOpenStates.get(group);
          lifeSearchOpenStates.delete(group);
        }
        return;
      }
      if (!lifeSearchOpenStates.has(group)) lifeSearchOpenStates.set(group, group.open);
      const groupMatches = normalizeActivitySearch(group.querySelector(".life-group-title").textContent).includes(search);
      activities.forEach((tile) => {
        tile.hidden = !groupMatches && !normalizeActivitySearch(tile.querySelector(".tile-name").textContent).includes(search);
      });
      const matchingCount = activities.filter((tile) => !tile.hidden).length;
      visible += matchingCount;
      group.hidden = matchingCount === 0;
      group.open = matchingCount > 0;
    });
    const status = document.getElementById("lifeActivitySearchStatus");
    status.hidden = !search;
    status.textContent = visible ? `${toPersianDigits(visible)} فعالیت پیدا شد` : "فعالیتی پیدا نشد.";
  }

  lifeActivitySearch.addEventListener("input", filterLifeActivities);

  function renderLifeGroups() {
    const container = document.getElementById("lifeGroupsContainer");
    if (!container || !lifeOptionsData?.groups) return;

    container.innerHTML = "";
    lifeOptionsData.groups.forEach((grp) => {
      const groupCard = document.createElement("details");
      groupCard.className = "life-group-card";
      groupCard.open = grp.types.includes(selectedLifeType);

      const header = document.createElement("summary");
      header.className = "life-group-header";
      header.innerHTML = `<span class="life-group-title"><span>${grp.emoji}</span><span>${grp.title}</span></span><span class="life-group-count">${toPersianDigits(grp.types.length)} مورد</span>`;
      groupCard.appendChild(header);

      const grid = document.createElement("div");
      grid.className = "life-tiles-grid";

      grp.types.forEach((tName) => {
        const typeMeta = lifeOptionsData.all_types[tName] || { name: tName, emoji: "🌱", modes: [] };
        const tile = document.createElement("button");
        tile.type = "button";
        tile.className = "life-tile";
        tile.setAttribute("aria-pressed", String(selectedLifeType === typeMeta.name));
        tile.classList.toggle("active", selectedLifeType === typeMeta.name);
        tile.innerHTML = `
          <span class="tile-emoji">${typeMeta.emoji}</span>
          <span class="tile-name">${typeMeta.name}</span>
        `;
        tile.addEventListener("click", () => {
          selectLifeType(typeMeta, tile);
          haptic("light");
        });
        grid.appendChild(tile);
      });

      groupCard.appendChild(grid);
      container.appendChild(groupCard);
    });
    lifeActivitySearch.disabled = container.childElementCount === 0;
    filterLifeActivities();
  }

  function selectLifeType(typeMeta, tileEl) {
    selectedLifeType = typeMeta.name;
    selectedLifeModes = []; // reset selected modes on new type

    setSegmentSelection(document.querySelectorAll(".life-tile"), tileEl);

    const modesBox = document.getElementById("lifeModesContainer");
    const modesChips = document.getElementById("lifeModesChips");
    const modesLabel = document.getElementById("lifeModesLabel");

    if (typeMeta.modes && typeMeta.modes.length > 0) {
      modesBox.style.display = "block";
      modesLabel.textContent = `حالت‌های انتخابی «${typeMeta.name}»:`;
      modesChips.innerHTML = "";

      typeMeta.modes.forEach((m) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "mode-chip";
        chip.setAttribute("aria-pressed", "false");
        chip.innerHTML = `<span>${m.emoji}</span> <span>${m.name}</span>`;

        chip.addEventListener("click", () => {
          const idx = selectedLifeModes.indexOf(m.name);
          if (idx > -1) {
            selectedLifeModes.splice(idx, 1);
            chip.classList.remove("active");
          } else {
            selectedLifeModes.push(m.name);
            chip.classList.add("active");
          }
          chip.setAttribute("aria-pressed", String(idx === -1));
          haptic("light");
          updateLifeSubmitButton();
        });
        modesChips.appendChild(chip);
      });
    } else {
      modesBox.style.display = "none";
    }

    updateLifeSubmitButton();
  }

  // Button text without sub-mode names (Item 14)
  function updateLifeSubmitButton() {
    const btn = document.getElementById("btnSubmitLife");
    if (!selectedLifeType) {
      btn.disabled = true;
      btn.innerHTML = "<span>یک فعالیت انتخاب کن</span>";
      return;
    }
    btn.disabled = false;
    btn.innerHTML = `<span>ثبت ${selectedLifeType}</span> <span class="btn-arrow">←</span>`;
  }

  function shiftIsoDate(isoDate, delta) {
    const date = new Date(`${isoDate}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + delta);
    return date.toISOString().slice(0, 10);
  }

  const formLifeTracker = document.getElementById("formLifeTracker");
  formLifeTracker?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!selectedLifeType) {
      showToast("لطفاً ابتدا نوع فعالیت را انتخاب کنید", "error");
      return;
    }

    const btnSubmit = document.getElementById("btnSubmitLife");
    btnSubmit.disabled = true;
    const origHTML = btnSubmit.innerHTML;
    btnSubmit.innerHTML = "<span>در حال ذخیره...</span>";

    const notes = document.getElementById("lifeNotes").value.trim() || null;

    try {
      const res = await fetch("/api/life-tracker/create", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          event_type: selectedLifeType,
          mode_list: selectedLifeModes,
          date_iso: selectedLifeDate,
          notes: notes,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `ثبت روزمرگی انجام نشد (HTTP ${res.status})`);

      const queued = data.queued === true || res.headers.get("X-Offline-Queued") === "1";
      const localEntry = {
          id: queued ? `offline-life-${Date.now()}` : data.page_id,
          type: selectedLifeType,
          mode: selectedLifeModes.join("، "),
          modes: [...selectedLifeModes],
          notes: notes || "",
          date_iso: selectedLifeDate,
          date: formatIsoToJalaliDisplay(selectedLifeDate),
          offline_pending: queued,
          local_just_created: true,
      };
      recentLifeEntries.unshift(localEntry);
      updateOfflineJson("/api/life-tracker/history", (cached) => {
        cached.entries = [localEntry, ...(Array.isArray(cached.entries) ? cached.entries.filter((item) => item.id !== localEntry.id) : [])];
        return cached;
      }).catch(console.error);
      if (Array.isArray(dataCache.lifeHistory)) {
        allLifeEntriesCache = [localEntry, ...dataCache.lifeHistory.filter((item) => item.id !== localEntry.id)];
        dataCache.lifeHistory = allLifeEntriesCache;
        populateHistoryModeFilter();
        renderFilteredLifeHistory();
      } else if (queued) {
        allLifeEntriesCache = [localEntry];
        dataCache.lifeHistory = allLifeEntriesCache;
        renderFilteredLifeHistory();
      }
      showToast(queued ? `لاگ «${selectedLifeType}» در صف همگام‌سازی است؛ هنوز در نوشن ثبت نشده` : `لاگ «${selectedLifeType}» در نوشن ثبت شد`, queued ? "warning" : "success");
      invalidateDataCache("lifeRadar", "reports");
      document.getElementById("lifeNotes").value = "";
      if (document.getElementById("life-sub-radar")?.classList.contains("active")) loadLifeRadar();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btnSubmit.disabled = false;
      btnSubmit.innerHTML = origHTML;
    }
  });

  // Routine Radar (Intervals) with Persian Digits
  async function loadLifeRadar() {
    const grid = document.getElementById("lifeRadarGrid");
    if (dataCache.lifeRadar) {
      renderLifeRadar(dataCache.lifeRadar);
      return;
    }
    grid.innerHTML = '<div class="loading-state">در حال محاسبه فواصل زمانی و وضعیت موعدها...</div>';

    try {
      const res = await fetch("/api/life-tracker/insights", { headers: getHeaders() });
      if (!res.ok) throw await loadResponseError(res, "دریافت گزارش رادار انجام نشد");
      const data = await res.json();
      dataCache.lifeRadar = data;
      renderLifeRadar(data);
    } catch (e) {
      renderRetryState(grid, "خطا در دریافت گزارش رادار", loadLifeRadar);
    }
  }

  function renderLifeRadar(data) {
    const grid = document.getElementById("lifeRadarGrid");
    if (!grid) return;
      const insights = data.insights || {};

      grid.innerHTML = "";
      let goodCnt = 0, nearCnt = 0, overdueCnt = 0;

      Object.entries(insights).forEach(([tName, item]) => {
        if (!item.has_data) return;

        let statusClass = "good";
        let statusText = "به‌موقع";
        if (item.badge === "🟡") {
          statusClass = "near";
          statusText = "نزدیک موعد";
          nearCnt++;
        } else if (item.badge === "🔴") {
          statusClass = "overdue";
          statusText = "موعد رسیده";
          overdueCnt++;
        } else {
          goodCnt++;
        }

        const card = document.createElement("div");
        card.className = `radar-card ${statusClass}`;

        const datesHtml = (item.recent_dates || [])
          .map((d) => `<span class="radar-date-badge">${toPersianDigits(d)}</span>`)
          .join("");

        card.innerHTML = `
          <div class="radar-top">
            <span class="radar-name"><span>${escapeReportText(item.emoji)}</span> <span>${escapeReportText(tName)}</span></span>
            <span class="radar-status-pill ${statusClass}">${statusText}</span>
          </div>
          <div class="radar-details">
            <span class="stealth-blur-target">آخرین ثبت <b>${Number(item.days_ago) === 0 ? "امروز" : toPersianDigits(item.days_ago) + " روز پیش"}</b> (${toPersianDigits(item.last_date_shamsi)})</span>
            <span>میانگین <b>${item.avg_interval ? `هر ${toPersianDigits(item.avg_interval)} روز` : "—"}</b></span>
          </div>
          <div class="radar-dates stealth-blur-target">
            <span>ثبت‌های اخیر</span>
            ${datesHtml}
          </div>
        `;
        grid.appendChild(card);
      });

      document.getElementById("radarGoodCount").textContent = toPersianDigits(goodCnt);
      document.getElementById("radarNearCount").textContent = toPersianDigits(nearCnt);
      document.getElementById("radarOverdueCount").textContent = toPersianDigits(overdueCnt);

      if (grid.children.length === 0) {
        grid.innerHTML = '<div class="loading-state">داده‌ای برای تحلیل فواصل یافت نشد. با ثبت فعالیت‌ها رادار فعال خواهد شد.</div>';
      }
  }

  // ==========================================
  // 🌿 LIFE TRACKER CUSTOM DROPDOWNS & HISTORY
  // ==========================================
  function getDropdownMenu(dropdown) {
    if (!dropdown) return null;
    if (!dropdown._dropdownMenu) dropdown._dropdownMenu = dropdown.querySelector(".custom-dropdown-menu");
    return dropdown._dropdownMenu;
  }

  function closeDropdown(dropdown) {
    if (!dropdown) return;
    dropdown.classList.remove("open");
    dropdown.querySelector(".custom-dropdown-trigger")?.setAttribute("aria-expanded", "false");
    const menu = getDropdownMenu(dropdown);
    if (menu?.classList.contains("history-filter-portal-menu")) {
      menu.classList.remove("history-filter-portal-menu");
      menu.style.cssText = "";
      dropdown.appendChild(menu);
    }
  }

  function closeFilterMenus() {
    document.querySelectorAll(".custom-dropdown.open").forEach(closeDropdown);
  }

  function openDropdown(dropdown, trigger) {
    closeOptions();
    closeFilterMenus();
    const menu = getDropdownMenu(dropdown);
    if (!menu) return;
    dropdown.classList.add("open");
    const host = dropdown.closest(":fullscreen, .spiritual-report-fullscreen") || document.body;
    host.appendChild(menu);
    menu.classList.add("history-filter-portal-menu");
    placePortalMenu(menu, trigger, { placement: "auto", maxHeight: 280, zIndex: 1000, avoidBottomNav: true });
    trigger.setAttribute("aria-expanded", "true");
    menu.querySelectorAll(".custom-dropdown-item").forEach((item) => {
      item.tabIndex = -1;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(item.classList.contains("active")));
    });
    if (menu.id) trigger.setAttribute("aria-controls", menu.id);
    menu.setAttribute("role", "listbox");
  }

  document.addEventListener("keydown", (event) => {
    const trigger = event.target.closest(".custom-dropdown-trigger");
    const item = event.target.closest(".history-filter-portal-menu .custom-dropdown-item");
    if (!trigger && !item) return;
    if (event.key === "Tab") {
      const owner = document.querySelector(".custom-dropdown.open");
      if (owner) {
        closeDropdown(owner);
        owner.querySelector(".custom-dropdown-trigger")?.focus({ preventScroll: true });
      }
      return;
    }
    if (item && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      const button = document.querySelector(".custom-dropdown.open .custom-dropdown-trigger");
      item.click();
      button?.focus({ preventScroll: true });
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    if (trigger && !trigger.closest(".custom-dropdown").classList.contains("open")) trigger.click();
    const options = Array.from(document.querySelectorAll(".history-filter-portal-menu .custom-dropdown-item:not([hidden])"));
    const index = item ? options.indexOf(item) : options.findIndex((entry) => entry.classList.contains("active"));
    const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 :
      item ? index + (event.key === "ArrowDown" ? 1 : -1) : Math.max(0, index);
    options[next]?.focus();
  });

  function initLifeHistoryFilterDropdown() {
    const dropdown = document.getElementById("lifeHistoryFilterDropdown");
    const trigger = document.getElementById("lifeHistoryFilterTrigger");
    if (!dropdown || !trigger) return;

    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      if (dropdown.classList.contains("open")) closeDropdown(dropdown);
      else openDropdown(dropdown, trigger);
      haptic("light");
    });

    document.addEventListener("click", (e) => {
      if (!dropdown.contains(e.target)) {
        closeDropdown(dropdown);
      }
    });
  }

  function populateHistoryFilter() {
    const menu = document.getElementById("lifeHistoryFilterMenu");
    const hiddenInput = document.getElementById("lifeHistoryFilter");
    const selectedSpan = document.getElementById("lifeHistoryFilterSelected");
    const dropdown = document.getElementById("lifeHistoryFilterDropdown");
    if (!menu || !lifeOptionsData?.all_types) return;

    menu.innerHTML = `
      <div class="custom-dropdown-item active" data-value="" role="option">
        <span class="item-title">✨ تمام فعالیت‌ها</span>
      </div>
    `;

    Object.keys(lifeOptionsData.all_types).forEach((t) => {
      const typeMeta = lifeOptionsData.all_types[t];
      const item = document.createElement("div");
      item.className = "custom-dropdown-item";
      item.setAttribute("data-value", t);
      item.setAttribute("role", "option");
      item.innerHTML = `<span class="item-title">${typeMeta.emoji} ${t}</span>`;
      menu.appendChild(item);
    });

    menu.querySelectorAll(".custom-dropdown-item").forEach((item) => {
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        const val = item.getAttribute("data-value") || "";
        const title = item.querySelector(".item-title")?.textContent || item.textContent;
        if (hiddenInput) hiddenInput.value = val;
        if (selectedSpan) selectedSpan.textContent = title;

        menu.querySelectorAll(".custom-dropdown-item").forEach((it) => it.classList.remove("active"));
        item.classList.add("active");
        closeDropdown(dropdown);
        const trigger = document.getElementById("lifeHistoryFilterTrigger");
        if (trigger) trigger.setAttribute("aria-expanded", "false");

        haptic("selection");
        lifeHistoryPage = 1;
        renderFilteredLifeHistory();
      });
    });
  }

  function populateHistoryModeFilter() {
    const menu = document.getElementById("lifeHistoryModeMenu");
    if (!menu) return;
    const currentMode = document.getElementById("lifeHistoryModeFilter")?.value || "";
    const modes = [...new Set(allLifeEntriesCache.flatMap((item) => item.modes || []).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, "fa"));
    menu.innerHTML = `<div class="custom-dropdown-item ${currentMode ? "" : "active"}" data-value="" role="option"><span class="item-title">🎛️ تمام حالت‌ها</span></div>`;
    modes.forEach((mode) => {
      const item = document.createElement("div");
      item.className = `custom-dropdown-item${mode === currentMode ? " active" : ""}`;
      item.dataset.value = mode;
      item.setAttribute("role", "option");
      item.innerHTML = `<span class="item-title">🎛️ ${escapeReportText(mode)}</span>`;
      menu.appendChild(item);
    });
    const hiddenInput = document.getElementById("lifeHistoryModeFilter");
    const selectedSpan = document.getElementById("lifeHistoryModeSelected");
    const dropdown = document.getElementById("lifeHistoryModeDropdown");
    const trigger = document.getElementById("lifeHistoryModeTrigger");
    menu.querySelectorAll(".custom-dropdown-item").forEach((item) => {
      item.addEventListener("click", (event) => {
        event.stopPropagation();
        const value = item.dataset.value || "";
        if (hiddenInput) hiddenInput.value = value;
        if (selectedSpan) selectedSpan.textContent = item.querySelector(".item-title")?.textContent || "🎛️ تمام حالت‌ها";
        menu.querySelectorAll(".custom-dropdown-item").forEach((entry) => entry.classList.remove("active"));
        item.classList.add("active");
        closeDropdown(dropdown);
        lifeHistoryPage = 1;
        renderFilteredLifeHistory();
      });
    });
  }

  function initLifeHistoryModeDropdown() {
    const dropdown = document.getElementById("lifeHistoryModeDropdown");
    const trigger = document.getElementById("lifeHistoryModeTrigger");
    if (!dropdown || !trigger || dropdown.dataset.ready === "1") return;
    dropdown.dataset.ready = "1";
    trigger.addEventListener("click", (event) => {
      event.stopPropagation();
      if (dropdown.classList.contains("open")) closeDropdown(dropdown);
      else openDropdown(dropdown, trigger);
    });
    document.addEventListener("click", (event) => {
      if (!dropdown.contains(event.target)) {
        closeDropdown(dropdown);
      }
    });
  }

  function initLifeHistorySortDropdown() {
    const dropdown = document.getElementById("lifeHistorySortDropdown");
    const trigger = document.getElementById("lifeHistorySortTrigger");
    const menu = document.getElementById("lifeHistorySortMenu");
    const hiddenInput = document.getElementById("lifeHistorySort");
    const selectedSpan = document.getElementById("lifeHistorySortSelected");
    if (!dropdown || !trigger || !menu || !hiddenInput || !selectedSpan || dropdown.dataset.ready === "1") return;
    dropdown.dataset.ready = "1";

    trigger.addEventListener("click", (event) => {
      event.stopPropagation();
      if (dropdown.classList.contains("open")) closeDropdown(dropdown);
      else openDropdown(dropdown, trigger);
      haptic("light");
    });
    menu.querySelectorAll(".custom-dropdown-item").forEach((item) => {
      item.addEventListener("click", (event) => {
        event.stopPropagation();
        hiddenInput.value = item.dataset.value || "newest";
        selectedSpan.textContent = item.querySelector(".item-title")?.textContent || "🕒 جدیدترین";
        menu.querySelectorAll(".custom-dropdown-item").forEach((entry) => entry.classList.remove("active"));
        item.classList.add("active");
        closeDropdown(dropdown);
        hiddenInput.dispatchEvent(new Event("change", { bubbles: true }));
        haptic("selection");
      });
    });
    document.addEventListener("click", (event) => {
      if (!dropdown.contains(event.target)) closeDropdown(dropdown);
    });
  }

  function initLifeHistoryPeriodDropdown() {
    const dropdown = document.getElementById("lifeHistoryPeriodDropdown");
    const trigger = document.getElementById("lifeHistoryPeriodTrigger");
    const menu = document.getElementById("lifeHistoryPeriodMenu");
    const hiddenInput = document.getElementById("lifeHistoryPeriodFilter");
    const selectedSpan = document.getElementById("lifeHistoryPeriodSelected");
    const customRow = document.getElementById("lifeCustomDateRangeRow");
    if (!dropdown || !trigger || !menu || !hiddenInput || !selectedSpan) return;

    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      if (dropdown.classList.contains("open")) closeDropdown(dropdown);
      else openDropdown(dropdown, trigger);
      haptic("light");
    });

    menu.querySelectorAll(".custom-dropdown-item").forEach((item) => {
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        const val = item.getAttribute("data-value") || "all";
        const title = item.querySelector(".item-title")?.textContent || item.textContent;
        hiddenInput.value = val;
        selectedSpan.textContent = title;

        menu.querySelectorAll(".custom-dropdown-item").forEach((it) => it.classList.remove("active"));
        item.classList.add("active");
        closeDropdown(dropdown);

        haptic("selection");
        if (customRow) {
          customRow.style.display = val === "custom" ? "block" : "none";
        }
        lifeHistoryPage = 1;
        renderFilteredLifeHistory();
      });
    });

    document.addEventListener("click", (e) => {
      if (!dropdown.contains(e.target)) {
        closeDropdown(dropdown);
      }
    });
  }

  function initLifeHistoryControls() {
    const root = document.getElementById("life-sub-history");
    if (!root || root.dataset.controlsReady === "1") return;
    root.dataset.controlsReady = "1";
    initLifeHistoryModeDropdown();
    initLifeHistorySortDropdown();

    const closeHistoryMenusOnScroll = (event) => {
      if (event.target instanceof Element && event.target.closest(".history-filter-portal-menu")) return;
      closeFilterMenus();
    };
    window.addEventListener("scroll", closeHistoryMenusOnScroll, { passive: true });
    document.addEventListener("scroll", closeHistoryMenusOnScroll, { passive: true, capture: true });
    window.visualViewport?.addEventListener("scroll", closeHistoryMenusOnScroll, { passive: true });
    window.visualViewport?.addEventListener("resize", closeHistoryMenusOnScroll, { passive: true });

    const filtersPanel = document.getElementById("lifeHistoryFiltersPanel");
    filtersPanel?.addEventListener("toggle", () => {
      if (!filtersPanel.open) {
        ["lifeHistoryFilterDropdown", "lifeHistoryPeriodDropdown", "lifeHistoryModeDropdown", "lifeHistorySortDropdown"].forEach((id) => {
          closeDropdown(document.getElementById(id));
        });
      }
    });

    ["lifeHistorySearch", "lifeHistorySort"].forEach((id) => {
      document.getElementById(id)?.addEventListener(id === "lifeHistorySearch" ? "input" : "change", () => {
        lifeHistoryPage = 1;
        if (id === "lifeHistorySearch") {
          clearTimeout(lifeHistorySearchTimer);
          lifeHistorySearchTimer = setTimeout(() => renderFilteredLifeHistory(), 140);
        } else {
          renderFilteredLifeHistory();
        }
      });
    });

    document.querySelectorAll("[data-life-history-view]").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.preventDefault();
        lifeHistoryView = button.dataset.lifeHistoryView || "date";
        lifeHistoryPage = 1;
        document.querySelectorAll("[data-life-history-view]").forEach((item) => item.classList.remove("active"));
        button.classList.add("active");
        loadLifeHistory().then(() => renderFilteredLifeHistory()).catch(() => {});
      });
    });

    document.getElementById("btnResetLifeHistory")?.addEventListener("click", () => {
      const search = document.getElementById("lifeHistorySearch");
      const mode = document.getElementById("lifeHistoryModeFilter");
      const sort = document.getElementById("lifeHistorySort");
      const type = document.getElementById("lifeHistoryFilter");
      const period = document.getElementById("lifeHistoryPeriodFilter");
      if (search) search.value = "";
      if (mode) mode.value = "";
      if (sort) sort.value = "newest";
      if (type) type.value = "";
      if (period) period.value = "all";
      customLifeStartDate = null;
      customLifeEndDate = null;
      lifeHistoryPage = 1;
      const customRow = document.getElementById("lifeCustomDateRangeRow");
      if (customRow) customRow.style.display = "none";
      const typeLabel = document.getElementById("lifeHistoryFilterSelected");
      const periodLabel = document.getElementById("lifeHistoryPeriodSelected");
      if (typeLabel) typeLabel.textContent = "تمام فعالیت‌ها";
      if (periodLabel) periodLabel.textContent = "تمام تاریخچه";
      const modeLabel = document.getElementById("lifeHistoryModeSelected");
      const sortLabel = document.getElementById("lifeHistorySortSelected");
      if (modeLabel) modeLabel.textContent = "🎛️ تمام حالت‌ها";
      if (sortLabel) sortLabel.textContent = "🕒 جدیدترین";
      document.querySelectorAll("#lifeHistoryModeMenu .custom-dropdown-item").forEach((item) => item.classList.toggle("active", !item.dataset.value));
      document.querySelectorAll("#lifeHistorySortMenu .custom-dropdown-item").forEach((item) => item.classList.toggle("active", item.dataset.value === "newest"));
      document.querySelectorAll("#lifeHistoryFilterMenu .custom-dropdown-item, #lifeHistoryPeriodMenu .custom-dropdown-item").forEach((item) => item.classList.toggle("active", !item.dataset.value || item.dataset.value === "all"));
      renderFilteredLifeHistory();
    });

    document.getElementById("btnExportLifeHistory")?.addEventListener("click", () => {
      const rows = getFilteredLifeHistory();
      if (!rows.length) {
        showToast("داده‌ای برای خروجی وجود ندارد", "warning");
        return;
      }
      const csvRows = [["تاریخ", "فعالیت", "حالت‌ها", "توضیحات"]];
      rows.forEach((item) => csvRows.push([item.date_iso || "", item.type || "", (item.modes || []).join(" | "), item.notes || ""]));
      const csv = csvRows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(",")).join("\n");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
      link.download = `notionyar-life-history-${getDateFromOffset(0)}.csv`;
      link.click();
      URL.revokeObjectURL(link.href);
    });

    const allowedPageSizes = [10, 20, 50, 100];
    if (!allowedPageSizes.includes(lifeHistoryPageSize)) lifeHistoryPageSize = 20;
    const pageSize = document.getElementById("lifeHistoryPageSize");
    const setLifePageSize = (value) => {
      const nextSize = Number(value);
      lifeHistoryPageSize = allowedPageSizes.includes(nextSize) ? nextSize : 20;
      localStorage.setItem("notionyar_life_history_page_size", String(lifeHistoryPageSize));
      pageSize.value = String(lifeHistoryPageSize);
      lifeHistoryPage = 1;
      renderFilteredLifeHistory();
    };
    setLifePageSize(lifeHistoryPageSize);
    pageSize.addEventListener("change", () => setLifePageSize(pageSize.value));
  }

  // ==========================================
  // ✏️ LIFE TRACKER EDIT ENTRY MODAL
  // ==========================================
  let editLifeSelectedModes = [];

  function renderEditLifeModes(typeVal) {
    const container = document.getElementById("editLifeModesContainer");
    const grid = document.getElementById("editLifeModesGrid");
    if (!container || !grid) return;

    const typeMeta = lifeOptionsData?.all_types?.[typeVal];
    if (typeMeta && typeMeta.modes && typeMeta.modes.length > 0) {
      container.style.display = "block";
      grid.innerHTML = "";
      typeMeta.modes.forEach((m) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "mode-chip" + (editLifeSelectedModes.includes(m.name) ? " active" : "");
        chip.innerHTML = `<span>${m.emoji || "🔹"}</span> <span>${m.name}</span>`;
        chip.addEventListener("click", () => {
          const idx = editLifeSelectedModes.indexOf(m.name);
          if (idx > -1) {
            editLifeSelectedModes.splice(idx, 1);
            chip.classList.remove("active");
          } else {
            editLifeSelectedModes.push(m.name);
            chip.classList.add("active");
          }
          haptic("light");
        });
        grid.appendChild(chip);
      });
    } else {
      container.style.display = "none";
      grid.innerHTML = "";
      editLifeSelectedModes = [];
    }
  }

  function openLifeEditModal(item) {
    const modal = document.getElementById("lifeEditModal");
    if (!modal) return;

    document.getElementById("editLifeEntryId").value = item.id;
    document.getElementById("editLifeNotes").value = item.notes || "";

    let cleanIso = (item.date_iso || "").split("T")[0].split(" ")[0].trim();
    if (!cleanIso || !/^\d{4}-\d{2}-\d{2}$/.test(cleanIso)) {
      cleanIso = currentDateIso;
    }
    document.getElementById("editLifeDateIso").value = cleanIso;

    const dateDisplay = document.getElementById("editLifeDateDisplay");
    dateDisplay.textContent = `📅 ${formatIsoToJalaliDisplay(cleanIso)}`;

    if (Array.isArray(item.modes) && item.modes.length > 0) {
      editLifeSelectedModes = [...item.modes];
    } else if (item.mode && typeof item.mode === "string") {
      editLifeSelectedModes = item.mode.split("، ").map((s) => s.trim()).filter(Boolean);
    } else {
      editLifeSelectedModes = [];
    }

    const typeSelect = document.getElementById("editLifeType");
    const currentType = item.type || "";
    const options = lifeOptionsData?.all_types || {};
    typeSelect.replaceChildren(new Option("انتخاب فعالیت…", ""));
    if (currentType && !Object.hasOwn(options, currentType)) {
      typeSelect.add(new Option(currentType, currentType));
    }
    Object.entries(options).forEach(([type, meta]) => {
      typeSelect.add(new Option([meta?.emoji, type].filter(Boolean).join(" "), type));
    });
    typeSelect.value = currentType;
    renderEditLifeModes(currentType);
    modal.showModal();
    haptic("light");
  }

  function initLifeEditModal() {
    const modal = document.getElementById("lifeEditModal");
    const cancelBtn = document.getElementById("btnCancelEditLife");
    const pickDateBtn = document.getElementById("btnEditLifePickDate");
    const form = document.getElementById("formEditLifeEntry");
    if (!modal) return;

    document.getElementById("editLifeType").addEventListener("change", (event) => {
      editLifeSelectedModes = [];
      renderEditLifeModes(event.target.value);
      haptic("selection");
    });

    cancelBtn?.addEventListener("click", () => modal.close());

    if (pickDateBtn) {
      pickDateBtn.addEventListener("click", () => {
        openPersianDatePicker("edit_life");
      });
    }

    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const entryId = document.getElementById("editLifeEntryId")?.value;
        const typeVal = document.getElementById("editLifeType")?.value;
        const dateIso = document.getElementById("editLifeDateIso")?.value;
        const notes = document.getElementById("editLifeNotes")?.value?.trim() || "";

        if (!entryId || !typeVal) {
          showToast("لطفاً نوع فعالیت را مشخص کنید", "warning");
          return;
        }

        const saveBtn = document.getElementById("btnSaveEditLife");
        const origText = saveBtn ? saveBtn.textContent : "";
        if (saveBtn) {
          saveBtn.disabled = true;
          saveBtn.textContent = "در حال ذخیره...";
        }

        try {
          const res = await fetch(`/api/life-tracker/update/${entryId}`, {
            method: "PUT",
            headers: getHeaders(),
            body: JSON.stringify({
              event_type: typeVal,
              date_iso: dateIso || null,
              mode_list: editLifeSelectedModes,
              notes: notes,
            }),
          });

          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.detail || "خطا در ویرایش رکورد");
          }

          invalidateDataCache("lifeHistory", "lifeRadar");
          modal.close();
          showToast("تغییرات فعالیت ذخیره شد", "success");
          await loadLifeHistory();
          if (typeof loadLifeRadar === "function") loadLifeRadar();
        } catch (err) {
          console.error(err);
          showToast(err.message || "خطا در ذخیره ویرایش", "error");
          haptic("error");
        } finally {
          if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.textContent = origText;
          }
        }
      });
    }
  }

  async function loadLifeHistory() {
    const list = document.getElementById("lifeHistoryList");
    if (!list) return;
    if (dataCache.lifeHistory) {
      allLifeEntriesCache = dataCache.lifeHistory;
      populateHistoryModeFilter();
      renderFilteredLifeHistory();
      return;
    }
    if (lifeHistoryLoadPromise) return lifeHistoryLoadPromise;
    list.innerHTML = '<div class="loading-state">در حال دریافت لاگ‌ها...</div>';

    lifeHistoryLoadPromise = (async () => {
      try {
        const res = await fetch("/api/life-tracker/history", { headers: getHeaders() });
        if (!res.ok) throw await loadResponseError(res, "بارگذاری تاریخچه ممکن نشد");
        const data = await res.json();
        if (data.error) throw new Error("دریافت تاریخچهٔ روزمرگی از نوشن ممکن نشد.");
        const serverEntries = Array.isArray(data.entries) ? data.entries : [];
        const recentLocalEntries = recentLifeEntries.filter((item) => !serverEntries.some((serverItem) => serverItem.id === item.id));
        allLifeEntriesCache = [...recentLocalEntries, ...serverEntries];
        dataCache.lifeHistory = allLifeEntriesCache;
        populateHistoryModeFilter();
        renderFilteredLifeHistory();
      } catch (e) {
        renderRetryState(list, loadRequestError(e, "خطا در بارگذاری تاریخچه"), () => loadLifeHistory());
        throw e;
      } finally {
        lifeHistoryLoadPromise = null;
      }
    })();
    return lifeHistoryLoadPromise;
  }

  function getFilteredLifeHistory() {
    const actFilter = document.getElementById("lifeHistoryFilter")?.value || "";
    const periodFilter = document.getElementById("lifeHistoryPeriodFilter")?.value || "all";
    const modeFilter = document.getElementById("lifeHistoryModeFilter")?.value || "";
    const search = document.getElementById("lifeHistorySearch")?.value?.trim().toLocaleLowerCase("fa") || "";
    const sort = document.getElementById("lifeHistorySort")?.value || "newest";
    const cutoff7d = getDateFromOffset(6);
    const cutoff30d = getDateFromOffset(29);
    const currentMonthPrefix = getDateFromOffset(0).slice(0, 7);

    const filtered = allLifeEntriesCache.filter((item) => {
      if (actFilter && item.type !== actFilter) return false;
      if (modeFilter && !(item.modes || []).includes(modeFilter)) return false;
      if (search) {
        const haystack = [item.type, item.mode, item.notes, item.date, ...(item.modes || [])].join(" ").toLocaleLowerCase("fa");
        if (!haystack.includes(search)) return false;
      }
      if (!item.date_iso) return true;
      if (periodFilter === "7d" && item.date_iso < cutoff7d) return false;
      if (periodFilter === "30d" && item.date_iso < cutoff30d) return false;
      if (periodFilter === "month" && !item.date_iso.startsWith(currentMonthPrefix)) return false;
      if (periodFilter === "custom") {
        if (customLifeStartDate && item.date_iso < customLifeStartDate) return false;
        if (customLifeEndDate && item.date_iso > customLifeEndDate) return false;
      }
      return true;
    });

    return filtered.sort((a, b) => {
      if (sort === "oldest") return (a.date_iso || "").localeCompare(b.date_iso || "");
      if (sort === "type") return (a.type || "").localeCompare(b.type || "", "fa") || (b.date_iso || "").localeCompare(a.date_iso || "");
      return (b.date_iso || "").localeCompare(a.date_iso || "");
    });
  }

  function createLifeHistoryRow(item) {
    const div = document.createElement("div");
    div.className = "timeline-item history-entry-row";
    div.innerHTML = `
      <div class="history-entry-main">
        <div class="history-entry-title">${escapeReportText(item.type)} ${item.mode ? `<span>${escapeReportText(item.mode)}</span>` : ""}</div>
        <div class="history-entry-meta">
          <span class="stealth-blur-target">${escapeReportText(toPersianDigits(item.date))}</span>
          ${item.notes ? `<span class="stealth-blur-target">${escapeReportText(item.notes)}</span>` : ""}
        </div>
      </div>
      <div class="history-entry-actions">
        <button type="button" class="btn-icon btn-item-edit" title="ویرایش رکورد" aria-label="ویرایش رکورد"><i data-lucide="pencil"></i></button>
        <button type="button" class="btn-icon btn-item-delete" title="حذف رکورد" aria-label="حذف رکورد"><i data-lucide="trash-2"></i></button>
      </div>`;

    div.querySelector(".btn-item-edit")?.addEventListener("click", () => openLifeEditModal(item));
    div.querySelector(".btn-item-delete")?.addEventListener("click", async () => {
      if (!await askAction("حذف فعالیت", `ثبت «${item.type}» حذف شود؟`, "حذف", { danger: true })) return;
      haptic("warning");
      try {
        const response = await fetch(`/api/life-tracker/delete/${item.id}`, { method: "DELETE", headers: getHeaders() });
        if (!response.ok) throw new Error();
        showToast("رکورد حذف شد", "success");
        allLifeEntriesCache = allLifeEntriesCache.filter((entry) => entry.id !== item.id);
        dataCache.lifeHistory = allLifeEntriesCache;
        renderFilteredLifeHistory();
      } catch (error) {
        showToast("خطا در حذف رکورد", "error");
      }
    });
    return div;
  }

  function renderLifeHistorySummary(filtered) {
    const target = document.getElementById("lifeHistorySummary");
    if (!target) return;
    const activeDays = new Set(filtered.map((item) => item.date_iso).filter(Boolean)).size;
    const typeCounts = filtered.reduce((acc, item) => {
      acc[item.type] = (acc[item.type] || 0) + 1;
      return acc;
    }, {});
    const topType = Object.entries(typeCounts).sort((a, b) => b[1] - a[1])[0];
    target.innerHTML = `
      <div class="history-summary-item"><strong>${toPersianDigits(filtered.length)}</strong><span>رکورد</span></div>
      <div class="history-summary-item"><strong>${toPersianDigits(activeDays)}</strong><span>روز فعال</span></div>
      <div class="history-summary-item"><strong>${toPersianDigits(Object.keys(typeCounts).length)}</strong><span>فعالیت متفاوت</span></div>
      <div class="history-summary-item"><strong>${escapeReportText(topType?.[0] || "—")}</strong><span>${topType ? `${toPersianDigits(topType[1])} بار` : "پرتکرارترین"}</span></div>`;
  }

  function isoDatePlusDays(isoDate, dayCount) {
    const date = new Date(`${isoDate}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + dayCount);
    return date.toISOString().slice(0, 10);
  }

  function renderPagedNavigation({ container, page, totalPages, totalItems, pageSize, unitLabel, onPage, scrollTarget }) {
    if (!container) return;
    container.hidden = totalPages <= 1;
    if (totalPages <= 1) {
      container.innerHTML = "";
      return;
    }
    const start = (page - 1) * pageSize + 1;
    const end = Math.min(totalItems, page * pageSize);
    container.innerHTML = `
      <button type="button" class="btn-step" data-page-action="prev" ${page <= 1 ? "disabled" : ""}><i data-lucide="chevron-right"></i><span>قبلی</span></button>
      <span>${toPersianDigits(start)} تا ${toPersianDigits(end)} از ${toPersianDigits(totalItems)} ${unitLabel} · صفحه ${toPersianDigits(page)} از ${toPersianDigits(totalPages)}</span>
      <button type="button" class="btn-step" data-page-action="next" ${page >= totalPages ? "disabled" : ""}><span>بعدی</span><i data-lucide="chevron-left"></i></button>`;
    container.querySelector('[data-page-action="prev"]')?.addEventListener("click", () => {
      onPage(page - 1);
      document.getElementById(scrollTarget)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    container.querySelector('[data-page-action="next"]')?.addEventListener("click", () => {
      onPage(page + 1);
      document.getElementById(scrollTarget)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function buildLifeHistoryGroups(filtered) {
    const grouped = new Map();
    filtered.forEach((item) => {
      const normalizedDate = String(item.date_iso || item.date || "").split("T")[0].split(" ")[0] || "بدون تاریخ";
      let key = normalizedDate;
      if (lifeHistoryView === "type") key = item.type || "بدون دسته";
      if (lifeHistoryView === "week" && normalizedDate !== "بدون تاریخ") key = persianWeekStart(normalizedDate);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(item);
    });
    const entries = [...grouped.entries()];
    if (lifeHistoryView === "type") {
      return entries.sort(([a], [b]) => String(a).localeCompare(String(b), "fa"));
    }
    const direction = document.getElementById("lifeHistorySort")?.value === "oldest" ? 1 : -1;
    entries.sort(([a], [b]) => {
      if (a === "بدون تاریخ") return 1;
      if (b === "بدون تاریخ") return -1;
      return String(a).localeCompare(String(b)) * direction;
    });
    return entries;
  }

  function renderFilteredLifeHistory() {
    const list = document.getElementById("lifeHistoryList");
    if (!list) return;
    list.dataset.view = lifeHistoryView;
    const filtered = getFilteredLifeHistory();
    renderLifeHistorySummary(filtered);
    const resultCount = document.getElementById("lifeHistoryResultCount");

    list.innerHTML = "";
    if (filtered.length === 0) {
      if (resultCount) resultCount.textContent = "۰ نتیجه";
      ["lifeHistoryPaginationTop", "lifeHistoryPagination"].forEach((id) => renderPagedNavigation({ container: document.getElementById(id), page: 1, totalPages: 1, totalItems: 0, pageSize: lifeHistoryPageSize, unitLabel: "مورد", onPage: () => {}, scrollTarget: "lifeHistoryList" }));
      list.innerHTML = '<div class="loading-state">موردی متناسب با فیلتر یافت نشد</div>';
      return;
    }

    if (lifeHistoryView === "list") {
      const totalPages = Math.max(1, Math.ceil(filtered.length / lifeHistoryPageSize));
      lifeHistoryPage = Math.min(Math.max(1, lifeHistoryPage), totalPages);
      const pageItems = filtered.slice((lifeHistoryPage - 1) * lifeHistoryPageSize, lifeHistoryPage * lifeHistoryPageSize);
      if (resultCount) resultCount.textContent = `${toPersianDigits(filtered.length)} رکورد`;
      const pagination = {
        container: document.getElementById("lifeHistoryPagination"), page: lifeHistoryPage, totalPages,
        totalItems: filtered.length, pageSize: lifeHistoryPageSize, unitLabel: "رکورد",
        onPage: (nextPage) => { lifeHistoryPage = nextPage; renderFilteredLifeHistory(); }, scrollTarget: "lifeHistoryList",
      };
      renderPagedNavigation(pagination);
      renderPagedNavigation({ ...pagination, container: document.getElementById("lifeHistoryPaginationTop") });
      pageItems.forEach((item) => list.appendChild(createLifeHistoryRow(item)));
      return;
    }

    try {
      const groups = buildLifeHistoryGroups(filtered);
      const totalPages = Math.max(1, Math.ceil(groups.length / lifeHistoryPageSize));
      lifeHistoryPage = Math.min(Math.max(1, lifeHistoryPage), totalPages);
      const pageGroups = groups.slice((lifeHistoryPage - 1) * lifeHistoryPageSize, lifeHistoryPage * lifeHistoryPageSize);
      const unitLabel = lifeHistoryView === "week" ? "هفته" : lifeHistoryView === "date" ? "روز" : "گروه";
      if (resultCount) resultCount.textContent = `${toPersianDigits(filtered.length)} رکورد · ${toPersianDigits(groups.length)} ${unitLabel}`;
      const pagination = {
        container: document.getElementById("lifeHistoryPagination"), page: lifeHistoryPage, totalPages,
        totalItems: groups.length, pageSize: lifeHistoryPageSize, unitLabel,
        onPage: (nextPage) => { lifeHistoryPage = nextPage; renderFilteredLifeHistory(); }, scrollTarget: "lifeHistoryList",
      };
      renderPagedNavigation(pagination);
      renderPagedNavigation({ ...pagination, container: document.getElementById("lifeHistoryPaginationTop") });
      pageGroups.forEach(([key, items]) => {
        const section = document.createElement("section");
        section.className = "history-group";
        let label = lifeHistoryView === "type" ? key : (items[0]?.date || formatIsoToJalaliDisplay(key));
        if (lifeHistoryView === "week" && key !== "بدون تاریخ") {
          label = `هفته ${formatIsoToJalaliDisplay(key)} تا ${formatIsoToJalaliDisplay(isoDatePlusDays(key, 6))}`;
        }
        section.innerHTML = `<header><strong>${escapeReportText(toPersianDigits(label))}</strong><span>${toPersianDigits(items.length)} ثبت</span></header>`;
        items.forEach((item) => section.appendChild(createLifeHistoryRow(item)));
        list.appendChild(section);
      });
      if (!list.children.length) {
        list.innerHTML = '<div class="loading-state">موردی برای این نوع نمایش وجود ندارد</div>';
      }
    } catch (error) {
      console.error("Could not render grouped life history", error);
      list.dataset.view = "list";
      filtered.slice(0, lifeHistoryPageSize).forEach((item) => list.appendChild(createLifeHistoryRow(item)));
    }
  }

  // ==========================================
  // 6. HABITS TRACKER (STEALTH & BINARY HABITS)
  // ==========================================
  function setupStealthModeUI() {
    const tabHabits = document.getElementById("tab-habits");
    const tabSpiritual = document.getElementById("tab-spiritual");
    const btnToggle = document.getElementById("btnToggleStealth");

    function applyStealthState() {
      renderUserIdentity();
      document.body.classList.toggle("stealth-active", isStealthMode);
      tabHabits?.classList.toggle("stealth-active", isStealthMode);
      tabSpiritual?.classList.toggle("stealth-active", isStealthMode);
      btnToggle?.classList.toggle("active", isStealthMode);
      btnToggle?.setAttribute("aria-pressed", String(isStealthMode));
    }

    applyStealthState();

    if (stealthUiBound) return;
    stealthUiBound = true;

    btnToggle?.addEventListener("click", () => {
      isStealthMode = !isStealthMode;
      localStorage.setItem("notionyar_stealth", isStealthMode);
      applyStealthState();
      haptic("medium");
      showToast(isStealthMode ? "حالت مخفی فعال شد" : "حالت مخفی غیرفعال شد", "info");

      // Reload habits, analytics, and spiritual day to reflect state
      loadHabitsForDate(currentHabitDateIso);
      loadHabitsAnalytics();
      loadSpiritualDay(currentSpiritualDateIso);
    });


    // Interactive Click-to-Reveal in Stealth Mode
    document.addEventListener("click", (e) => {
      if (!isStealthMode) return;
      const target = e.target.closest(".stealth-blur-target, .timeline-item, .life-tile, .mode-chip, .grat-item-row, .streak-value, .card-title, .section-subtitle, .analytics-section-title, .habit-cat-title, .journal-block-title, .btn-sp-magic-bulk, .btn-sp-range-bulk, .btn-sp-reset, .btn-prayer-state, .badge-ada, .badge-qaza, .badge-pending, .selected-date-badge, .sp-stat-card, .progress-hero-container, .habit-inline-detail-box");
      if (target && !e.target.closest(".btn-item-delete, button.btn-item-delete")) {
        target.classList.toggle("revealed");
        haptic("light");
      }
    });

  }

  document.getElementById("journalDate").addEventListener("click", () => openPersianDatePicker("habits"));
  let habitRequestId = 0;
  async function loadHabitsForDate(dateIso) {
    if (dateIso !== currentHabitDateIso) return;
    const requestId = ++habitRequestId;
    const container = document.getElementById("habitsGroupedContainer");
    const dayLabel = formatIsoToJalaliWithWeekday(dateIso);
    document.querySelector("#journalDate span").textContent = dayLabel;
    document.getElementById("habitManagementDate").textContent = dayLabel;
    const journal = document.getElementById("journalStatus");
    if (dataCache.habits.has(dateIso)) {
      habitDayData = dataCache.habits.get(dateIso);
      renderHabitDay(habitDayData);
      return;
    }
    habitDayData = null;
    journal.hidden = false;
    journal.textContent = "در حال دریافت دفترچه…";
    document.getElementById("btnBulkComplete").disabled = true;
    container.innerHTML = '<div class="loading-state">در حال دریافت عادت‌ها…</div>';
    document.getElementById("habitPercent").textContent = "—";
    document.getElementById("habitCountDisplay").textContent = "—";
    document.getElementById("habitCheerleader").textContent = "در حال دریافت…";
    document.getElementById("habitProgressFill").style.width = "0%";

    try {
      const res = await fetch(`/api/habits/day?date_iso=${dateIso}`, { headers: getHeaders() });
      if (!res.ok) throw await loadResponseError(res, "خطا در دریافت اطلاعات عادات");

      let day = await res.json();
      if (requestId !== habitRequestId) return;

      // Check for daily auto-apply preset on today
      const todayIso = getDateFromOffset(0);
      const autoPresetId = localStorage.getItem("notionyar_auto_apply_preset_id");
      const lastAutoDate = localStorage.getItem("notionyar_last_auto_applied_date");

      if (dateIso === todayIso && autoPresetId && lastAutoDate !== todayIso && day?.page_id && (day.completed_count === 0)) {
        const customPresets = getCustomPresets();
        const autoPreset = customPresets.find((p) => p.id === autoPresetId);
        if (autoPreset && autoPreset.habits && Object.keys(autoPreset.habits).length > 0) {
          try {
            const response = await fetch("/api/habits/batch-update", {
              method: "POST",
              headers: getHeaders(),
              body: JSON.stringify({
                page_id: day.page_id,
                updates: autoPreset.habits
              })
            });
            if (!response.ok) throw await loadResponseError(response, "اعمال قالب عادات انجام نشد");
            const queued = response.headers.get("X-Offline-Queued") === "1";
            localStorage.setItem("notionyar_last_auto_applied_date", todayIso);
            showToast(queued ? `قالب «${autoPreset.title}» در صف همگام‌سازی است` : `⭐ قالب خودکار «${autoPreset.title}» برای امروز اعمال شد`, queued ? "warning" : "success");
            if (!queued) {
              const refreshedRes = await fetch(`/api/habits/day?date_iso=${dateIso}`, { headers: getHeaders() });
              if (refreshedRes.ok) day = await refreshedRes.json();
            }
          } catch (e) {
            console.error("Auto apply preset error:", e);
            showToast(e.message || "اعمال قالب عادات انجام نشد", "error", 8000);
          }
        }
      }

      if (requestId !== habitRequestId) return;
      habitDayData = day;
      dataCache.habits.set(dateIso, day);
      renderHabitDay(day);
    } catch (err) {
      if (requestId !== habitRequestId) return;
      renderRetryState(journal, "دریافت دفترچه ممکن نشد", () => loadHabitsForDate(dateIso));
      renderRetryState(container, loadRequestError(err, "دریافت عادت‌ها ممکن نشد"), () => loadHabitsForDate(dateIso));
    }
  }

  function renderHabitProgress(habitDayData) {
      document.getElementById("habitPercent").textContent = `${toPersianDigits(habitDayData.progress_percent)}٪`;
      document.getElementById("habitCountDisplay").textContent = `${toPersianDigits(habitDayData.completed_count)} از ${toPersianDigits(habitDayData.total_habits)}`;
      document.getElementById("habitCheerleader").textContent = "پیشرفت روز";
      const fillPct = `${habitDayData.progress_percent}%`;
      document.getElementById("habitProgressFill").style.width = fillPct;
      document.querySelector(".progress-ring-box")?.style.setProperty("--p-fill", fillPct);
  }

  function renderHabitDay(habitDayData) {
      document.getElementById("journalStatus").hidden = true;
      document.getElementById("btnBulkComplete").disabled = false;
      renderHabitProgress(habitDayData);
      const bookInput = document.getElementById("habitBook");
      if (bookInput) bookInput.value = habitDayData.book_detail || "";
      const quranInput = document.getElementById("habitQuran");
      if (quranInput) quranInput.value = habitDayData.quran_detail || "";
      const notesInput = document.getElementById("habitNotes");
      if (notesInput) notesInput.value = habitDayData.notes || "";
      initGratitudeItems(habitDayData);
      renderGroupedHabits(habitDayData.categories);
      autoExpandTextareas();
  }

  // Render Habits with Binary Check (Item 2) and Stealth Mode (Items 8, 11)
  function renderGroupedHabits(categories) {
    const container = document.getElementById("habitsGroupedContainer");
    container.innerHTML = "";

    Object.values(categories).forEach((cat) => {
      if (!cat.habits || cat.habits.length === 0) return;

      const groupDiv = document.createElement("div");
      groupDiv.className = "habit-cat-group";

      const title = document.createElement("div");
      title.className = "habit-cat-title";
      title.innerHTML = `<span>${cat.emoji}</span> <span>${cat.title}</span>`;
      groupDiv.appendChild(title);

      cat.habits.forEach((h) => {
        const card = document.createElement("div");
        const isDone = h.is_done;
        let cardStatusClass = isDone ? "done" : "";
        if (h.status === "2-🏃‍♂️ نیمه‌کامل" || h.status === "3-🐢 سبک") cardStatusClass = "partial";
        if (h.status === "فریز") cardStatusClass = "frozen";

        card.className = `habit-card ${cardStatusClass} stealth-blur-target`;

        const codeTag = `[${h.code || "HBT"}]`;

        // Item 2: Binary habit check (مرتب کردن تخت و سلام)
        const isBinary = h.is_binary || h.key === "mb" || h.key === "sl";

        let levelBtnText = "انتخاب کیفیت";
        if (isBinary) {
          levelBtnText = isDone ? "انجام شد ✓" : "ثبت انجام";
        } else if (h.status) {
          levelBtnText = h.status.replace(/^[0-9]-/, "");
        }

        // Stealth level mask
        const stealthLevelText = isDone ? "[OK]" : "[--]";

        card.innerHTML = `
          <button type="button" class="habit-check-circle" aria-label="${isDone ? "لغو انجام" : "ثبت انجام"} ${escapeReportText(h.name)}" aria-pressed="${Boolean(isDone)}"><span aria-hidden="true">${isDone ? "✓" : ""}</span></button>
          <div class="habit-info">
            <div class="habit-name-row">
              <span class="habit-emoji">${h.emoji}</span>
              <span class="habit-title">
                <span class="habit-title-normal">${h.name}</span>
                <span class="habit-title-code">${codeTag}</span>
              </span>
            </div>
          </div>
          <div class="habit-actions-inline">
            <button type="button" class="btn-habit-level ${isDone ? "active" : ""}" aria-label="کیفیت ${escapeReportText(h.name)}: ${escapeReportText(levelBtnText)}">
              <span class="habit-title-normal">${levelBtnText}</span>
              <span class="habit-title-code">${stealthLevelText}</span>
            </button>
          </div>
        `;

        // Tap on checkmark
        card.querySelector(".habit-check-circle").addEventListener("click", (e) => {
          e.stopPropagation();
          haptic("light");
          const nextVal = isDone ? null : "1-💪 کامل";
          setHabitStatus(h, nextVal);
        });

        // Tap on level button
        card.querySelector(".btn-habit-level").addEventListener("click", (e) => {
          e.stopPropagation();
          openHabitLevelModal(h);
        });

        // Inline input box for Quran reading (rq)
        if (h.key === "rq") {
          const detailBox = document.createElement("div");
          detailBox.className = "habit-inline-detail-box";
          const currentVal = habitDayData?.quran_detail || "";
          detailBox.innerHTML = `
            <input type="text" class="habit-inline-input" placeholder="نام سوره، صفحه یا آیات" value="${escapeReportText(currentVal)}">
            <button type="button" class="btn-inline-save">ذخیره</button>
          `;

          const inputEl = detailBox.querySelector(".habit-inline-input");
          const saveBtn = detailBox.querySelector(".btn-inline-save");

          saveBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            const textVal = inputEl.value.trim();
            if (!habitDayData?.page_id) return;
            const day = habitDayData;
            haptic("medium");
            saveBtn.disabled = true;
            saveBtn.textContent = "⏳...";

            try {
              const res = await fetch("/api/habits/update-text", {
                method: "POST",
                headers: getHeaders(),
                body: JSON.stringify({
                  page_id: habitDayData.page_id,
                  field: "quran",
                  text: textVal,
                  date_iso: currentHabitDateIso
                })
              });
              if (!res.ok) throw new Error("خطا در ذخیره تلاوت قرآن");
              showToast("جزئیات تلاوت ذخیره شد", "success");

              invalidateDataCache("habits");
              if (habitDayData !== day) return;
              day.quran_detail = textVal;
              const globalQuranInput = document.getElementById("habitQuran");
              if (globalQuranInput) globalQuranInput.value = textVal;

              await loadHabitsForDate(currentHabitDateIso);
            } catch (err) {
              showToast(err.message, "error");
            } finally {
              saveBtn.disabled = false;
              saveBtn.textContent = "ذخیره";
            }
          });

          card.appendChild(detailBox);
        }

        // Inline input box for Book reading (rb)
        if (h.key === "rb") {
          const detailBox = document.createElement("div");
          detailBox.className = "habit-inline-detail-box";
          const currentVal = habitDayData?.book_detail || "";
          detailBox.innerHTML = `
            <input type="text" class="habit-inline-input" placeholder="نام کتاب، فصل یا صفحه‌ها" value="${escapeReportText(currentVal)}">
            <button type="button" class="btn-inline-save">ذخیره</button>
          `;

          const inputEl = detailBox.querySelector(".habit-inline-input");
          const saveBtn = detailBox.querySelector(".btn-inline-save");

          saveBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            const textVal = inputEl.value.trim();
            if (!habitDayData?.page_id) return;
            const day = habitDayData;
            haptic("medium");
            saveBtn.disabled = true;
            saveBtn.textContent = "⏳...";

            try {
              const res = await fetch("/api/habits/update-text", {
                method: "POST",
                headers: getHeaders(),
                body: JSON.stringify({
                  page_id: habitDayData.page_id,
                  field: "book",
                  text: textVal,
                  date_iso: currentHabitDateIso
                })
              });
              if (!res.ok) throw new Error("خطا در ذخیره مطالعه کتاب");
              showToast("جزئیات مطالعه کتاب ذخیره شد! 📚", "success");
              invalidateDataCache("habits");

              if (habitDayData !== day) return;
              day.book_detail = textVal;
              const globalBookInput = document.getElementById("habitBook");
              if (globalBookInput) globalBookInput.value = textVal;

              await loadHabitsForDate(currentHabitDateIso);
            } catch (err) {
              showToast(err.message, "error");
            } finally {
              saveBtn.disabled = false;
              saveBtn.textContent = "ذخیره";
            }
          });

          card.appendChild(detailBox);
        }

        if (h.key === "rq" || h.key === "rb") {
          card.classList.add("has-details");
          const toggle = document.createElement("button");
          toggle.type = "button";
          toggle.className = "habit-detail-toggle";
          toggle.setAttribute("aria-expanded", "false");
          toggle.setAttribute("aria-label", `جزئیات ${h.name}`);
          toggle.title = "جزئیات";
          toggle.innerHTML = '<i data-lucide="notebook-pen"></i><span>جزئیات</span><i data-lucide="chevron-down"></i>';
          const detailBox = card.querySelector(".habit-inline-detail-box");
          detailBox.id = `habit-detail-${h.key}`;
          toggle.setAttribute("aria-controls", detailBox.id);
          detailBox.querySelector("input").setAttribute("aria-label", `جزئیات ${h.name}`);
          const actions = card.querySelector(".habit-actions-inline");
          if (actions) actions.appendChild(toggle);
          else card.insertBefore(toggle, detailBox);

          const toggleDetails = () => {
            const isOpen = card.classList.toggle("details-open");
            toggle.setAttribute("aria-expanded", String(isOpen));
            haptic("light");
          };
          toggle.addEventListener("click", (event) => {
            event.stopPropagation();
            toggleDetails();
          });
          card.addEventListener("click", (event) => {
            if (event.target.closest("button, input")) return;
            toggleDetails();
          });
        }

        groupDiv.appendChild(card);
      });


      container.appendChild(groupDiv);
    });
  }

  function refreshHabitProgress(day, dateIso) {
    const habits = Object.values(day.categories).flatMap((cat) => cat.habits || []);
    day.completed_count = habits.filter((h) => h.is_done).length;
    day.total_habits = habits.length;
    day.progress_percent = habits.length ? Math.round(day.completed_count * 100 / habits.length) : 0;
    if (day === habitDayData) {
      renderHabitProgress(day);
      renderGroupedHabits(day.categories);
    }
    dataCache.habits.set(dateIso, day);
    persistOfflineJson(`/api/habits/day?date_iso=${encodeURIComponent(dateIso)}`, day);
  }

  async function setHabitStatus(habitObj, selectVal) {
    if (!habitDayData?.page_id) {
      showToast("خطا در یافتن روز انتخابی", "error");
      return;
    }

    const day = habitDayData;
    const dateIso = currentHabitDateIso;
    const prevStatus = habitObj.status;
    const prevIsDone = habitObj.is_done;
    habitObj.status = selectVal;
    habitObj.is_done = ["1-💪 کامل", "2-🏃‍♂️ نیمه‌کامل", "3-🐢 سبک"].includes(selectVal);
    refreshHabitProgress(day, dateIso);

    try {
      const res = await fetch("/api/habits/update-status", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          page_id: day.page_id,
          habit_prop: habitObj.prop,
          select_val: selectVal,
        }),
      });

      if (!res.ok) throw new Error();
    } catch (e) {
      // A newer edit or a reload can supersede this request while the user switches days.
      if (habitObj.status !== selectVal || dataCache.habits.get(dateIso) !== day) return;
      habitObj.status = prevStatus;
      habitObj.is_done = prevIsDone;
      refreshHabitProgress(day, dateIso);
      showToast("خطا در همگام‌سازی با نوشن", "error");
    }
  }

  // Bulk Complete Button
  document.getElementById("btnBulkComplete")?.addEventListener("click", async () => {
    if (!habitDayData?.page_id) return;
    if (!await askAction("تکمیل روز", `همهٔ عادت‌های ${formatIsoToJalaliDisplay(currentHabitDateIso)} کامل ثبت شوند؟`, "تکمیل همه")) return;

    haptic("medium");
    showToast("در حال تکمیل تمام عادات...", "info");

    try {
      const res = await fetch("/api/habits/bulk-complete", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ page_id: habitDayData.page_id }),
      });
      if (!res.ok) throw new Error();
      showToast("تبریک! تمام عادات ثبت شدند 🚀", "success");
      invalidateDataCache("habits", "habitAnalytics");
      loadHabitsForDate(currentHabitDateIso);
    } catch (e) {
      showToast("خطا در تکمیل خودکار عادات", "error");
    }
  });

  // Modal Level Selector with Binary Support (Item 2)
  function openHabitLevelModal(habitObj) {
    const modal = document.getElementById("habitLevelModal");
    const title = document.getElementById("modalHabitTitle");
    const body = document.getElementById("modalLevelOptions");

    title.textContent = habitObj.name;
    body.innerHTML = "";

    const isBinary = habitObj.is_binary || habitObj.key === "mb" || habitObj.key === "sl";

    const options = isBinary
      ? [
          { key: "1-💪 کامل", label: "💪 کامل", desc: habitObj.levels?.v1 || "انجام با بالاترین کیفیت" },
          { key: "4-❌ با دلیل", label: "❌ عدم انجام با دلیل", desc: "ثبت با عذر موجه" },
          { key: "5-⛔ بدون دلیل", label: "⛔ عدم انجام بدون دلیل", desc: "انجام نشد" },
          { key: null, label: "⚪ پاک کردن وضعیت", desc: "حذف ثبت این روز" },
        ]
      : [
          { key: "1-💪 کامل", label: "💪 کامل", desc: habitObj.levels?.v1 || "انجام با بالاترین کیفیت" },
          { key: "2-🏃‍♂️ نیمه‌کامل", label: "🏃‍♂️ نیمه‌کامل", desc: habitObj.levels?.v2 || "کیفیت استاندارد" },
          { key: "3-🐢 سبک", label: "🐢 سبک", desc: habitObj.levels?.v3 || "حداقل اجرای ممکن" },
          { key: "4-❌ با دلیل", label: "❌ عدم انجام با دلیل", desc: "ثبت با عذر موجه" },
          { key: "5-⛔ بدون دلیل", label: "⛔ عدم انجام بدون دلیل", desc: "انجام نشد" },
          { key: null, label: "⚪ پاک کردن وضعیت", desc: "حذف ثبت این روز" },
        ];

    options.forEach((opt) => {
      const btn = document.createElement("button");
      btn.className = "modal-option-btn";
      btn.type = "button";
      const selected = (habitObj.status || null) === opt.key;
      btn.setAttribute("aria-pressed", String(selected));
      btn.innerHTML = `<span><strong>${opt.label}</strong><small>${escapeReportText(opt.desc)}</small></span>
        <i data-lucide="${selected ? "circle-check" : "circle"}" aria-hidden="true"></i>`;
      btn.addEventListener("click", () => {
        modal.close();
        haptic("light");
        setHabitStatus(habitObj, opt.key);
      });
      body.appendChild(btn);
    });

    modal.showModal();
  }

  // ==========================================
  // 7. HABIT PRESETS & BUILDER
  // ==========================================
  const ALL_HABIT_ITEMS = [
    { key: "bt", prop: "Brush Teeth", fa: "مسواک", emoji: "🪥", is_binary: false },
    { key: "fr", prop: "Face Routine", fa: "روتین پوستی", emoji: "🧖", is_binary: false },
    { key: "mb", prop: "Make the Bed", fa: "مرتب‌کردن تخت", emoji: "🛏️", is_binary: true },
    { key: "ex", prop: "Exercise", fa: "ورزش", emoji: "🏃", is_binary: false },
    { key: "md", prop: "Meditation", fa: "مدیتیشن", emoji: "🧘", is_binary: false },
    { key: "gr", prop: "Gratitude", fa: "شکرگزاری", emoji: "🌸", is_binary: false },
    { key: "rb", prop: "Read Book", fa: "کتاب‌خوانی", emoji: "📚", is_binary: false },
    { key: "rq", prop: "Read Holy Quran", fa: "تلاوت قرآن", emoji: "📖", is_binary: false },
    { key: "sl", prop: "Salam", fa: "سلام", emoji: "🕊️", is_binary: true },
    { key: "es", prop: "Esteghfar", fa: "استغفار", emoji: "📿", is_binary: false },
    { key: "ps", prop: "Pray After Salah", fa: "تعقیبات نماز", emoji: "🤲", is_binary: false },
    { key: "bp", prop: "Bedtime Prayer", fa: "دعای قبل خواب", emoji: "🌙", is_binary: false },
    { key: "sg", prop: "Spritual Gift", fa: "هدیه معنوی", emoji: "🎁", is_binary: false }
  ];

  const DEFAULT_PRESETS = [];

  function getCustomPresets() {
    try {
      const saved = localStorage.getItem("notionyar_habit_presets");
      return saved ? JSON.parse(saved) : [];
    } catch (e) {
      return [];
    }
  }

  function saveCustomPresets(list) {
    try {
      localStorage.setItem("notionyar_habit_presets", JSON.stringify(list));
    } catch (e) {}
  }

  const presetModal = document.getElementById("presetModal");
  let editingPresetId = null;
  let builderHabitsState = {};

  function showPresetView(view) {
    const listView = document.getElementById("presetViewList");
    const builderView = document.getElementById("presetViewBuilder");
    const modalTitle = document.getElementById("presetModalTitle");

    presetModal.querySelector(".modal-body").scrollTop = 0;
    if (view === "builder") {
      if (listView) listView.style.display = "none";
      if (builderView) builderView.style.display = "block";
      if (modalTitle) modalTitle.textContent = editingPresetId ? "ویرایش قالب" : "ساخت قالب جدید";
    } else {
      if (builderView) builderView.style.display = "none";
      if (listView) listView.style.display = "block";
      if (modalTitle) modalTitle.textContent = "قالب‌های ثبت عادت";
    }
  }

  function openPresetBuilder(presetToEdit = null) {
    editingPresetId = presetToEdit?.id || null;
    builderHabitsState = presetToEdit?.habits ? { ...presetToEdit.habits } : {};

    const titleInput = document.getElementById("builderPresetTitle");
    if (titleInput) {
      titleInput.value = presetToEdit ? presetToEdit.title.replace(/^✨\s*/, "") : "";
    }

    renderPresetBuilderHabits();
    showPresetView("builder");
    titleInput?.focus({ preventScroll: true });
    haptic("light");
  }

  function renderPresetBuilderHabits() {
    const list = document.getElementById("presetBuilderHabitsList");
    if (!list) return;
    list.innerHTML = "";

    ALL_HABIT_ITEMS.forEach((h) => {
      const row = document.createElement("div");
      row.className = "preset-builder-habit-row";

      const label = document.createElement("label");
      label.className = "preset-builder-habit-name";
      label.htmlFor = `preset-status-${h.key}`;
      label.textContent = h.fa;
      const select = document.createElement("select");
      select.id = label.htmlFor;
      const values = [
        ["", "بدون تغییر"], ["1-💪 کامل", "کامل"],
        ...(!h.is_binary ? [["2-🏃‍♂️ نیمه‌کامل", "نیمه‌کامل"], ["3-🐢 سبک", "سبک"]] : []),
        ["4-❌ با دلیل", "با دلیل"], ["5-⛔ بدون دلیل", "بدون دلیل"],
      ];
      const current = builderHabitsState[h.prop] || "";
      if (!values.some(([value]) => value === current)) values.push([current, current]);
      values.forEach(([value, name]) => select.add(new Option(name, value)));
      select.value = current;
      select.addEventListener("change", () => {
        if (select.value) builderHabitsState[h.prop] = select.value;
        else delete builderHabitsState[h.prop];
        haptic("light");
      });
      row.append(label, select);
      list.appendChild(row);
    });
  }

  document.getElementById("btnOpenPresetsModal")?.addEventListener("click", () => {
    showPresetView("list");
    renderPresetsList();
    presetModal.showModal();
    haptic("light");
  });

  document.getElementById("btnOpenNewPresetBuilder")?.addEventListener("click", () => {
    openPresetBuilder(null);
  });

  document.getElementById("btnCancelPresetBuilder")?.addEventListener("click", () => {
    showPresetView("list");
    haptic("light");
  });

  document.getElementById("btnSavePresetFromBuilder")?.addEventListener("click", () => {
    const title = document.getElementById("builderPresetTitle")?.value.trim();
    if (!title) {
      showToast("لطفاً نام قالب را وارد کنید", "error");
      return;
    }

    const cleanHabits = {};
    let count = 0;
    Object.entries(builderHabitsState).forEach(([prop, val]) => {
      if (val) {
        cleanHabits[prop] = val;
        count++;
      }
    });

    if (count === 0) {
      showToast("حداقل وضعیت یک عادت را در این قالب تعیین کنید", "error");
      return;
    }

    const custom = getCustomPresets();
    if (editingPresetId) {
      const idx = custom.findIndex((p) => p.id === editingPresetId);
      if (idx !== -1) {
        custom[idx].title = "✨ " + title;
        custom[idx].desc = `${toPersianDigits(count)} عادت تعیین‌شده`;
        custom[idx].habits = cleanHabits;
      }
    } else {
      custom.push({
        id: "preset_" + Date.now(),
        title: "✨ " + title,
        desc: `${toPersianDigits(count)} عادت تعیین‌شده`,
        is_default: false,
        habits: cleanHabits
      });
    }

    saveCustomPresets(custom);
    haptic("success");
    showToast(editingPresetId ? "قالب با موفقیت ویرایش شد!" : "قالب سفارشی جدید ذخیره شد!", "success");
    showPresetView("list");
    renderPresetsList();
  });

  function renderPresetsList() {
    const listEl = document.getElementById("presetsList");
    if (!listEl) return;

    const custom = getCustomPresets();
    const allPresets = [...custom];
    const autoPresetId = localStorage.getItem("notionyar_auto_apply_preset_id") || null;

    listEl.innerHTML = "";
    if (allPresets.length === 0) {
      listEl.innerHTML = '<div class="loading-state">هنوز قالبی نساخته‌ای.</div>';
      return;
    }

    allPresets.forEach((p) => {
      const isAuto = p.id === autoPresetId;
      const card = document.createElement("div");
      card.className = "preset-card";
      card.innerHTML = `
        <div class="preset-info">
          <strong class="preset-title">${escapeReportText(p.title.replace(/^✨\s*/, ""))}</strong>
          <span class="preset-sub">${escapeReportText(p.desc || toPersianDigits(Object.keys(p.habits || {}).length) + " عادت")}</span>
        </div>
        <div class="preset-actions">
          <button type="button" class="btn-apply-preset">اجرا</button>
          <button type="button" class="btn-preset-auto" aria-pressed="${isAuto}" title="اجرای خودکار روزانه">
            <i data-lucide="${isAuto ? "circle-check" : "circle"}"></i>خودکار
          </button>
          <button type="button" class="btn-preset-edit" aria-label="ویرایش قالب"><i data-lucide="pencil"></i></button>
          <button type="button" class="btn-preset-del" aria-label="حذف قالب"><i data-lucide="trash-2"></i></button>
        </div>
      `;

      // Auto-apply daily preset toggle
      card.querySelector(".btn-preset-auto")?.addEventListener("click", () => {
        haptic("light");
        if (isAuto) {
          localStorage.removeItem("notionyar_auto_apply_preset_id");
          showToast(`اجرای خودکار برای قالب «${p.title}» غیرفعال شد`, "info");
        } else {
          localStorage.setItem("notionyar_auto_apply_preset_id", p.id);
          showToast(`قالب «${p.title}» برای اجرای خودکار روزانه تنظیم شد ⭐`, "success");
        }
        renderPresetsList();
      });


      // Apply Preset
      card.querySelector(".btn-apply-preset").addEventListener("click", async () => {
        if (!habitDayData?.page_id) {
          showToast("ابتدا روز را در تب عادات انتخاب کنید", "error");
          return;
        }

        haptic("medium");
        presetModal.close();
        showToast(`در حال اعمال قالب «${p.title}»…`, "info");

        try {
          const res = await fetch("/api/habits/batch-update", {
            method: "POST",
            headers: getHeaders(),
            body: JSON.stringify({
              page_id: habitDayData.page_id,
              updates: p.habits
            }),
          });

          if (!res.ok) throw new Error();
          showToast(`قالب «${p.title}» با موفقیت ثبت شد 🎉`, "success");
          loadHabitsForDate(currentHabitDateIso);
        } catch (e) {
          showToast("خطا در اعمال قالب عادات", "error");
        }
      });

      // Edit Custom Preset
      card.querySelector(".btn-preset-edit")?.addEventListener("click", () => {
        openPresetBuilder(p);
      });

      // Delete Custom Preset
      card.querySelector(".btn-preset-del")?.addEventListener("click", async () => {
        if (!await askAction("حذف قالب", `قالب «${p.title}» حذف شود؟`, "حذف", { danger: true })) return;
        const updated = custom.filter((item) => item.id !== p.id);
        saveCustomPresets(updated);
        if (isAuto) localStorage.removeItem("notionyar_auto_apply_preset_id");
        renderPresetsList();
        haptic("warning");
      });

      listEl.appendChild(card);
    });
  }

  // Save Current Habits as Preset
  document.getElementById("btnSaveCurrentAsPreset")?.addEventListener("click", () => {
    if (!habitDayData?.categories) return;

    const currentHabits = {};
    let count = 0;
    Object.values(habitDayData.categories).forEach((cat) => {
      (cat.habits || []).forEach((h) => {
        if (h.status) {
          currentHabits[h.prop] = h.status;
          count++;
        }
      });
    });

    if (count === 0) {
      showToast("برای این روز هنوز عادتی ثبت نشده است.", "error");
      return;
    }

    openPresetBuilder({ title: "قالب من", habits: currentHabits });
  });

  // ==========================================
  // 8. HABIT ANALYTICS & STREAKS (PERSIAN WEEKDAYS)
  // ==========================================
  async function loadHabitsAnalytics(period = currentHabitAnalyticsPeriod) {
    currentHabitAnalyticsPeriod = period;
    const rangeKey = period === "custom" ? `${customHabitAnalyticsStartDate || ""}_${customHabitAnalyticsEndDate || ""}` : "";
    const cacheKey = `${period}:${rangeKey}`;
    if (dataCache.habitAnalytics.has(cacheKey)) {
      renderHabitAnalytics(dataCache.habitAnalytics.get(cacheKey));
      return;
    }
    try {
      const query = new URLSearchParams({ period });
      if (period === "custom" && customHabitAnalyticsStartDate && customHabitAnalyticsEndDate) {
        query.set("start_date", customHabitAnalyticsStartDate);
        query.set("end_date", customHabitAnalyticsEndDate);
      }
      const res = await fetch(`/api/habits/analytics?${query.toString()}`, { headers: getHeaders() });
      if (!res.ok) return;
      const data = await res.json();
      dataCache.habitAnalytics.set(cacheKey, data);
      renderHabitAnalytics(data);
    } catch (e) {
      console.error(e);
    }
  }

  function renderHabitAnalytics(data) {

      const streaks = data.streaks || {};
      const matrix = data.matrix || {};
      const periodLabel = matrix.period_label || "بازه انتخابی";
      const rankingTitle = document.getElementById("habitRankingTitle");
      const matrixTitle = document.getElementById("habitMatrixTitle");
      if (rankingTitle) rankingTitle.textContent = `درصد انجام عادت‌ها در ${periodLabel}`;
      if (matrixTitle) matrixTitle.textContent = `جدول مداومت در ${periodLabel}`;

      document.getElementById("overallCurrentStreak").textContent = `${toPersianDigits(streaks.overall?.current || 0)} روز`;
      document.getElementById("overallBestStreak").textContent = `${toPersianDigits(streaks.overall?.best || 0)} روز`;

      // Render Rankings
      const rankList = document.getElementById("habitRankingsList");
      rankList.innerHTML = "";
      (matrix.habit_rankings || []).forEach((item) => {
        const div = document.createElement("div");
        div.className = "ranking-item stealth-blur-target";
        div.innerHTML = `
          <div>
            <span style="font-weight:700;">
              <span class="ranking-name-normal">${item.info?.emoji || "🎯"} ${item.info?.fa || item.key}</span>
              <span class="ranking-name-code">[${item.info?.code || item.key.toUpperCase()}]</span>
            </span>
            <div class="ranking-bar-box">
              <div class="ranking-bar-fill" style="width:${Math.round(item.pct)}%;"></div>
            </div>
          </div>
          <span class="ranking-value">${toPersianDigits(Math.round(item.pct))}٪</span>
        `;
        rankList.appendChild(div);
      });

      // Render 7-day consistency Heatmap with 100% Persian weekdays (Item 9)
      const heatmapContainer = document.getElementById("habitHeatmapContainer");
      if (matrix.daily_timeline && matrix.daily_timeline.length > 0) {
        const daysCount = matrix.daily_timeline.length;
        let tableHtml = `<table class="heatmap-table" style="--matrix-days:${daysCount};min-width:${Math.max(460, 112 + daysCount * 46)}px"><thead><tr><th>عادت</th>`;
        matrix.daily_timeline.forEach((day) => {
          let weekdayStr = day.weekday || "";
          if (EN_TO_FA_WEEKDAYS[weekdayStr]) weekdayStr = EN_TO_FA_WEEKDAYS[weekdayStr];
          const jDateStr = day.jalali_str ? toPersianDigits(day.jalali_str.split("/").slice(1).join("/")) : "";
          tableHtml += `
            <th title="${weekdayStr}">
              <div style="font-size:10px; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${weekdayStr}</div>
              <div style="font-size:9px; color:var(--hint-color); font-weight:normal; white-space:nowrap;">${jDateStr}</div>
            </th>`;
        });
        tableHtml += "</tr></thead><tbody>";

        (matrix.habit_rankings || []).forEach((item) => {
          const normalLabel = `${item.info?.emoji || ""} ${item.info?.fa || item.key}`;
          const codeLabel = `[${item.info?.code || item.key.toUpperCase()}]`;

          tableHtml += `<tr><td style="text-align:right; font-weight:600;">
            <span class="ranking-name-normal">${normalLabel}</span>
            <span class="ranking-name-code">${codeLabel}</span>
          </td>`;

          matrix.daily_timeline.forEach((day) => {
            const hStatus = day.habits?.[item.key];
            let cellClass = "none";
            let cellLabel = "ثبت‌نشده";
            if (hStatus === "1-💪 کامل") cellClass = "done";
            else if (hStatus === "2-🏃‍♂️ نیمه‌کامل" || hStatus === "3-🐢 سبک") cellClass = "partial";
            else if (hStatus === "4-❌ با دلیل") cellClass = "reason";
            else if (hStatus === "5-⛔ بدون دلیل") cellClass = "missed";
            else if (day.is_frozen) cellClass = "frozen";
            if (hStatus) cellLabel = hStatus.replace(/^[0-9]-/, "");
            else if (day.is_frozen) cellLabel = "روز فریز";
            tableHtml += `<td><div class="heatmap-cell ${cellClass}" title="${escapeReportText(item.info?.fa || item.key)}، ${escapeReportText(day.weekday || "")} ${escapeReportText(day.jalali_str || "")}: ${escapeReportText(cellLabel)}"></div></td>`;
          });
          tableHtml += "</tr>";
        });

        tableHtml += "</tbody></table>";
        heatmapContainer.innerHTML = tableHtml;
      }
  }

  document.querySelectorAll("[data-habit-analytics-period]").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll("[data-habit-analytics-period]").forEach((item) => item.classList.remove("active"));
      button.classList.add("active");
      const period = button.dataset.habitAnalyticsPeriod || "7d";
      const range = document.getElementById("habitAnalyticsCustomRange");
      if (range) range.hidden = period !== "custom";
      if (period !== "custom") loadHabitsAnalytics(period);
      else updateAnalyticsCustomRangeLabels("habit");
    });
  });

  // Freeze Day Action
  const freezeModal = document.getElementById("freezeModal");
  document.getElementById("btnActionFreeze")?.addEventListener("click", () => {
    if (!habitDayData?.page_id) {
      showToast("ابتدا روز را در تب عادات انتخاب کنید", "error");
      return;
    }
    freezeModal.showModal();
    haptic("light");
  });

  document.querySelectorAll("#freezeReasonOptions .modal-option-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const reason = btn.getAttribute("data-reason") || "استراحت و ریکاوری";
      freezeModal.close();
      haptic("medium");
      showToast("در حال ثبت روز فریز...", "info");

      try {
        const res = await fetch("/api/habits/freeze-day", {
          method: "POST",
          headers: getHeaders(),
          body: JSON.stringify({
            page_id: habitDayData.page_id,
            reason: reason,
          }),
        });

        if (!res.ok) throw new Error();
        showToast("روز فریز با موفقیت ثبت شد ❄️", "success");
        invalidateDataCache("habits", "habitAnalytics");
        loadHabitsForDate(currentHabitDateIso);
        loadHabitsAnalytics();
      } catch (e) {
        showToast("خطا در ثبت روز فریز", "error");
      }
    });
  });

  // Reset Day Action
  document.getElementById("btnActionReset")?.addEventListener("click", async () => {
    if (!habitDayData?.page_id) return;
    if (!await askAction("پاک کردن عادت‌ها", `ثبت همهٔ عادت‌های ${formatIsoToJalaliDisplay(currentHabitDateIso)} پاک شود؟`, "پاک کردن", { danger: true })) return;

    haptic("warning");
    showToast("در حال پاکسازی عادات روز...", "info");

    try {
      const res = await fetch("/api/habits/reset-day", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ page_id: habitDayData.page_id }),
      });

      if (!res.ok) throw new Error();
      showToast("عادات روز انتخابی ریست شدند ⚪", "success");
      invalidateDataCache("habits", "habitAnalytics");
      loadHabitsForDate(currentHabitDateIso);
      loadHabitsAnalytics();
    } catch (e) {
      showToast("خطا در بازنشانی عادات", "error");
    }
  });

  // ==========================================
  // 9. GRATITUDE BUILDER & JOURNAL REFLECTIONS
  // ==========================================
  function initGratitudeItems(dayData) {
    if (dayData?.gratitude_items && dayData.gratitude_items.length > 0) {
      gratitudeItems = dayData.gratitude_items.map((it, idx) => ({
        id: Date.now() + idx,
        tag: it.tag || "سایر",
        text: it.text || "",
      }));
    } else if (dayData?.gratitude) {
      gratitudeItems = [];
      const lines = dayData.gratitude.split("\n");
      lines.forEach((line, idx) => {
        let clean = line.replace(/^[•\-\*\s]+/, "").trim();
        if (!clean || clean.includes("دفتر شکرگزاری") || clean.includes("━━━━━") || clean.startsWith("📅")) return;
        const tagMatch = clean.match(/^\[(.*?)\]\s*(.*)$/);
        if (tagMatch) {
          gratitudeItems.push({ id: Date.now() + idx, tag: tagMatch[1], text: tagMatch[2] });
        } else {
          gratitudeItems.push({ id: Date.now() + idx, tag: "سایر", text: clean });
        }
      });
    } else {
      gratitudeItems = [];
    }
    renderGratitudeList();
  }

  function renderGratitudeList() {
    const listEl = document.getElementById("gratitudeItemsList");
    if (!listEl) return;

    if (gratitudeItems.length === 0) {
      listEl.innerHTML = '<div class="loading-state">برای این روز هنوز موردی ثبت نشده است.</div>';
      return;
    }

    listEl.innerHTML = "";
    gratitudeItems.forEach((item) => {
      const row = document.createElement("div");
      row.className = "grat-item-row";
      row.innerHTML = `
        <span class="grat-item-tag">${escapeReportText(item.tag)}</span>
        <span class="grat-item-text">${escapeReportText(item.text)}</span>
        <div class="grat-item-actions">
          <button type="button" class="btn-grat-action btn-edit" aria-label="ویرایش شکرگزاری"><i data-lucide="pencil"></i></button>
          <button type="button" class="btn-grat-action btn-delete" aria-label="حذف شکرگزاری"><i data-lucide="trash-2"></i></button>
        </div>
      `;

      // Edit
      row.querySelector(".btn-edit").addEventListener("click", async () => {
        const newText = await askAction("ویرایش شکرگزاری", item.tag, "ذخیره", { initialValue: item.text });
        if (newText !== null && newText.trim() !== "") {
          item.text = newText.trim();
          renderGratitudeList();
          haptic("light");
        }
      });

      // Delete
      row.querySelector(".btn-delete").addEventListener("click", () => {
        gratitudeItems = gratitudeItems.filter((i) => i.id !== item.id);
        renderGratitudeList();
        haptic("light");
      });

      listEl.appendChild(row);
    });
  }

  const gratitudeDropdown = document.getElementById("gratitudeTagDropdown");
  const gratitudeTrigger = document.getElementById("gratitudeTagTrigger");
  const gratitudeMenu = document.getElementById("gratitudeTagMenu");
  const gratitudeHidden = document.getElementById("gratitudeTagFilter");
  const gratitudeSelected = document.getElementById("gratitudeTagSelected");
  gratitudeTrigger?.addEventListener("click", (event) => {
    event.stopPropagation();
    if (gratitudeDropdown.classList.contains("open")) closeDropdown(gratitudeDropdown);
    else openDropdown(gratitudeDropdown, gratitudeTrigger);
  });
  gratitudeMenu?.querySelectorAll(".custom-dropdown-item").forEach((item) => {
    item.addEventListener("click", (event) => {
      event.stopPropagation();
      currentGratitudeTag = item.dataset.value || "سایر";
      if (gratitudeHidden) gratitudeHidden.value = currentGratitudeTag;
      if (gratitudeSelected) gratitudeSelected.textContent = item.querySelector(".item-title")?.textContent || currentGratitudeTag;
      gratitudeMenu.querySelectorAll(".custom-dropdown-item").forEach((entry) => entry.classList.toggle("active", entry === item));
      closeDropdown(gratitudeDropdown);
      gratitudeTrigger?.setAttribute("aria-expanded", "false");
      haptic("light");
    });
  });
  document.addEventListener("click", (event) => {
    if (gratitudeDropdown && !gratitudeDropdown.contains(event.target)) {
      closeDropdown(gratitudeDropdown);
      gratitudeTrigger?.setAttribute("aria-expanded", "false");
    }
  });

  document.getElementById("btnAddGratitudeItem")?.addEventListener("click", () => {
    const input = document.getElementById("gratitudeItemInput");
    const val = input.value.trim();
    if (!val) {
      showToast("لطفاً متن شکرگزاری را وارد کنید", "error");
      return;
    }

    gratitudeItems.push({
      id: Date.now(),
      tag: currentGratitudeTag,
      text: val,
    });

    input.value = "";
    renderGratitudeList();
    haptic("light");
  });

  function cacheJournalDay(day, dateIso) {
    // Never replace a newer copy fetched while the write was in flight.
    const cached = dataCache.habits.get(dateIso);
    if (cached && cached !== day) return;
    if (dateIso === currentHabitDateIso && habitDayData !== day) return;
    dataCache.habits.set(dateIso, day);
    persistOfflineJson(`/api/habits/day?date_iso=${encodeURIComponent(dateIso)}`, day);
  }

  document.getElementById("btnSaveGratitudeJournal")?.addEventListener("click", async () => {
    if (!habitDayData?.page_id) {
      showToast("خطا در یافتن روز انتخابی", "error");
      return;
    }

    const btn = document.getElementById("btnSaveGratitudeJournal");
    const day = habitDayData;
    const dateIso = currentHabitDateIso;
    const items = gratitudeItems.map(({ tag, text }) => ({ tag, text }));
    btn.disabled = true;
    btn.querySelector("span").textContent = "در حال ذخیره…";
    haptic("medium");

    try {
      const res = await fetch("/api/habits/gratitude/save", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ page_id: day.page_id, date_iso: dateIso, items }),
      });

      if (!res.ok) throw new Error();
      day.gratitude_items = items;
      day.gratitude = "";
      cacheJournalDay(day, dateIso);
      const queued = res.headers.get("X-Offline-Queued") === "1";
      showToast(queued ? "شکرگزاری‌ها در صف همگام‌سازی هستند" : "شکرگزاری‌ها ذخیره شدند", queued ? "info" : "success");
    } catch (e) {
      showToast("خطا در ذخیره دفتر شکرگزاری", "error");
    } finally {
      btn.disabled = false;
      btn.querySelector("span").textContent = "ذخیرهٔ شکرگزاری‌ها";
    }
  });

  document.querySelectorAll(".journal-block .btn-action").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!habitDayData?.page_id) return;
      const field = btn.getAttribute("data-field");
      const day = habitDayData;
      const dateIso = currentHabitDateIso;
      let text = "";
      if (field === "notes") text = document.getElementById("habitNotes")?.value || "";
      if (field === "book") text = document.getElementById("habitBook")?.value || "";
      if (field === "quran") text = document.getElementById("habitQuran")?.value || "";

      btn.disabled = true;
      btn.textContent = "...";
      haptic("light");

      try {
        const res = await fetch("/api/habits/update-text", {
          method: "POST",
          headers: getHeaders(),
          body: JSON.stringify({
            page_id: day.page_id,
            date_iso: dateIso,
            field,
            text: text.trim(),
          }),
        });
        if (!res.ok) throw new Error();
        day[field === "notes" ? "notes" : `${field}_detail`] = text.trim();
        cacheJournalDay(day, dateIso);
        const queued = res.headers.get("X-Offline-Queued") === "1";
        showToast(queued ? "یادداشت در صف همگام‌سازی است" : "یادداشت ذخیره شد", queued ? "info" : "success");
      } catch (e) {
        showToast("خطا در ذخیره یادداشت", "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "ذخیره";
      }
    });
  });

  // ==========================================
  // 10. ADMIN PANEL LOGIC (ITEM 6)
  // ==========================================
  async function loadAdminPanel() {
    loadAdminStats();
    if (FEATURE_FLAGS.adminUsers) loadAdminUsers();
    loadWebAuthSettings();
    loadAdminReminders();
  }

  const REMINDER_MODEL_LABELS = { full: "کامل", compact: "خلاصه", questions: "سوالی" };
  const REMINDER_QUESTION_LABELS = {
    habits: "عادت‌ها",
    gratitude: "شکرگزاری",
    prayers: "نمازها",
    quran: "تلاوت قرآن",
    day_review: "مرور روز",
  };
  let requestedInitialTabApplied = false;

  function applyRequestedInitialTab() {
    if (requestedInitialTabApplied) return;
    requestedInitialTabApplied = true;
    const requested = new URLSearchParams(window.location.search).get("tab");
    const target = requested ? `tab-${requested.replace(/^tab-/, "")}` : localStorage.getItem(LAST_MAIN_TAB_KEY) || "";
    const navItem = Array.from(navItems).find((item) => item.dataset.tab === target);
    if (target && document.getElementById(target) && navItem && getComputedStyle(navItem).display !== "none") activateMainTab(target);
  }

  function setReminderModel(value) {
    const input = document.getElementById("reminderModel");
    if (input) input.value = value;
    document.querySelectorAll("[data-reminder-model]").forEach((button) => {
      button.classList.toggle("active", button.dataset.reminderModel === value);
    });
  }

  function resetReminderEditor() {
    document.getElementById("formReminder")?.reset();
    const idInput = document.getElementById("reminderEditId");
    if (idInput) idInput.value = "";
    const timeInput = document.getElementById("reminderTime");
    if (timeInput) timeInput.value = "22:30";
    const enabledInput = document.getElementById("reminderEnabled");
    if (enabledInput) enabledInput.checked = true;
    document.querySelectorAll(".reminder-question-grid input").forEach((input) => {
      input.checked = ["habits", "gratitude"].includes(input.value);
    });
    setReminderModel("full");
    document.getElementById("btnCancelReminderEdit")?.setAttribute("hidden", "");
    const label = document.querySelector("#btnSaveReminder span");
    if (label) label.textContent = "ذخیره یادآور";
  }

  async function loadAdminReminders() {
    const list = document.getElementById("reminderList");
    if (!list) return;
    list.innerHTML = '<div class="loading-state">در حال دریافت یادآورها...</div>';
    try {
      const response = await fetch("/api/admin/reminders", { headers: getHeaders() });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "دریافت یادآورها ممکن نشد.");
      const reminders = data.reminders || [];
      if (!reminders.length) {
        list.innerHTML = '<div class="report-empty">یادآوری تنظیم نشده است.</div>';
        return;
      }
      list.innerHTML = reminders.map((item) => `
        <article class="reminder-row${item.enabled ? "" : " is-disabled"}" data-reminder-id="${escapeReportText(item.id)}">
          <div class="reminder-time"><i data-lucide="clock-3"></i><strong>${toPersianDigits(item.time)}</strong></div>
          <div class="reminder-info">
            <strong>${escapeReportText(item.name)}</strong>
            <span>${REMINDER_MODEL_LABELS[item.model] || item.model} · ${(item.questions || []).map((key) => REMINDER_QUESTION_LABELS[key] || key).join("، ")}</span>
          </div>
          <span class="reminder-state">${item.enabled ? "فعال" : "غیرفعال"}</span>
          <div class="reminder-actions">
            <button type="button" class="btn-icon" data-edit-reminder aria-label="ویرایش یادآور"><i data-lucide="pencil"></i></button>
            <button type="button" class="btn-icon danger" data-delete-reminder aria-label="حذف یادآور"><i data-lucide="trash-2"></i></button>
          </div>
        </article>`).join("");
      window.lucide?.createIcons?.();
      list.querySelectorAll("[data-edit-reminder]").forEach((button) => {
        button.addEventListener("click", () => {
          const id = button.closest("[data-reminder-id]")?.dataset.reminderId;
          const item = reminders.find((entry) => entry.id === id);
          if (!item) return;
          document.getElementById("reminderEditId").value = item.id;
          document.getElementById("reminderName").value = item.name;
          document.getElementById("reminderTime").value = item.time;
          document.getElementById("reminderEnabled").checked = Boolean(item.enabled);
          document.querySelectorAll(".reminder-question-grid input").forEach((input) => {
            input.checked = (item.questions || []).includes(input.value);
          });
          setReminderModel(item.model || "full");
          document.getElementById("btnCancelReminderEdit")?.removeAttribute("hidden");
          const label = document.querySelector("#btnSaveReminder span");
          if (label) label.textContent = "ذخیره تغییرات";
          document.getElementById("formReminder")?.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      });
      list.querySelectorAll("[data-delete-reminder]").forEach((button) => {
        button.addEventListener("click", async () => {
          const row = button.closest("[data-reminder-id]");
          if (!row || !await askAction("حذف یادآور", "این یادآور حذف شود؟", "حذف", { danger: true })) return;
          const response = await nativeFetch(`/api/admin/reminders/${encodeURIComponent(row.dataset.reminderId)}`, {
            method: "DELETE",
            headers: getHeaders(),
          });
          if (!response.ok) {
            showToast("حذف یادآور ممکن نشد", "error");
            return;
          }
          showToast("یادآور حذف شد", "success");
          resetReminderEditor();
          loadAdminReminders();
          loadAdminStats();
        });
      });
    } catch (error) {
      renderRetryState(list, error.message, loadAdminReminders);
    }
  }

  document.querySelectorAll("[data-reminder-model]").forEach((button) => {
    button.addEventListener("click", () => setReminderModel(button.dataset.reminderModel || "full"));
  });
  document.getElementById("btnCancelReminderEdit")?.addEventListener("click", resetReminderEditor);
  document.getElementById("formReminder")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const reminderId = document.getElementById("reminderEditId")?.value || "";
    const questions = [...document.querySelectorAll(".reminder-question-grid input:checked")].map((input) => input.value);
    if (!questions.length) {
      showToast("حداقل یک مورد برای پرسش انتخاب کنید", "warning");
      return;
    }
    const payload = {
      name: document.getElementById("reminderName")?.value.trim() || "",
      time: document.getElementById("reminderTime")?.value || "",
      enabled: Boolean(document.getElementById("reminderEnabled")?.checked),
      model: document.getElementById("reminderModel")?.value || "full",
      questions,
    };
    const button = document.getElementById("btnSaveReminder");
    if (button) button.disabled = true;
    try {
      const response = await nativeFetch(reminderId ? `/api/admin/reminders/${encodeURIComponent(reminderId)}` : "/api/admin/reminders", {
        method: reminderId ? "PUT" : "POST",
        headers: getHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "ذخیره یادآور ممکن نشد.");
      showToast(reminderId ? "تغییرات یادآور ذخیره شد" : "یادآور جدید ساخته شد", "success");
      resetReminderEditor();
      loadAdminReminders();
      loadAdminStats();
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      if (button) button.disabled = false;
    }
  });

  async function loadWebAuthSettings() {
    const usernameInput = document.getElementById("settingsWebUsername");
    const currentPasswordGroup = document.getElementById("currentWebPasswordGroup");
    const currentPasswordInput = document.getElementById("settingsCurrentPassword");
    const feedback = document.getElementById("webCredentialsFeedback");
    if (!usernameInput) return;

    try {
      const response = await fetch("/api/auth/settings", { headers: getHeaders() });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "دریافت تنظیمات ورود ممکن نشد.");
      usernameInput.value = data.username || "";
      currentPasswordGroup.style.display = data.requires_current_password ? "flex" : "none";
      currentPasswordInput.required = Boolean(data.requires_current_password);
      if (feedback) {
        feedback.textContent = data.configured
          ? "ورود مستقل وب فعال است."
          : "ورود مستقل وب هنوز فعال نشده است.";
        feedback.classList.toggle("is-warning", !data.configured);
      }
    } catch (error) {
      if (feedback) {
        feedback.textContent = error.message;
        feedback.classList.add("is-error");
      }
    }
  }

  document.getElementById("formWebCredentials")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = document.getElementById("btnSaveWebCredentials");
    const feedback = document.getElementById("webCredentialsFeedback");
    const username = document.getElementById("settingsWebUsername")?.value.trim() || "";
    const currentPassword = document.getElementById("settingsCurrentPassword")?.value || "";
    const newPassword = document.getElementById("settingsNewPassword")?.value || "";
    const confirmPassword = document.getElementById("settingsConfirmPassword")?.value || "";

    if (newPassword !== confirmPassword) {
      if (feedback) feedback.textContent = "تکرار رمز عبور با رمز جدید یکسان نیست.";
      feedback?.classList.add("is-error");
      return;
    }

    if (button) button.disabled = true;
    if (feedback) {
      feedback.textContent = "در حال ذخیره اطلاعات ورود...";
      feedback.classList.remove("is-error", "is-warning", "is-success");
    }
    try {
      const response = await nativeFetch("/api/auth/credentials", {
        method: "PUT",
        headers: getHeaders(),
        credentials: "include",
        body: JSON.stringify({
          username,
          current_password: currentPassword || null,
          new_password: newPassword,
          confirm_password: confirmPassword,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "ذخیره اطلاعات ورود ممکن نشد.");
      document.getElementById("settingsCurrentPassword").value = "";
      document.getElementById("settingsNewPassword").value = "";
      document.getElementById("settingsConfirmPassword").value = "";
      if (feedback) {
        feedback.textContent = "نام کاربری و رمز عبور با موفقیت تغییر کرد.";
        feedback.classList.add("is-success");
      }
      showToast("اطلاعات ورود وب ذخیره شد", "success");
    } catch (error) {
      if (feedback) {
        feedback.textContent = error.message;
        feedback.classList.add("is-error");
      }
      showToast(error.message, "error");
    } finally {
      if (button) button.disabled = false;
    }
  });

  async function loadAdminStats() {
    const grid = document.getElementById("adminStatsGrid");
    if (!grid) return;
    grid.innerHTML = '<div class="loading-state">در حال بررسی وضعیت برنامه...</div>';

    const [queueCount, cacheStats, storageEstimate] = await Promise.all([
      getOfflineQueueCount(),
      getOfflineCacheStats(),
      navigator.storage?.estimate?.().catch(() => ({})) || Promise.resolve({}),
    ]);
    let stats = {};
    try {
      const res = await fetch("/api/admin/stats", { headers: getHeaders() });
      if (res.ok) stats = await res.json();
    } catch (_) {}

    const isOnline = navigator.onLine && originReachable;
    const cacheTime = cacheStats.updatedAt
      ? new Intl.DateTimeFormat("fa-IR", { hour: "2-digit", minute: "2-digit", month: "short", day: "numeric" }).format(new Date(cacheStats.updatedAt))
      : "هنوز ذخیره نشده";
    const reminderValue = Number(stats.reminder_count || 0)
      ? `${toPersianDigits(stats.reminder_count)} فعال`
      : "بدون یادآور";
    const currentScale = normalizeUIFontScale(localStorage.getItem(UI_FONT_SCALE_KEY) || DEFAULT_UI_FONT_SCALE);
    const currentReportScale = normalizeUIFontScale(localStorage.getItem(REPORT_FONT_SCALE_KEY) || currentScale);
    const frequentCacheCount = readFrequentApiCache().length;
    const lastSyncAt = Number(localStorage.getItem(LAST_DATA_SYNC_KEY) || 0);
    const lastSyncLabel = lastSyncAt
      ? new Intl.DateTimeFormat("fa-IR", { hour: "2-digit", minute: "2-digit", month: "short", day: "numeric" }).format(new Date(lastSyncAt))
      : "هنوز انجام نشده";

    grid.innerHTML = `
      <div class="admin-stat-card ${isOnline ? "is-success" : "is-warning"}">
        <span class="admin-stat-val">${isOnline ? "آنلاین" : "آفلاین"}</span>
        <span class="admin-stat-lbl">🌐 وضعیت اتصال</span>
      </div>
      <div class="admin-stat-card ${queueCount ? "is-warning" : "is-success"}">
        <span class="admin-stat-val">${toPersianDigits(queueCount)}</span>
        <span class="admin-stat-lbl">☁️ مورد در انتظار همگام‌سازی</span>
      </div>
      <div class="admin-stat-card">
        <span class="admin-stat-val">${toPersianDigits(cacheStats.count)}</span>
        <span class="admin-stat-lbl">📦 پاسخ ذخیره‌شده برای آفلاین</span>
      </div>
      <div class="admin-stat-card">
        <span class="admin-stat-val admin-stat-text">${formatStorageSize(cacheStats.bytes)}</span>
        <span class="admin-stat-lbl">💾 حجم داده‌های خواندنی</span>
      </div>
      <div class="admin-stat-card">
        <span class="admin-stat-val">${toPersianDigits(frequentCacheCount)}</span>
        <span class="admin-stat-lbl">⚡ مسیر پرتکرار در کش هوشمند</span>
      </div>
      <div class="admin-stat-card">
        <span class="admin-stat-val admin-stat-text">${toPersianDigits(cacheTime)}</span>
        <span class="admin-stat-lbl">🕓 آخرین به‌روزرسانی کش</span>
      </div>
      <div class="admin-stat-card ${lastSyncAt ? "is-success" : "is-warning"}">
        <span class="admin-stat-val admin-stat-text">${toPersianDigits(lastSyncLabel)}</span>
        <span class="admin-stat-lbl">☁️ آخرین ارسال موفق اطلاعات</span>
      </div>
      <div class="admin-stat-card">
        <span class="admin-stat-val">${toPersianDigits(stats.recent_life_count || 0)}</span>
        <span class="admin-stat-lbl">🌱 ثبت روزمرگی امروز</span>
      </div>
      <div class="admin-stat-card">
        <span class="admin-stat-val admin-stat-text">${reminderValue}</span>
        <span class="admin-stat-lbl">⏰ ${escapeReportText(stats.scheduler_status || "یادآوری زمان‌بندی نشده")}</span>
      </div>
      <div class="admin-stat-card">
        <span class="admin-stat-val" id="adminCurrentFontScale">${toPersianDigits(currentScale)}٪</span>
        <span class="admin-stat-lbl">🔤 متن رابط و دکمه‌ها</span>
      </div>
      <div class="admin-stat-card">
        <span class="admin-stat-val" id="adminCurrentReportFontScale">${toPersianDigits(currentReportScale)}٪</span>
        <span class="admin-stat-lbl">📊 متن داده‌ها و گزارش‌ها</span>
      </div>
      <div class="admin-stat-card">
        <span class="admin-stat-val admin-stat-text">نسخه ${toPersianDigits(CURRENT_APP_VERSION)}</span>
        <span class="admin-stat-lbl">📱 نسخه رابط کاربری</span>
      </div>`;

    const coverageItems = [
      ["daily", "روزهای اخیر", "calendar-days"],
      ["reports", "گزارش‌ها", "chart-no-axes-combined"],
      ["notes", "یادداشت‌ها", "notebook-text"],
      ["settings", "گزینه‌های ثبت", "sliders-horizontal"],
    ];
    const readyCount = coverageItems.filter(([key]) => Number(cacheStats.categories[key] || 0) > 0).length;
    const coverageScore = Math.round((readyCount / coverageItems.length) * 100);
    const score = document.getElementById("offlineCacheScore");
    const meter = document.getElementById("offlineCacheMeter");
    const summary = document.getElementById("offlineCacheSummary");
    const coverage = document.getElementById("offlineCacheCoverage");
    if (score) score.textContent = `${toPersianDigits(coverageScore)}٪`;
    if (meter) meter.style.width = `${coverageScore}%`;
    if (summary) summary.textContent = `${toPersianDigits(cacheStats.count)} پاسخ با حجم ${formatStorageSize(cacheStats.bytes)} ذخیره شده${storageEstimate?.quota ? `؛ فضای دستگاه ${formatStorageSize(storageEstimate.usage || 0)} از ${formatStorageSize(storageEstimate.quota)}` : ""}`;
    if (coverage) coverage.innerHTML = coverageItems.map(([key, label, icon]) => {
      const ready = Number(cacheStats.categories[key] || 0) > 0;
      return `<span class="${ready ? "is-ready" : ""}"><i data-lucide="${icon}"></i>${label}<small>${ready ? `${toPersianDigits(cacheStats.categories[key])} مورد` : "آماده نشده"}</small></span>`;
    }).join("");
  }

  document.getElementById("btnAdminSyncNow")?.addEventListener("click", async () => {
    if (!navigator.onLine) {
      showToast("برای همگام‌سازی باید به اینترنت متصل باشید", "warning");
      return;
    }
    const count = await getOfflineQueueCount();
    if (!count) {
      showToast("موردی در صف همگام‌سازی نیست", "success");
      loadAdminStats();
      return;
    }
    updateSyncStatus({ online: true, count, syncing: true });
    await flushOfflineQueueDirectly();
    window.setTimeout(loadAdminStats, 500);
  });

  document.getElementById("btnRefreshAdminOverview")?.addEventListener("click", async () => {
    networkRefreshUntil = Date.now() + 10000;
    await Promise.all([loadAdminStats(), checkForAppUpdate()]);
    showToast("وضعیت برنامه به‌روز شد", "success");
  });

  document.getElementById("btnPrimeOfflineData")?.addEventListener("click", async (event) => {
    if (!navigator.onLine) {
      showToast("برای آماده‌سازی اولیه باید اینترنت متصل باشد", "warning");
      return;
    }
    const button = event.currentTarget;
    const label = button.querySelector("span");
    const originalLabel = label?.textContent || "آماده‌سازی آفلاین";
    button.disabled = true;
    try {
      const result = await primeOfflineData({
        onProgress: (completed, total) => {
          if (label) label.textContent = `${toPersianDigits(completed)} از ${toPersianDigits(total)}`;
        },
      });
      await loadAdminStats();
      showToast(result.completed === result.total ? "اطلاعات اصلی برای استفاده آفلاین آماده شد" : "بخشی از اطلاعات ذخیره شد؛ اتصال را بررسی کن", result.completed === result.total ? "success" : "warning");
    } finally {
      button.disabled = false;
      if (label) label.textContent = originalLabel;
    }
  });

  document.getElementById("btnPruneOfflineCache")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const removed = await pruneOfflineApiCache();
      await loadAdminStats();
      showToast(removed ? `${toPersianDigits(removed)} داده قدیمی از کش پاک شد` : "کش آفلاین مرتب است و داده قدیمی ندارد", "success");
    } finally {
      button.disabled = false;
    }
  });

  async function loadAdminUsers() {
    const list = document.getElementById("adminUsersList");
    if (!list) return;
    list.innerHTML = '<div class="loading-state">در حال دریافت لیست کاربران...</div>';

    try {
      const res = await fetch("/api/admin/users", { headers: getHeaders() });
      if (!res.ok) throw new Error();
      const data = await res.json();
      const users = data.users || [];

      list.innerHTML = "";
      if (users.length === 0) {
        list.innerHTML = '<div class="loading-state">کاربری ثبت نشده است</div>';
        return;
      }

      users.forEach((u) => {
        const div = document.createElement("div");
        div.className = "user-item-row";
        div.innerHTML = `
          <div class="user-item-info">
            <div class="user-item-name">
              <span>${u.name}</span>
              <span class="user-role-badge-admin">${ROLE_PERSIAN_MAP[u.role] || u.role}</span>
            </div>
            <div class="user-item-id">ID: ${toPersianDigits(u.user_id)}</div>
          </div>
          <div style="display:flex; align-items:center; gap:6px;">
            <button class="btn-item-edit" title="ویرایش کاربر" style="background:transparent; border:none; color:var(--button-color); font-size:15px; cursor:pointer;">✏️</button>
            <button class="btn-item-delete" title="حذف کاربر">🗑️</button>
          </div>
        `;

        // Edit user row
        div.querySelector(".btn-item-edit").addEventListener("click", () => {
          document.getElementById("adminNewUserId").value = u.user_id;
          document.getElementById("adminNewUserId").readOnly = true;
          document.getElementById("adminNewUserName").value = u.name;
          setAdminRoleDropdown(u.role);
          const submitBtn = formAddAdminUser?.querySelector("button[type='submit']");
          if (submitBtn) submitBtn.textContent = "💾 ذخیره تغییرات کاربر";

          let cancelBtn = document.getElementById("btnCancelAdminEdit");
          if (!cancelBtn && formAddAdminUser) {
            cancelBtn = document.createElement("button");
            cancelBtn.type = "button";
            cancelBtn.id = "btnCancelAdminEdit";
            cancelBtn.className = "btn-step";
            cancelBtn.style.marginTop = "8px";
            cancelBtn.style.width = "100%";
            cancelBtn.textContent = "انصراف از ویرایش";
            cancelBtn.addEventListener("click", () => {
              formAddAdminUser.reset();
              document.getElementById("adminNewUserId").readOnly = false;
              if (submitBtn) submitBtn.textContent = "افزودن دسترسی";
              setAdminRoleDropdown("member");
              cancelBtn.remove();
            });
            formAddAdminUser.appendChild(cancelBtn);
          }
          formAddAdminUser?.scrollIntoView({ behavior: "smooth" });
          haptic("light");
        });

        // Delete user
        div.querySelector(".btn-item-delete").addEventListener("click", async () => {
          if (!await askAction("حذف دسترسی", `دسترسی «${u.name}» حذف شود؟`, "حذف دسترسی", { danger: true })) return;
          haptic("warning");
          try {
            await fetch(`/api/admin/users/${u.user_id}`, { method: "DELETE", headers: getHeaders() });
            showToast("کاربر حذف شد", "success");
            div.remove();
          } catch (e) {
            showToast("خطا در حذف کاربر", "error");
          }
        });

        list.appendChild(div);
      });
    } catch (e) {
      renderRetryState(list, "خطا در بارگذاری کاربران", loadAdminUsers);
    }
  }

  const formAddAdminUser = document.getElementById("formAddAdminUser");
  formAddAdminUser?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const uidVal = document.getElementById("adminNewUserId").value.trim();
    const nameVal = document.getElementById("adminNewUserName").value.trim();
    const roleVal = document.getElementById("adminNewUserRole").value;

    if (!uidVal || !nameVal) return;

    haptic("medium");
    try {
      const res = await fetch("/api/admin/users/save", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          user_id: parseInt(uidVal, 10),
          name: nameVal,
          role: roleVal
        })
      });

      if (!res.ok) throw new Error();
      showToast("کاربر با موفقیت ذخیره شد 🎉", "success");
      formAddAdminUser.reset();
      document.getElementById("adminNewUserId").readOnly = false;
      const submitBtn = formAddAdminUser.querySelector("button[type='submit']");
      if (submitBtn) submitBtn.textContent = "افزودن دسترسی";
      document.getElementById("btnCancelAdminEdit")?.remove();
      setAdminRoleDropdown("member");
      loadAdminUsers();
      loadAdminStats();
    } catch (e) {
      showToast("خطا در ذخیره کاربر", "error");
    }
  });

  // ==========================================
  // 11. 📿 SPIRITUAL TRACKER (SALAH, QURAN & REPORTS)
  // ==========================================
  const PRAYER_DISPLAY_META = {
    sobh: { name: "صبح", emoji: "🌅" },
    zohr: { name: "ظهر", emoji: "☀️" },
    asr: { name: "عصر", emoji: "🌤️" },
    maghreb: { name: "مغرب", emoji: "🌇" },
    eshsa: { name: "عشاء", emoji: "🌌" }
  };
  const PRAYER_KEYS = ["sobh", "zohr", "asr", "maghreb", "eshsa"];
  const PRAYER_TEMPLATE_KEY = "notionyar_prayer_auto_template_v1";


  function getPrayerTemplate() {
    try {
      return { enabled: false, statuses: {}, ...JSON.parse(localStorage.getItem(PRAYER_TEMPLATE_KEY) || "{}") };
    } catch (_) {
      return { enabled: false, statuses: {} };
    }
  }

  function setSpiritualLockedUi(locked) {
    document.getElementById("spiritualNotesInput").disabled = Boolean(locked);
    document.getElementById("spiritual-sub-salah")?.classList.toggle("is-day-locked", Boolean(locked));
    const lockButton = document.getElementById("btnSpiritualDayLock");
    if (lockButton) {
      lockButton.classList.toggle("active", Boolean(locked));
      const label = lockButton.querySelector("span");
      if (label) label.textContent = locked ? "باز کردن قفل" : "قفل روز";
    }
    document.querySelectorAll("#btnSpiritualBulkAda, #btnSpiritualResetDay, #btnOpenSpiritualBulkRangeModal, #btnSaveSpiritualNotes").forEach((button) => {
      button.disabled = Boolean(locked);
    });
  }

  function updateQuranDateBadge(offset = null, customIso = null) {
    let text = "";
    if (offset === 0) text = `امروز (${formatIsoToJalaliWithWeekday(getDateFromOffset(0))})`;
    else if (offset === 1) text = `دیروز (${formatIsoToJalaliWithWeekday(getDateFromOffset(1))})`;
    else if (customIso) text = customIso === getDateFromOffset(0) ? `امروز (${formatIsoToJalaliWithWeekday(customIso)})` : formatIsoToJalaliWithWeekday(customIso);

    const badge = document.getElementById("quranSelectedDateBadge");
    if (badge) badge.textContent = text;
  }

  async function loadSpiritualDay(dateIso, { preserveNotes = false } = {}) {
    if (dateIso !== currentSpiritualDateIso) return;
    const container = document.getElementById("prayersListContainer");
    if (!container) return;

    try {
      let data = dataCache.spiritual.get(dateIso);
      if (!data) {
        spiritualDayData = null;
        const notes = document.getElementById("spiritualNotesInput");
        notes.disabled = true;
        if (!preserveNotes) notes.value = "";
        container.innerHTML = '<div class="loading-state">در حال دریافت نمازها…</div>';
        document.querySelectorAll("#spiritualPercent, #spiritualCountDisplay, #spiritualAdaCount, #spiritualQazaCount, #spiritualPendingCount")
          .forEach((element) => { element.textContent = "—"; });
        document.getElementById("spiritualProgressFill").style.width = "0%";
        const res = await fetch(`/api/spiritual/day?date_iso=${dateIso}`, { headers: getHeaders() });
        if (!res.ok) throw await loadResponseError(res, "خطا در بارگذاری روز نماز");
        data = await res.json();
        if (data.error) throw new Error("دریافت نمازهای این روز از نوشن ممکن نشد.");
        data = dataCache.spiritual.get(dateIso) || data;
        dataCache.spiritual.set(dateIso, data);
      }
      if (dateIso !== currentSpiritualDateIso) return;
      spiritualDayData = data;
      setSpiritualLockedUi(data.locked);

      // Progress & Counters
      const pct = data.progress_percent || 0;
      const pctEl = document.getElementById("spiritualPercent");
      if (pctEl) pctEl.textContent = toPersianDigits(pct) + "٪";

      const countEl = document.getElementById("spiritualCountDisplay");
      if (countEl) countEl.textContent = `${toPersianDigits(data.completed_count || 0)} از ۵`;

      const fillEl = document.getElementById("spiritualProgressFill");
      if (fillEl) fillEl.style.width = `${pct}%`;

      const adaEl = document.getElementById("spiritualAdaCount");
      if (adaEl) adaEl.textContent = toPersianDigits(data.ada_count || 0);

      const qazaEl = document.getElementById("spiritualQazaCount");
      if (qazaEl) qazaEl.textContent = toPersianDigits(data.qaza_count || 0);

      const pendEl = document.getElementById("spiritualPendingCount");
      if (pendEl) pendEl.textContent = toPersianDigits(Math.max(0, 5 - (data.completed_count || 0)));

      // Notes
      const notesEl = document.getElementById("spiritualNotesInput");
      if (notesEl && !preserveNotes) notesEl.value = data.notes || "";

      // Render 5 prayers cards
      renderPrayersList(data);
    } catch (err) {
      console.error(err);
      if (dateIso !== currentSpiritualDateIso) return;
      renderRetryState(container, loadRequestError(err, "خطا در بارگذاری نمازها"), () => loadSpiritualDay(dateIso));
    }
  }

  function renderPrayersList(data) {
    const container = document.getElementById("prayersListContainer");
    if (!container) return;

    const prayers = data.prayers || {};
    const activeControl = document.activeElement?.closest(".btn-prayer-state");
    const activePrayer = activeControl?.closest(".prayer-card")?.dataset.prayerKey;
    const activeStatus = activeControl?.dataset.targetStatus;
    let restoredControl;
    container.innerHTML = "";

    const statuses = [
      ["ada", "ادا", "ادا در وقت"],
      ["qaza", "قضا", "قضا خارج از وقت"],
      ["none", "نخوانده", "خوانده نشده"],
      ["unlogged", "ثبت‌نشده", "ثبت‌نشده"],
    ];

    PRAYER_KEYS.forEach((key) => {
      const p = prayers[key] || {};
      const meta = PRAYER_DISPLAY_META[key] || { name: key, emoji: "🕌" };
      const status = p.status || "none";

      const card = document.createElement("div");
      card.className = "prayer-card stealth-blur-target";
      card.setAttribute("data-prayer-key", key);

      const statusLabel = statuses.find(([value]) => value === status)?.[2] || "وضعیت نامشخص";

      card.innerHTML = `
        <div class="prayer-info">
          <span class="prayer-icon">${meta.emoji}</span>
          <div class="prayer-name-box">
            <span class="prayer-name">نماز ${meta.name}</span>
            <span class="prayer-status-label">${statusLabel}</span>
          </div>
        </div>
        <div class="prayer-toggles-row" role="group" aria-label="وضعیت نماز ${meta.name}">
          ${statuses.map(([value, label, description]) => `
            <button type="button" class="btn-prayer-state state-${value}${status === value ? " active" : ""}"
              data-target-status="${value}" aria-pressed="${status === value}" title="${description}" ${data.locked ? "disabled" : ""}>
              ${status === value ? '<span class="prayer-state-check" aria-hidden="true">✓</span>' : ""}
              ${label}
            </button>
          `).join("")}
        </div>
      `;

      card.querySelectorAll(".btn-prayer-state").forEach((btn) => {
        if (activePrayer === key && activeStatus === btn.dataset.targetStatus && !btn.disabled) restoredControl = btn;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const targetStatus = btn.getAttribute("data-target-status");
          if (!data.locked) changePrayerStatus(key, targetStatus);
        });
      });

      card.addEventListener("click", () => {
        if (isStealthMode) {
          card.classList.toggle("revealed");
        }
      });

      container.appendChild(card);
    });
    restoredControl?.focus({ preventScroll: true });
  }

  function applyLocalPrayerStatus(prayerKey, targetStatus) {
    if (!spiritualDayData) return;
    if (!spiritualDayData.prayers) spiritualDayData.prayers = {};
    if (!spiritualDayData.prayers[prayerKey]) spiritualDayData.prayers[prayerKey] = {};
    spiritualDayData.prayers[prayerKey].status = targetStatus;
    const statuses = Object.values(spiritualDayData.prayers).map((prayer) => prayer?.status || "none");
    spiritualDayData.ada_count = statuses.filter((status) => status === "ada").length;
    spiritualDayData.qaza_count = statuses.filter((status) => status === "qaza").length;
    spiritualDayData.completed_count = spiritualDayData.ada_count + spiritualDayData.qaza_count;
    spiritualDayData.progress_percent = Math.round((spiritualDayData.completed_count / 5) * 100);

    document.getElementById("spiritualPercent").textContent = `${toPersianDigits(spiritualDayData.progress_percent)}٪`;
    document.getElementById("spiritualCountDisplay").textContent = `${toPersianDigits(spiritualDayData.completed_count)} از ۵`;
    document.getElementById("spiritualAdaCount").textContent = toPersianDigits(spiritualDayData.ada_count);
    document.getElementById("spiritualQazaCount").textContent = toPersianDigits(spiritualDayData.qaza_count);
    document.getElementById("spiritualPendingCount").textContent = toPersianDigits(Math.max(0, 5 - spiritualDayData.completed_count));
    document.getElementById("spiritualProgressFill").style.width = `${spiritualDayData.progress_percent}%`;
    renderPrayersList(spiritualDayData);
    dataCache.spiritual.set(currentSpiritualDateIso, spiritualDayData);
    persistOfflineJson(`/api/spiritual/day?date_iso=${encodeURIComponent(currentSpiritualDateIso)}`, spiritualDayData);
    applySpiritualReportChanges(
      [{ date_iso: currentSpiritualDateIso, prayer_key: prayerKey }],
      targetStatus,
    );
  }

  let prayerWriteQueue = Promise.resolve();

  function enqueuePrayerWrite(action) {
    const pending = prayerWriteQueue.then(action);
    prayerWriteQueue = pending.catch(() => {});
    return pending;
  }

  async function changePrayerStatus(prayerKey, targetStatus) {
    if (!spiritualDayData || !spiritualDayData.page_id) {
      showToast("شناسه روز مشخص نیست", "error");
      return;
    }
    if (spiritualDayData.locked) {
      showToast("این روز قفل است؛ ابتدا قفل را باز کن", "warning");
      return;
    }
    const dateIso = currentSpiritualDateIso;
    const pageId = spiritualDayData.page_id;

    haptic("light");

    return enqueuePrayerWrite(async () => {
    try {
      const res = await fetch("/api/spiritual/toggle-prayer", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          page_id: pageId,
          prayer_key: prayerKey,
          target_status: targetStatus
        })
      });

      if (!res.ok) throw await loadResponseError(res, "خطا در به‌روزرسانی نماز");

      const pName = PRAYER_DISPLAY_META[prayerKey]?.name || prayerKey;
      const statusTitle = { ada: "اداء", qaza: "قضاء", none: "نخوانده", unlogged: "ثبت‌نشده" }[targetStatus] || targetStatus;
      const queued = res.headers.get("X-Offline-Queued") === "1";
      invalidateSpiritualDependentCaches();
      dataCache.spiritual.delete(dateIso);
      if (currentSpiritualDateIso === dateIso && spiritualDayData?.page_id === pageId) {
        applyLocalPrayerStatus(prayerKey, targetStatus);
      }
      showToast(`نماز ${pName}: ${statusTitle} ${queued ? "در صف همگام‌سازی است؛ هنوز در نوشن ثبت نشده" : "در نوشن ثبت شد"}`, queued ? "warning" : "success");
    } catch (err) {
      showToast(err.message || "خطا در ثبت نماز", "error");
    }
    });
  }

  // Bulk Ada button (single day)
  document.getElementById("btnSpiritualBulkAda")?.addEventListener("click", async () => {
    if (!spiritualDayData || !spiritualDayData.page_id) return;
    const day = spiritualDayData;
    haptic("medium");

    try {
      const res = await fetch("/api/spiritual/bulk-ada", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ page_id: spiritualDayData.page_id })
      });
      if (!res.ok) throw new Error("خطا در تکمیل خودکار");
      invalidateSpiritualDependentCaches();
      if (day === spiritualDayData) PRAYER_KEYS.forEach((key) => applyLocalPrayerStatus(key, "ada"));
      showToast("تمام ۵ نماز با موفقیت «اداء» علامت خوردند! 🟢", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // Update Bulk Range Badge helper
  function resolveSpBulkRange() {
    if (!spBulkActivePreset) return [spBulkCustomFromIso, spBulkCustomToIso];
    const end = new Date(`${currentDateIso}T12:00:00Z`);
    const start = new Date(end);
    if (spBulkActivePreset === "last_7_days") start.setUTCDate(start.getUTCDate() - 6);
    if (spBulkActivePreset === "last_14_days") start.setUTCDate(start.getUTCDate() - 13);
    if (spBulkActivePreset === "last_30_days") start.setUTCDate(start.getUTCDate() - 29);
    if (spBulkActivePreset === "this_month") {
      const [gy, gm, gd] = currentDateIso.split("-").map(Number);
      const [jy, jm] = gregorianToJalali(gy, gm, gd);
      const [startYear, startMonth, startDay] = jalaliToGregorian(jy, jm, 1);
      start.setUTCFullYear(startYear, startMonth - 1, startDay);
    }
    return [start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)];
  }

  async function syncPrayerTemplate(settings) {
    const endpoint = "/api/spiritual/template";
    const saving = Boolean(settings);
    try {
      if (!saving) {
        const response = await nativeFetch(endpoint, { headers: getHeaders(), cache: "no-store" });
        if (!response.ok) return;
        const remote = await response.json();
        if ("enabled" in remote) {
          localStorage.setItem(PRAYER_TEMPLATE_KEY, JSON.stringify(remote));
          updateTemplateState();
          return;
        }
        const legacy = getPrayerTemplate();
        if (!legacy.enabled) return;
        settings = { ...legacy, migrate: true };
      }
      const response = await nativeFetch(endpoint, {
        method: "PUT", headers: getHeaders(), body: JSON.stringify(settings),
      });
      if (!response.ok) throw await loadResponseError(response, "ذخیرهٔ قالب انجام نشد");
      const { settings: saved, day, pending } = await response.json();
      localStorage.setItem(PRAYER_TEMPLATE_KEY, JSON.stringify(saved));
      updateTemplateState();
      if (saving) prayerTemplateDialog.close();
      if (pending) showToast("قالب ذخیره شد. سرور دوباره برای ثبت امروز تلاش می‌کند.", "info");
      else if (saving || day?.template_applied) showToast(day?.template_applied
        ? "قالب ذخیره و برای امروز اجرا شد" : "قالب ذخیره شد. ثبت امروز تغییر نکرد.", "success");
      if (day?.id) {
        invalidateSpiritualDependentCaches();
        applySpiritualReportChanges([], null, [day]);
        cacheSpiritualDayFromReport(day);
        if (currentSpiritualDateIso === getDateFromOffset(0)) {
          await loadSpiritualDay(currentSpiritualDateIso, { preserveNotes: spiritualDayData?.page_id === day.id });
        }
      }
    } catch (error) {
      showToast(loadRequestError(error, "ارتباط با سرور برای تنظیم قالب برقرار نشد"), "error");
    }
  }

  document.getElementById("btnSpiritualDayLock")?.addEventListener("click", async () => {
    if (!spiritualDayData?.page_id) return;
    const day = spiritualDayData;
    const dateIso = currentSpiritualDateIso;
    const nextLocked = !day.locked;
    try {
      const response = await fetch("/api/spiritual/day-lock", {
        method: "POST", headers: getHeaders(),
        body: JSON.stringify({ page_id: spiritualDayData.page_id, locked: nextLocked })
      });
      if (!response.ok) throw new Error("تغییر قفل روز انجام نشد");
      if (spiritualDayData !== day || dateIso !== currentSpiritualDateIso) return;
      day.locked = nextLocked;
      dataCache.spiritual.set(dateIso, day);
      setSpiritualLockedUi(nextLocked);
      renderPrayersList(spiritualDayData);
      showToast(nextLocked ? "روز قفل شد" : "قفل روز باز شد", "success");
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  function renderPrayerTemplateModal() {
    const template = getPrayerTemplate();
    const enabled = document.getElementById("prayerTemplateEnabled");
    if (enabled) enabled.checked = Boolean(template.enabled);
    const rows = document.getElementById("prayerTemplateRows");
    if (!rows) return;
    rows.innerHTML = PRAYER_KEYS.map((key) => {
      const meta = PRAYER_DISPLAY_META[key];
      const value = template.statuses?.[key] || "none";
      return `<label><span>${meta.name}</span><select data-prayer-template-status="${key}">
        <option value="ada" ${value === "ada" ? "selected" : ""}>اداء</option>
        <option value="qaza" ${value === "qaza" ? "selected" : ""}>قضا</option>
        <option value="none" ${value === "none" ? "selected" : ""}>نخوانده</option>
        <option value="unlogged" ${value === "unlogged" ? "selected" : ""}>ثبت‌نشده</option>
      </select></label>`;
    }).join("");
  }

  const dayTools = document.querySelector(".spiritual-day-tools");
  dayTools.addEventListener("toggle", () => {
    if (dayTools.open) dayTools.scrollIntoView({ block: "nearest" });
  });

  const prayerTemplateDialog = document.getElementById("prayerTemplateModal");
  function updateTemplateState() {
    const state = document.getElementById("prayerTemplateState");
    const enabled = getPrayerTemplate().enabled;
    state.textContent = enabled ? "روشن" : "خاموش";
    state.classList.toggle("enabled", enabled);
  }
  updateTemplateState();
  document.getElementById("btnOpenPrayerTemplate").addEventListener("click", () => {
    renderPrayerTemplateModal();
    prayerTemplateDialog.showModal();
  });
  document.getElementById("btnSavePrayerTemplate")?.addEventListener("click", () => {
    const statuses = {};
    document.querySelectorAll("[data-prayer-template-status]").forEach((select) => {
      statuses[select.dataset.prayerTemplateStatus] = select.value;
    });
    const saveButton = document.getElementById("btnSavePrayerTemplate");
    saveButton.disabled = true;
    syncPrayerTemplate({
      enabled: document.getElementById("prayerTemplateEnabled")?.checked === true,
      statuses,
    }).finally(() => { saveButton.disabled = false; });
  });

  function updateSpBulkRangeBadge() {
    const badge = document.getElementById("spBulkSelectedRangeBadge");
    if (!badge) return;

    let rangeLabel = "بازه انتخاب نشده";
    if (spBulkActivePreset) {
      const presetNames = {
        "last_7_days": "۷ روز اخیر",
        "last_14_days": "۱۴ روز اخیر",
        "last_30_days": "۳۰ روز اخیر",
        "this_month": "ماه جاری"
      };
      rangeLabel = presetNames[spBulkActivePreset] || spBulkActivePreset;
    } else if (spBulkCustomFromIso && spBulkCustomToIso) {
      const fParts = spBulkCustomFromIso.split("-").map(Number);
      const [fy, fm, fd] = gregorianToJalali(fParts[0], fParts[1], fParts[2]);
      const tParts = spBulkCustomToIso.split("-").map(Number);
      const [ty, tm, td] = gregorianToJalali(tParts[0], tParts[1], tParts[2]);
      rangeLabel = `از ${toPersianDigits(fd)} ${PERSIAN_MONTH_NAMES[fm - 1]} تا ${toPersianDigits(td)} ${PERSIAN_MONTH_NAMES[tm - 1]}`;
    } else if (spBulkCustomFromIso) {
      rangeLabel = "تاریخ پایان را انتخاب کن";
    }
    const statusNames = { ada: "اداء", qaza: "قضا", none: "نخوانده", unlogged: "ثبت‌نشده" };
    badge.innerHTML = `<strong>${rangeLabel}</strong><span>${toPersianDigits(spBulkPrayerKeys.size)} نماز در هر روز · ${statusNames[spBulkTargetStatus]}</span>`;
  }

  // Bulk Range Modal Open & Close
  const modalSpRange = document.getElementById("spiritualBulkRangeModal");
  document.getElementById("btnOpenSpiritualBulkRangeModal")?.addEventListener("click", () => {
    spBulkActivePreset = "last_7_days";
    spBulkCustomFromIso = "";
    spBulkCustomToIso = "";
    spBulkTargetStatus = "ada";
    spBulkPrayerKeys.clear();
    ["sobh", "zohr", "asr", "maghreb", "eshsa"].forEach((key) => spBulkPrayerKeys.add(key));
    setSegmentSelection(document.querySelectorAll("[data-sp-bulk-preset]"), document.querySelector('[data-sp-bulk-preset="last_7_days"]'));
    document.querySelectorAll("[data-sp-bulk-prayer]").forEach((btn) => {
      btn.classList.add("active");
      btn.setAttribute("aria-pressed", "true");
    });
    setSegmentSelection(document.querySelectorAll("[data-sp-bulk-target]"), document.querySelector('[data-sp-bulk-target="ada"]'));
    const btnFrom = document.getElementById("btnSpBulkFrom");
    const btnTo = document.getElementById("btnSpBulkTo");
    if (btnFrom) btnFrom.innerHTML = "<span>📅 از تاریخ</span>";
    if (btnTo) btnTo.innerHTML = "<span>📅 تا تاریخ</span>";
    updateSpBulkRangeBadge();
    if (modalSpRange) modalSpRange.showModal();
    haptic("light");
  });

  // Preset Buttons in Modal
  document.querySelectorAll("[data-sp-bulk-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setSegmentSelection(document.querySelectorAll("[data-sp-bulk-preset]"), btn);
      spBulkActivePreset = btn.getAttribute("data-sp-bulk-preset");
      spBulkCustomFromIso = "";
      spBulkCustomToIso = "";
      const btnFrom = document.getElementById("btnSpBulkFrom");
      const btnTo = document.getElementById("btnSpBulkTo");
      if (btnFrom) btnFrom.innerHTML = "<span>📅 از تاریخ</span>";
      if (btnTo) btnTo.innerHTML = "<span>📅 تا تاریخ</span>";
      updateSpBulkRangeBadge();
      haptic("light");
    });
  });

  document.getElementById("spBulkPrayerGrid")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-sp-bulk-prayer]");
    if (!button) return;
    const key = button.dataset.spBulkPrayer;
    if (spBulkPrayerKeys.has(key)) spBulkPrayerKeys.delete(key);
    else spBulkPrayerKeys.add(key);
    const active = spBulkPrayerKeys.has(key);
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
    updateSpBulkRangeBadge();
    haptic("light");
  });

  document.querySelectorAll("[data-sp-bulk-target]").forEach((button) => {
    button.addEventListener("click", () => {
      spBulkTargetStatus = button.dataset.spBulkTarget || "ada";
      setSegmentSelection(document.querySelectorAll("[data-sp-bulk-target]"), button);
      updateSpBulkRangeBadge();
      haptic("light");
    });
  });

  // Apply one status to selected prayers across the chosen range.
  document.getElementById("btnConfirmSpiritualBulkRange")?.addEventListener("click", async () => {
    const btnConfirm = document.getElementById("btnConfirmSpiritualBulkRange");
    const [startDate, endDate] = resolveSpBulkRange();
    if (!startDate || !endDate) {
      showToast("لطفاً یک بازه زمانی یا تاریخ‌های شروع و پایان را انتخاب کنید", "warning");
      return;
    }
    if (startDate > endDate) {
      showToast("تاریخ شروع باید قبل از تاریخ پایان باشد", "warning");
      return;
    }
    if (!spBulkPrayerKeys.size) {
      showToast("حداقل یک نماز را انتخاب کن", "warning");
      return;
    }
    const totalDays = Math.floor((new Date(`${endDate}T12:00:00Z`) - new Date(`${startDate}T12:00:00Z`)) / 86400000) + 1;
    if (totalDays * spBulkPrayerKeys.size > 200) {
      const maxDays = Math.floor(200 / spBulkPrayerKeys.size);
      showToast(`برای این تعداد نماز، حداکثر ${toPersianDigits(maxDays)} روز را انتخاب کن`, "warning");
      return;
    }

    const items = [];
    const cursor = new Date(`${startDate}T12:00:00Z`);
    const last = new Date(`${endDate}T12:00:00Z`);
    while (cursor <= last) {
      const dateIso = cursor.toISOString().slice(0, 10);
      spBulkPrayerKeys.forEach((prayerKey) => items.push({ date_iso: dateIso, prayer_key: prayerKey }));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }

    haptic("medium");
    if (modalSpRange) modalSpRange.close();
    showToast(`${toPersianDigits(items.length)} تغییر در پس‌زمینه شروع شد؛ می‌توانی به بخش‌های دیگر بروی`, "info");

    (async () => {
      try {
      const res = await fetch("/api/spiritual/bulk-status", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ items, target_status: spBulkTargetStatus })
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || "خطا در تغییر وضعیت نمازها");
      }

      const data = await res.json();
      const queued = data.queued === true || res.headers.get("X-Offline-Queued") === "1";
      const statusNames = { ada: "اداء", qaza: "قضا", none: "نخوانده", unlogged: "ثبت‌نشده" };
      const skippedDates = new Set(data.skipped_locked_dates || []);
      (spiritualReportPayload?.daily_salah || []).filter((day) => day.locked).forEach((day) => skippedDates.add(day.date_iso));
      const appliedItems = items.filter((item) => !skippedDates.has(item.date_iso));
      invalidateSpiritualDependentCaches();
      applySpiritualReportChanges(appliedItems, spBulkTargetStatus, data.days || []);
      if (!skippedDates.has(currentSpiritualDateIso) && currentSpiritualDateIso >= startDate && currentSpiritualDateIso <= endDate) {
        spBulkPrayerKeys.forEach((key) => applyLocalPrayerStatus(key, spBulkTargetStatus));
      }
      const skippedLabel = skippedDates.size ? `؛ ${toPersianDigits(skippedDates.size)} روز قفل‌شده دست‌نخورده ماند` : "";
      showToast(`${toPersianDigits(appliedItems.length)} نماز روی «${statusNames[spBulkTargetStatus]}» تنظیم ${queued ? "و برای همگام‌سازی ذخیره" : "شد"}${skippedLabel}`, "success");

      if (!data.queued) await loadSpiritualDay(currentSpiritualDateIso);
      } catch (err) {
        showToast(err.message, "error");
      }
    })();
  });

  // Reset Day button
  document.getElementById("btnSpiritualResetDay")?.addEventListener("click", async () => {
    if (!spiritualDayData || !spiritualDayData.page_id) return;
    const day = spiritualDayData;
    if (day.locked || !await askAction("پاک کردن ثبت‌های نماز", `وضعیت هر پنج نماز در ${formatIsoToJalaliDisplay(currentSpiritualDateIso)} به «نخوانده» برمی‌گردد.`, "پاک کردن", { danger: true })) return;
    if (day !== spiritualDayData || day.locked) return;
    haptic("warning");

    try {
      const res = await fetch("/api/spiritual/bulk-reset", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ page_id: spiritualDayData.page_id })
      });
      if (!res.ok) throw new Error("خطا در بازنشانی");
      invalidateSpiritualDependentCaches();
      if (day === spiritualDayData) PRAYER_KEYS.forEach((key) => applyLocalPrayerStatus(key, "none"));
      showToast("وضعیت نمازهای روز بازنشانی شد ⚪", "info");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // Save Notes
  document.getElementById("btnSaveSpiritualNotes")?.addEventListener("click", async () => {
    if (!spiritualDayData || !spiritualDayData.page_id) return;
    const notes = document.getElementById("spiritualNotesInput")?.value || "";
    const day = spiritualDayData;
    const dateIso = currentSpiritualDateIso;
    haptic("light");

    try {
      const res = await fetch("/api/spiritual/update-notes", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ page_id: spiritualDayData.page_id, notes: notes })
      });
      if (!res.ok) throw new Error("خطا در ذخیره یادداشت");
      day.notes = notes;
      invalidateSpiritualDependentCaches();
      if (day === spiritualDayData && dateIso === currentSpiritualDateIso) {
        dataCache.spiritual.set(dateIso, day);
        persistOfflineJson(`/api/spiritual/day?date_iso=${encodeURIComponent(dateIso)}`, day);
      }
      const queued = res.headers.get("X-Offline-Queued") === "1";
      showToast(queued ? "یادداشت در صف همگام‌سازی است" : "یادداشت معنوی ذخیره شد", queued ? "info" : "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // Quran Reading Section
  document.querySelectorAll("[data-quran-offset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-quran-offset]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const offset = parseInt(btn.getAttribute("data-quran-offset"), 10);
      selectedQuranDateIso = getDateFromOffset(offset);
      updateQuranDateBadge(offset);
      haptic("light");
    });
  });

  document.getElementById("formQuranTracker")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const pages = document.getElementById("quranPagesInput")?.value.trim();
    const title = document.getElementById("quranTitleInput")?.value.trim();
    if (!pages) {
      showToast("لطفاً صفحات را وارد کنید", "warning");
      return;
    }

    const btnSubmit = document.getElementById("btnSubmitQuran");
    btnSubmit.disabled = true;
    haptic("medium");

    try {
      const res = await fetch("/api/spiritual/quran/create", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          date_iso: selectedQuranDateIso,
          pages: pages,
          session_name: title || null
        })
      });
      if (!res.ok) throw new Error("خطا در ذخیره تلاوت قرآن");

      if (res.headers.get("X-Offline-Queued") === "1") {
        const localEntry = {
          id: `offline-quran-${Date.now()}`,
          name: title || "تلاوت قرآن",
          pages,
          date_iso: selectedQuranDateIso,
          shamsi_date: formatIsoToJalaliDisplay(selectedQuranDateIso),
          offline_pending: true,
        };
        if (dataCache.quranHistory) {
          dataCache.quranHistory.entries = [localEntry, ...(dataCache.quranHistory.entries || [])];
          await persistOfflineJson("/api/spiritual/quran/history", dataCache.quranHistory);
        } else {
          dataCache.quranHistory = await updateOfflineJson("/api/spiritual/quran/history", (cached) => {
            cached.entries = [localEntry, ...(Array.isArray(cached.entries) ? cached.entries : [])];
            return cached;
          }) || { entries: [localEntry] };
        }
        document.getElementById("quranPagesInput").value = "";
        document.getElementById("quranTitleInput").value = "";
        showToast("جلسه تلاوت قرآن ذخیره شد", "success");
        loadQuranHistory();
        return;
      }

      showToast("جلسه تلاوت قرآن در نوشن ثبت شد! ✨", "success");
      invalidateDataCache("quranHistory");
      document.getElementById("quranPagesInput").value = "";
      document.getElementById("quranTitleInput").value = "";
      loadQuranHistory();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btnSubmit.disabled = false;
    }
  });

  async function loadQuranHistory() {
    const container = document.getElementById("quranHistoryList");
    if (!container) return;

    try {
      let data = dataCache.quranHistory;
      if (!data) {
        const res = await fetch("/api/spiritual/quran/history", { headers: getHeaders() });
        if (!res.ok) throw await loadResponseError(res, "دریافت تاریخچهٔ تلاوت ممکن نشد");
        data = await res.json();
        if (data.error) throw new Error("دریافت تاریخچهٔ تلاوت از نوشن ممکن نشد.");
        dataCache.quranHistory = data;
      }
      const entries = data.entries || [];

      if (entries.length === 0) {
        container.innerHTML = '<div class="loading-state">هنوز رکوردی ثبت نشده است.</div>';
        return;
      }

      container.innerHTML = "";
      entries.forEach((item) => {
        const div = document.createElement("div");
        div.className = "reading-entry stealth-blur-target";
        div.innerHTML = `
          <div>
            <strong>${escapeReportText(item.name || "تلاوت قرآن")}</strong>
            <span>${escapeReportText(toPersianDigits(item.pages))}</span>
            <time>${escapeReportText(toPersianDigits(item.shamsi_date || item.date_iso))}</time>
          </div>
          <button type="button" class="btn-text-action btn-del-quran" aria-label="حذف تلاوت" title="حذف تلاوت"><i data-lucide="trash-2" aria-hidden="true"></i></button>
        `;

        div.querySelector(".btn-del-quran")?.addEventListener("click", async (e) => {
          e.stopPropagation();
          if (await askAction("حذف تلاوت", "این تلاوت از تاریخچه حذف شود؟", "حذف", { danger: true })) {
            await deleteQuranEntry(item.id);
          }
        });

        div.addEventListener("click", () => {
          if (isStealthMode) div.classList.toggle("revealed");
        });

        container.appendChild(div);
      });
    } catch (err) {
      console.error(err);
      renderRetryState(container, loadRequestError(err, "خطا در دریافت لیست جلسات"), loadQuranHistory);
    }
  }

  async function deleteQuranEntry(pageId) {
    try {
      const res = await fetch(`/api/spiritual/quran/delete/${pageId}`, {
        method: "DELETE",
        headers: getHeaders()
      });
      if (!res.ok) throw new Error("خطا در حذف رکورد");
      showToast("رکورد تلاوت قرآن حذف شد", "info");
      invalidateDataCache("quranHistory");
      loadQuranHistory();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  // Spiritual Reports
  function spiritualDateRange(report) {
    const start = String(report?.start_date || "");
    const end = String(report?.end_date || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return [];
    const rows = [];
    const cursor = new Date(`${start}T12:00:00Z`);
    const last = new Date(`${end}T12:00:00Z`);
    while (cursor <= last && rows.length < 370) {
      rows.push(cursor.toISOString().slice(0, 10));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return rows.reverse();
  }

  function persianWeekStart(isoDate) {
    const date = new Date(`${isoDate}T12:00:00Z`);
    const daysFromSaturday = (date.getUTCDay() + 1) % 7;
    date.setUTCDate(date.getUTCDate() - daysFromSaturday);
    return date.toISOString().slice(0, 10);
  }

  function spiritualStatusMeta(status, hasDay) {
    if (!hasDay) return { label: "بدون ثبت", className: "is-unlogged" };
    if (status === "ada") return { label: "اداء", className: "is-ada" };
    if (status === "qaza") return { label: "قضا", className: "is-qaza" };
    if (status === "unlogged") return { label: "ثبت‌نشده", className: "is-unlogged" };
    return { label: "نخوانده", className: "is-none" };
  }

  function selectedSpiritualPrayerKeys() {
    return ["sobh", "zohr", "asr", "maghreb", "eshsa"].filter((key) => spiritualReportPrayers.has(key));
  }

  function recalculateSpiritualReportPayload(report = spiritualReportPayload) {
    if (!report) return;
    const days = Array.isArray(report.daily_salah) ? report.daily_salah : [];
    const prayerKeys = PRAYER_KEYS;
    days.forEach((day) => {
      const statuses = prayerKeys.map((key) => day.prayers?.[key]?.status || "none");
      day.ada_count = statuses.filter((status) => status === "ada").length;
      day.qaza_count = statuses.filter((status) => status === "qaza").length;
      day.completed_count = day.ada_count + day.qaza_count;
      day.progress = day.completed_count / prayerKeys.length;
    });
    report.total_days = days.length;
    report.total_prayers_possible = days.length * prayerKeys.length;
    report.total_ada = days.reduce((sum, day) => sum + Number(day.ada_count || 0), 0);
    report.total_qaza = days.reduce((sum, day) => sum + Number(day.qaza_count || 0), 0);
    report.total_missed = Math.max(0, report.total_prayers_possible - report.total_ada - report.total_qaza);
    report.overall_ada_rate = report.total_prayers_possible
      ? Math.round((report.total_ada / report.total_prayers_possible) * 1000) / 10
      : 0;
    report.perfect_days = days.filter((day) => day.ada_count === prayerKeys.length).length;
    report.prayer_stats = Object.fromEntries(prayerKeys.map((key) => {
      const ada = days.filter((day) => day.prayers?.[key]?.status === "ada").length;
      const qaza = days.filter((day) => day.prayers?.[key]?.status === "qaza").length;
      const missed = days.filter((day) => (day.prayers?.[key]?.status || "none") === "none").length;
      return [key, {
        name: PRAYER_DISPLAY_META[key]?.name || key,
        emoji: PRAYER_DISPLAY_META[key]?.emoji || "🕌",
        ada, qaza, missed,
        rate: days.length ? Math.round((ada / days.length) * 1000) / 10 : 0,
      }];
    }));
  }

  function normalizeLocalReportDay(dateIso, source = null) {
    const day = source ? { ...source, prayers: { ...(source.prayers || {}) } } : { id: "", date_iso: dateIso, prayers: {} };
    day.date_iso = day.date_iso || dateIso;
    ["sobh", "zohr", "asr", "maghreb", "eshsa"].forEach((key) => {
      const status = day.prayers?.[key]?.status || "none";
      day.prayers[key] = {
        ...(day.prayers?.[key] || {}),
        key,
        name: PRAYER_DISPLAY_META[key]?.name || key,
        status,
        checked: status === "ada" || status === "qaza",
        is_ada: status === "ada",
        is_qaza: status === "qaza",
      };
    });
    return day;
  }

  function cacheSpiritualDayFromReport(day) {
    if (!day?.date_iso || !day?.id) return;
    const apiDay = {
      page_id: day.id,
      date_iso: day.date_iso,
      jalali_title: day.shamsi_date || formatIsoToJalaliDisplay(day.date_iso),
      progress_float: Number(day.progress || 0),
      progress_percent: Math.round(Number(day.progress || 0) * 100),
      completed_count: Number(day.completed_count || 0),
      ada_count: Number(day.ada_count || 0),
      qaza_count: Number(day.qaza_count || 0),
      locked: Boolean(day.locked),
      prayers: day.prayers || {},
      notes: day.notes || "",
    };
    dataCache.spiritual.set(day.date_iso, apiDay);
    persistOfflineJson(`/api/spiritual/day?date_iso=${encodeURIComponent(day.date_iso)}`, apiDay);
  }

  function patchSpiritualReport(report, items, targetStatus, updatedDays = []) {
    if (!report) return false;
    const reportDates = new Set(spiritualDateRange(report));
    const relevantItems = items.filter((item) => reportDates.has(item.date_iso));
    const relevantUpdatedDays = updatedDays.filter((day) => reportDates.has(String(day?.date_iso || "")));
    if (!relevantItems.length && !relevantUpdatedDays.length) return false;
    const days = Array.isArray(report.daily_salah)
      ? [...report.daily_salah]
      : [];
    const byDate = new Map(days.map((day) => [String(day.date_iso || ""), normalizeLocalReportDay(day.date_iso, day)]));

    relevantUpdatedDays.forEach((day) => {
      if (day?.date_iso) byDate.set(String(day.date_iso), normalizeLocalReportDay(day.date_iso, day));
    });
    relevantItems.forEach(({ date_iso: dateIso, prayer_key: prayerKey }) => {
      let day = byDate.get(dateIso);
      if (!day) day = normalizeLocalReportDay(dateIso);
      const prayer = day.prayers[prayerKey] || {};
      day.prayers[prayerKey] = {
        ...prayer,
        status: targetStatus,
        checked: targetStatus === "ada" || targetStatus === "qaza",
        is_ada: targetStatus === "ada",
        is_qaza: targetStatus === "qaza",
      };
      byDate.set(dateIso, day);
    });

    report.daily_salah = [...byDate.values()]
      .filter((day) => day.date_iso)
      .sort((a, b) => String(b.date_iso).localeCompare(String(a.date_iso)));
    recalculateSpiritualReportPayload(report);
    return true;
  }

  async function patchCachedSpiritualReports(items, targetStatus, updatedDays = []) {
    try {
      const db = await openOfflineCacheDb();
      const cachedReports = await new Promise((resolve, reject) => {
        const transaction = db.transaction(OFFLINE_CACHE_STORE, "readonly");
        const request = transaction.objectStore(OFFLINE_CACHE_STORE).getAll();
        request.onsuccess = () => resolve((request.result || []).filter((entry) => {
          try {
            return new URL(entry.url).pathname === "/api/spiritual/report";
          } catch (_) {
            return false;
          }
        }));
        request.onerror = () => reject(request.error);
      });

      const patchedEntries = cachedReports.flatMap((entry) => {
        try {
          const payload = JSON.parse(entry.body || "{}");
          if (!patchSpiritualReport(payload.report, items, targetStatus, updatedDays)) return [];
          return [{ ...entry, body: JSON.stringify(payload), updatedAt: Date.now() }];
        } catch (_) {
          return [];
        }
      });

      if (patchedEntries.length) {
        await new Promise((resolve, reject) => {
          const transaction = db.transaction(OFFLINE_CACHE_STORE, "readwrite");
          const store = transaction.objectStore(OFFLINE_CACHE_STORE);
          patchedEntries.forEach((entry) => store.put(entry));
          transaction.oncomplete = resolve;
          transaction.onerror = () => reject(transaction.error);
        });
      }
      db.close();
    } catch (error) {
      console.warn("Could not update cached spiritual reports", error);
    }
  }

  function applySpiritualReportChanges(items, targetStatus, updatedDays = []) {
    spiritualCachePatchQueue = spiritualCachePatchQueue.then(
      () => patchCachedSpiritualReports(items, targetStatus, updatedDays),
      () => patchCachedSpiritualReports(items, targetStatus, updatedDays),
    );
    if (!patchSpiritualReport(spiritualReportPayload, items, targetStatus, updatedDays)) return;
    renderSpiritualPrayerTimeline();
    renderSpiritualReportAnalytics();
    spiritualReportPayload.daily_salah.forEach(cacheSpiritualDayFromReport);
    dataCache.spiritualReports.set(spiritualReportCacheKey, { report: spiritualReportPayload });
    persistOfflineJson(`/api/spiritual/report?${spiritualReportCacheKey}`, { report: spiritualReportPayload });
  }

  function updateSpiritualReportEditbar() {
    const count = spiritualReportSelection.size;
    const countLabel = document.getElementById("spiritualReportSelectionCount");
    if (countLabel) countLabel.textContent = `${toPersianDigits(count)} نماز انتخاب شده`;
    document.querySelectorAll("[data-sp-report-bulk-status], #btnClearSpiritualReportSelection").forEach((button) => {
      button.disabled = count === 0;
    });
  }

  function setSpiritualReportEditMode(enabled) {
    spiritualReportEditMode = Boolean(enabled);
    if (!spiritualReportEditMode) spiritualReportSelection.clear();
    const toggle = document.getElementById("btnToggleSpiritualReportEdit");
    toggle?.classList.toggle("active", spiritualReportEditMode);
    toggle?.setAttribute("aria-pressed", String(spiritualReportEditMode));
    const label = toggle?.querySelector("span");
    if (label) label.textContent = spiritualReportEditMode ? "پایان ویرایش" : "ویرایش";
    const editbar = document.getElementById("spiritualReportEditbar");
    if (editbar) editbar.hidden = !spiritualReportEditMode;
    updateSpiritualReportEditbar();
    renderSpiritualPrayerTimeline();
  }

  function renderQazaDays(container, days, prayerKeys = Object.keys(PRAYER_DISPLAY_META)) {
    if (!container) return;
    const rows = (days || []).map((day) => ({
      date: String(day.date_iso || ""),
      prayers: prayerKeys.filter((key) => day.prayers?.[key]?.status === "qaza"),
    })).filter((row) => row.date && row.prayers.length).sort((a, b) => b.date.localeCompare(a.date));
    container.innerHTML = rows.length ? rows.map((row) => `
      <div class="qaza-report-row">
        <strong>${escapeReportText(formatIsoToJalaliDisplay(row.date))}</strong>
        <span>${row.prayers.map((key) => escapeReportText(PRAYER_DISPLAY_META[key]?.name || key)).join("، ")}</span>
      </div>
    `).join("") : '<div class="report-empty">در این بازه نماز قضایی ثبت نشده است.</div>';
  }

  function renderSpiritualReportAnalytics() {
    const report = spiritualReportPayload;
    const summaryGrid = document.getElementById("spiritualReportSummaryGrid");
    const barsContainer = document.getElementById("spiritualPrayerBarsContainer");
    if (!report || !summaryGrid || !barsContainer) return;

    const prayerKeys = selectedSpiritualPrayerKeys();
    document.getElementById("spiritualPrayerTimeline")?.style.setProperty("--prayer-count", String(prayerKeys.length));
    const pStats = report.prayer_stats || {};
    const totalDays = Number(report.total_days || 0);
    const totalAda = prayerKeys.reduce((sum, key) => sum + Number(pStats[key]?.ada || 0), 0);
    const totalQaza = prayerKeys.reduce((sum, key) => sum + Number(pStats[key]?.qaza || 0), 0);
    const totalPossible = totalDays * prayerKeys.length;
    const adaRate = totalPossible ? Math.round((totalAda / totalPossible) * 1000) / 10 : 0;
    const perfectDays = (report.daily_salah || []).filter((day) => prayerKeys.every(
      (key) => day.prayers?.[key]?.status === "ada"
    )).length;
    const selectionLabel = prayerKeys.length === 5 ? "همه نمازها" : `${toPersianDigits(prayerKeys.length)} نماز انتخابی`;

    summaryGrid.innerHTML = `
      <div class="sp-stat-card">
        <span class="sp-stat-value">${toPersianDigits(adaRate)}٪</span>
        <span class="sp-stat-label">نرخ ادای به‌موقع ${selectionLabel}</span>
      </div>
      <div class="sp-stat-card">
        <span class="sp-stat-value">${toPersianDigits(perfectDays)} روز</span>
        <span class="sp-stat-label">روزهای کامل</span>
      </div>
      <div class="sp-stat-card">
        <span class="sp-stat-value sp-stat-success">${toPersianDigits(totalAda)}</span>
        <span class="sp-stat-label">نمازهای به‌موقع</span>
      </div>
      <div class="sp-stat-card">
        <span class="sp-stat-value sp-stat-warning">${toPersianDigits(totalQaza)}</span>
        <span class="sp-stat-label">نمازهای قضا</span>
      </div>
    `;
    renderQazaDays(document.getElementById("spiritualQazaDays"), report.daily_salah, prayerKeys);

    barsContainer.innerHTML = prayerKeys.map((key) => {
      const item = pStats[key] || {};
      const meta = PRAYER_DISPLAY_META[key] || { name: key, emoji: "🕌" };
      const rate = Number(item.rate || 0);
      return `
        <div class="sp-bar-item">
          <div class="sp-bar-header">
            <span><strong>${meta.name}</strong> <small>${toPersianDigits(item.ada || 0)} به‌موقع · ${toPersianDigits(item.qaza || 0)} قضا</small></span>
            <span class="sp-bar-rate">${toPersianDigits(rate)}٪</span>
          </div>
          <div class="sp-bar-track">
            <div class="sp-bar-fill" style="width:${Math.max(0, Math.min(100, rate))}%;"></div>
          </div>
        </div>`;
    }).join("");
  }

  function renderSpiritualPrayerTimeline() {
    const container = document.getElementById("spiritualPrayerTimeline");
    if (!container) return;
    container.classList.toggle("is-editing", spiritualReportEditMode);
    const report = spiritualReportPayload;
    container.classList.toggle("view-cards", spiritualReportDisplay === "cards");
    container.classList.toggle("view-table", spiritualReportDisplay === "table");
    if (!report) {
      container.innerHTML = '<div class="loading-state">در حال آماده‌سازی نمای نمازها...</div>';
      return;
    }
    const prayerKeys = selectedSpiritualPrayerKeys();
    if (!prayerKeys.length) {
      document.getElementById("spiritualReportPagination")?.setAttribute("hidden", "");
      document.getElementById("spiritualReportPaginationTop")?.setAttribute("hidden", "");
      container.innerHTML = '<div class="report-empty">حداقل یک نماز را برای نمایش انتخاب کن.</div>';
      return;
    }
    const rawDays = new Map((report.daily_salah || []).map((day) => [String(day.date_iso || ""), day]));
    const rows = spiritualDateRange(report).map((dateIso) => ({ dateIso, day: rawDays.get(dateIso) || null })).sort((a, b) => {
      if (spiritualReportSort === "oldest") return a.dateIso.localeCompare(b.dateIso);
      if (spiritualReportSort === "completion") {
        const completed = (row) => prayerKeys.filter((key) => ["ada", "qaza"].includes(row.day?.prayers?.[key]?.status)).length;
        return completed(b) - completed(a) || b.dateIso.localeCompare(a.dateIso);
      }
      return b.dateIso.localeCompare(a.dateIso);
    });
    if (!rows.length) {
      document.getElementById("spiritualReportPagination")?.setAttribute("hidden", "");
      document.getElementById("spiritualReportPaginationTop")?.setAttribute("hidden", "");
      container.innerHTML = '<div class="report-empty">برای این بازه روزی پیدا نشد.</div>';
      return;
    }
    const caption = document.getElementById("spiritualTimelineCaption");
    const showTotal = spiritualReportDisplay === "cards";
    const columns = `minmax(138px, 1.35fr) repeat(${prayerKeys.length}, minmax(78px, .8fr))${showTotal ? " minmax(84px, .7fr)" : ""}`;
    const header = `
      <div class="spiritual-matrix-row spiritual-matrix-head" style="grid-template-columns:${columns}">
        <span>تاریخ</span>
        ${prayerKeys.map((key) => `<span>${escapeReportText(PRAYER_DISPLAY_META[key]?.name || key)}</span>`).join("")}
        ${showTotal ? "<span>جمع</span>" : ""}
      </div>`;
    const rowMarkup = ({ dateIso, day }) => {
      const prayers = day?.prayers || {};
      const locked = Boolean(day?.locked);
      const statuses = prayerKeys.map((key) => spiritualStatusMeta(prayers[key]?.status || "none", Boolean(day)));
      const completed = statuses.filter((status) => status.className === "is-ada" || status.className === "is-qaza").length;
      return `
        <div class="spiritual-matrix-row${locked ? " is-locked" : ""}" style="grid-template-columns:${columns}">
          <span class="spiritual-matrix-date"><strong>${escapeReportText(formatIsoToJalaliDisplay(dateIso))}${locked ? " 🔒" : ""}</strong><small>${escapeReportText(formatIsoToPersianWeekday(dateIso))}</small>${spiritualReportEditMode && !locked ? `<button type="button" class="spiritual-select-day" data-sp-report-select-day="${dateIso}">انتخاب روز</button>` : ""}</span>
          ${statuses.map((status, index) => {
            const prayerKey = prayerKeys[index];
            const selectionKey = `${dateIso}|${prayerKey}`;
            const selected = spiritualReportSelection.has(selectionKey);
            const editAttrs = spiritualReportEditMode && !locked
              ? `role="button" tabindex="0" data-sp-report-prayer-date="${dateIso}" data-sp-report-prayer-key="${prayerKey}" aria-pressed="${selected}"`
              : "";
            const prayerName = PRAYER_DISPLAY_META[prayerKey]?.name || prayerKey;
            return `<span class="spiritual-matrix-status ${status.className}${selected ? " is-selected" : ""}" data-prayer-label="${escapeReportText(prayerName)}" ${editAttrs}><i></i><em>${status.label}</em>${spiritualReportEditMode && !locked ? '<b class="spiritual-selection-marker">✓</b>' : ""}</span>`;
          }).join("")}
          ${showTotal ? `<span class="spiritual-matrix-total" data-total-label="تکمیل">${toPersianDigits(completed)} از ${toPersianDigits(prayerKeys.length)}</span>` : ""}
        </div>`;
    };
    let totalPages = 1;
    let totalItems = rows.length;
    let unitLabel = "روز";
    if (spiritualReportGroup === "week") {
      const weeks = new Map();
      rows.forEach((row) => {
        const key = persianWeekStart(row.dateIso);
        if (!weeks.has(key)) weeks.set(key, []);
        weeks.get(key).push(row);
      });
      const weekEntries = [...weeks.entries()];
      totalItems = weekEntries.length;
      unitLabel = "هفته";
      totalPages = Math.max(1, Math.ceil(totalItems / spiritualReportPageSize));
      spiritualReportPage = Math.min(Math.max(1, spiritualReportPage), totalPages);
      const pageWeeks = weekEntries.slice((spiritualReportPage - 1) * spiritualReportPageSize, spiritualReportPage * spiritualReportPageSize);
      container.innerHTML = pageWeeks.map(([weekStart, weekRows]) => {
        const oldest = weekRows[weekRows.length - 1]?.dateIso || weekStart;
        const newest = weekRows[0]?.dateIso || weekStart;
        return `<section class="spiritual-week-group">
          <header><strong>هفتهٔ ${escapeReportText(formatIsoToJalaliDisplay(weekStart))}</strong><span>${escapeReportText(formatIsoToJalaliDisplay(oldest))} تا ${escapeReportText(formatIsoToJalaliDisplay(newest))}</span></header>
          <div class="spiritual-matrix-scroll">${header}${weekRows.map(rowMarkup).join("")}</div>
        </section>`;
      }).join("");
    } else {
      totalPages = Math.max(1, Math.ceil(rows.length / spiritualReportPageSize));
      spiritualReportPage = Math.min(Math.max(1, spiritualReportPage), totalPages);
      const pageRows = rows.slice((spiritualReportPage - 1) * spiritualReportPageSize, spiritualReportPage * spiritualReportPageSize);
      container.innerHTML = `<div class="spiritual-matrix-scroll">${header}${pageRows.map(rowMarkup).join("")}</div>`;
    }
    if (caption) caption.textContent = `${toPersianDigits(rows.length)} روز، ${toPersianDigits(prayerKeys.length)} نوع نماز · ${toPersianDigits(totalItems)} ${unitLabel}`;
    const paginationOptions = {
      container: document.getElementById("spiritualReportPagination"), page: spiritualReportPage, totalPages,
      totalItems, pageSize: spiritualReportPageSize, unitLabel,
      onPage: (nextPage) => { spiritualReportPage = nextPage; renderSpiritualPrayerTimeline(); }, scrollTarget: "spiritualPrayerTimeline",
    };
    renderPagedNavigation(paginationOptions);
    renderPagedNavigation({ ...paginationOptions, container: document.getElementById("spiritualReportPaginationTop") });
  }

  const allowedSpiritualPageSizes = [7, 14, 30, 60];
  if (!allowedSpiritualPageSizes.includes(spiritualReportPageSize)) spiritualReportPageSize = 7;
  function setSpiritualReportPageSize(nextValue) {
    const nextSize = Number(nextValue);
    spiritualReportPageSize = allowedSpiritualPageSizes.includes(nextSize) ? nextSize : 7;
    localStorage.setItem("notionyar_spiritual_report_page_size", String(spiritualReportPageSize));
    spiritualPageSize.value = String(spiritualReportPageSize);
    spiritualReportPage = 1;
    renderSpiritualPrayerTimeline();
  }

  const spiritualPageSize = document.getElementById("spiritualReportPageSize");
  spiritualPageSize.addEventListener("change", () => setSpiritualReportPageSize(spiritualPageSize.value));
  setSpiritualReportPageSize(spiritualReportPageSize);
  const spiritualSortInput = document.getElementById("spiritualReportSort");
  const spiritualSortDropdown = document.getElementById("spiritualReportSortDropdown");
  const spiritualSortTrigger = document.getElementById("spiritualReportSortTrigger");
  const spiritualSortMenu = document.getElementById("spiritualReportSortMenu");
  const spiritualSortSelected = document.getElementById("spiritualReportSortSelected");
  const setSpiritualSort = (value) => {
    spiritualReportSort = ["newest", "oldest", "completion"].includes(value) ? value : "newest";
    if (spiritualSortInput) {
      spiritualSortInput.value = spiritualReportSort;
      spiritualSortInput.setAttribute("value", spiritualReportSort);
    }
    const activeOption = spiritualSortMenu?.querySelector(`[data-value="${spiritualReportSort}"]`);
    if (spiritualSortSelected) spiritualSortSelected.textContent = activeOption?.textContent.trim() || "جدیدترین";
    spiritualSortMenu?.querySelectorAll("[data-value]").forEach((item) => item.classList.toggle("active", item === activeOption));
    localStorage.setItem("notionyar_spiritual_report_sort", spiritualReportSort);
    spiritualReportPage = 1;
    renderSpiritualPrayerTimeline();
  };
  setSpiritualSort(spiritualReportSort);
  spiritualSortTrigger?.addEventListener("click", (event) => {
    event.stopPropagation();
    if (spiritualSortDropdown.classList.contains("open")) closeDropdown(spiritualSortDropdown);
    else openDropdown(spiritualSortDropdown, spiritualSortTrigger);
  });
  spiritualSortMenu?.addEventListener("click", (event) => {
    const option = event.target.closest("[data-value]");
    if (!option) return;
    setSpiritualSort(option.dataset.value);
    closeDropdown(spiritualSortDropdown);
  });
  document.addEventListener("click", (event) => {
    if (!spiritualSortDropdown?.contains(event.target)) closeDropdown(spiritualSortDropdown);
  });

  document.querySelectorAll("[data-sp-report-group]").forEach((button) => {
    button.addEventListener("click", () => {
      spiritualReportGroup = button.dataset.spReportGroup || "day";
      spiritualReportPage = 1;
      document.querySelectorAll("[data-sp-report-group]").forEach((item) => item.classList.toggle("active", item === button));
      renderSpiritualPrayerTimeline();
      haptic("light");
    });
  });

  document.querySelectorAll("[data-sp-report-display]").forEach((button) => {
    button.classList.toggle("active", button.dataset.spReportDisplay === spiritualReportDisplay);
    button.addEventListener("click", () => {
      spiritualReportDisplay = button.dataset.spReportDisplay || "cards";
      localStorage.setItem("notionyar_spiritual_report_display", spiritualReportDisplay);
      document.querySelectorAll("[data-sp-report-display]").forEach((item) => item.classList.toggle("active", item === button));
      renderSpiritualPrayerTimeline();
      haptic("light");
    });
  });

  const spiritualReportFullscreenTarget = document.querySelector("#spiritual-sub-report > .card");
  function syncSpiritualFullscreenButton(active) {
    spiritualReportFullscreenTarget?.classList.toggle("spiritual-report-fullscreen", Boolean(active));
    const button = document.getElementById("btnSpiritualReportFullscreen");
    if (button) {
      button.innerHTML = `<i data-lucide="${active ? "minimize" : "maximize-2"}"></i>`;
      button.title = active ? "خروج از تمام‌صفحه" : "تمام‌صفحه";
      button.setAttribute("aria-label", button.title);
    }
    refreshIconography();
  }

  async function toggleSpiritualReportFullscreen() {
    if (!spiritualReportFullscreenTarget) return;
    try {
      if (document.fullscreenElement === spiritualReportFullscreenTarget) {
        await document.exitFullscreen();
        return;
      }
      if (spiritualReportFullscreenTarget.classList.contains("spiritual-report-fullscreen") && !document.fullscreenElement) {
        syncSpiritualFullscreenButton(false);
        return;
      }
      if (!spiritualReportFullscreenTarget.requestFullscreen) {
        syncSpiritualFullscreenButton(true);
        return;
      }
      if (document.fullscreenElement !== spiritualReportFullscreenTarget) {
        if (document.fullscreenElement) await document.exitFullscreen();
        await spiritualReportFullscreenTarget.requestFullscreen();
      }
    } catch (error) {
      syncSpiritualFullscreenButton(!spiritualReportFullscreenTarget.classList.contains("spiritual-report-fullscreen"));
    }
  }

  document.getElementById("btnSpiritualReportFullscreen")?.addEventListener("click", toggleSpiritualReportFullscreen);
  document.addEventListener("fullscreenchange", () => {
    const active = document.fullscreenElement === spiritualReportFullscreenTarget;
    syncSpiritualFullscreenButton(active);
  });

  function setSpiritualAnalysisSection(section) {
    spiritualAnalysisSection = ["timeline", "summary", "rates"].includes(section) ? section : "timeline";
    document.querySelectorAll("[data-sp-analysis-section]").forEach((button) => button.classList.toggle("active", button.dataset.spAnalysisSection === spiritualAnalysisSection));
    document.querySelectorAll("[data-sp-analysis-panel]").forEach((panel) => {
      if (panel.dataset.spAnalysisPanel !== "timeline") panel.hidden = false;
      panel.classList.toggle("analysis-panel-hidden", panel.dataset.spAnalysisPanel !== spiritualAnalysisSection);
    });
  }
  document.querySelectorAll("[data-sp-analysis-section]").forEach((button) => button.addEventListener("click", () => {
    setSpiritualAnalysisSection(button.dataset.spAnalysisSection);
    haptic("light");
  }));
  setSpiritualAnalysisSection(spiritualAnalysisSection);
  const spiritualReportOptions = document.querySelector(".spiritual-report-options");
  if (spiritualReportOptions && window.matchMedia("(max-width: 600px)").matches) spiritualReportOptions.open = false;

  document.getElementById("spiritualPrayerFilter")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-sp-prayer]");
    if (!button) return;
    const key = button.dataset.spPrayer;
    if (spiritualReportPrayers.has(key) && spiritualReportPrayers.size === 1) {
      showToast("حداقل یک نماز باید انتخاب بماند", "warning");
      return;
    }
    if (spiritualReportPrayers.has(key)) spiritualReportPrayers.delete(key);
    else spiritualReportPrayers.add(key);
    const active = spiritualReportPrayers.has(key);
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
    renderSpiritualPrayerTimeline();
    renderSpiritualReportAnalytics();
  });

  function toggleSpiritualReportCell(dateIso, prayerKey) {
    if (!spiritualReportEditMode || !dateIso || !prayerKey) return;
    const selectionKey = `${dateIso}|${prayerKey}`;
    if (spiritualReportSelection.has(selectionKey)) spiritualReportSelection.delete(selectionKey);
    else spiritualReportSelection.add(selectionKey);
    updateSpiritualReportEditbar();
    renderSpiritualPrayerTimeline();
    haptic("light");
  }

  document.getElementById("btnToggleSpiritualReportEdit")?.addEventListener("click", () => {
    setSpiritualReportEditMode(!spiritualReportEditMode);
    haptic("light");
  });

  document.getElementById("btnClearSpiritualReportSelection")?.addEventListener("click", () => {
    spiritualReportSelection.clear();
    updateSpiritualReportEditbar();
    renderSpiritualPrayerTimeline();
  });

  document.getElementById("spiritualPrayerTimeline")?.addEventListener("click", (event) => {
    const dayButton = event.target.closest("[data-sp-report-select-day]");
    if (dayButton) {
      const dateIso = dayButton.dataset.spReportSelectDay;
      const dayKeys = selectedSpiritualPrayerKeys().map((key) => `${dateIso}|${key}`);
      const allSelected = dayKeys.every((key) => spiritualReportSelection.has(key));
      dayKeys.forEach((key) => allSelected ? spiritualReportSelection.delete(key) : spiritualReportSelection.add(key));
      updateSpiritualReportEditbar();
      renderSpiritualPrayerTimeline();
      haptic("light");
      return;
    }
    const cell = event.target.closest("[data-sp-report-prayer-date][data-sp-report-prayer-key]");
    if (cell) toggleSpiritualReportCell(cell.dataset.spReportPrayerDate, cell.dataset.spReportPrayerKey);
  });

  document.getElementById("spiritualPrayerTimeline")?.addEventListener("keydown", (event) => {
    if (!['Enter', ' '].includes(event.key)) return;
    const cell = event.target.closest("[data-sp-report-prayer-date][data-sp-report-prayer-key]");
    if (!cell) return;
    event.preventDefault();
    toggleSpiritualReportCell(cell.dataset.spReportPrayerDate, cell.dataset.spReportPrayerKey);
  });

  document.querySelectorAll("[data-sp-report-bulk-status]").forEach((button) => {
    button.addEventListener("click", async () => {
      const targetStatus = button.dataset.spReportBulkStatus;
      const items = [...spiritualReportSelection].map((key) => {
        const separator = key.indexOf("|");
        return { date_iso: key.slice(0, separator), prayer_key: key.slice(separator + 1) };
      }).filter((item) => item.date_iso && item.prayer_key);
      if (!items.length) return;

      document.querySelectorAll("[data-sp-report-bulk-status]").forEach((item) => { item.disabled = true; });
      try {
        const res = await fetch("/api/spiritual/bulk-status", {
          method: "POST",
          headers: getHeaders(),
          body: JSON.stringify({ items, target_status: targetStatus }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || "تغییر گروهی نمازها انجام نشد");
        const queued = data.queued === true || res.headers.get("X-Offline-Queued") === "1";
        const skippedDates = new Set(data.skipped_locked_dates || []);
        (spiritualReportPayload?.daily_salah || []).filter((day) => day.locked).forEach((day) => skippedDates.add(day.date_iso));
        const appliedItems = items.filter((item) => !skippedDates.has(item.date_iso));
        invalidateSpiritualDependentCaches();
        spiritualReportSelection.clear();
        applySpiritualReportChanges(appliedItems, targetStatus, data.days || []);
        updateSpiritualReportEditbar();
        const statusTitle = { ada: "اداء", qaza: "قضا", none: "نخوانده", unlogged: "ثبت‌نشده" }[targetStatus] || targetStatus;
        const skippedLabel = skippedDates.size ? `؛ ${toPersianDigits(skippedDates.size)} روز قفل‌شده رد شد` : "";
        showToast(`${toPersianDigits(appliedItems.length)} نماز روی «${statusTitle}» تنظیم ${queued ? "و برای همگام‌سازی ذخیره" : "شد"}${skippedLabel}`, "success");
      } catch (error) {
        showToast(error.message || "خطا در تغییر نمازها", "error");
        updateSpiritualReportEditbar();
      }
    });
  });

  document.querySelectorAll("[data-sp-report-period]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-sp-report-period]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const period = btn.getAttribute("data-sp-report-period");
      spiritualReportPage = 1;
      spiritualReportSelection.clear();
      updateSpiritualReportEditbar();
      const range = document.getElementById("spiritualReportCustomRange");
      if (range) range.hidden = period !== "custom";
      if (period !== "custom") loadSpiritualReport(period);
      else updateAnalyticsCustomRangeLabels("spiritual");
      haptic("light");
    });
  });

  async function loadSpiritualReport(period = "7d") {
    const summaryGrid = document.getElementById("spiritualReportSummaryGrid");
    const barsContainer = document.getElementById("spiritualPrayerBarsContainer");
    const timeline = document.getElementById("spiritualPrayerTimeline");
    if (!summaryGrid || !barsContainer || !timeline) return;

    summaryGrid.innerHTML = '<div class="loading-state">در حال محاسبه آمار معنوی...</div>';
    barsContainer.innerHTML = '<div class="loading-state">در حال بارگذاری تفکیک نمازها...</div>';
    timeline.innerHTML = '<div class="loading-state">در حال آماده‌سازی نمای نمازها...</div>';
    const qazaDays = document.getElementById("spiritualQazaDays");
    if (qazaDays) qazaDays.innerHTML = '<div class="loading-state">در حال دریافت نمازهای قضا...</div>';

    try {
      const query = new URLSearchParams({ period });
      if (period === "custom" && customSpiritualReportStartDate && customSpiritualReportEndDate) {
        query.set("start_date", customSpiritualReportStartDate);
        query.set("end_date", customSpiritualReportEndDate);
      }
      const cacheKey = query.toString();
      spiritualReportPeriod = period;
      spiritualReportCacheKey = cacheKey;
      let data = dataCache.spiritualReports.get(cacheKey);
      if (!data) {
        const res = await fetch(`/api/spiritual/report?${cacheKey}`, { headers: getHeaders() });
        if (!res.ok) throw await loadResponseError(res, "خطا در بارگذاری گزارش");
        data = await res.json();
        if (data.error) throw new Error("دریافت گزارش معنوی از نوشن ممکن نشد.");
        dataCache.spiritualReports.set(cacheKey, data);
      }
      const rep = data.report || {};
      spiritualReportPayload = rep;
      renderSpiritualPrayerTimeline();
      renderSpiritualReportAnalytics();
    } catch (err) {
      console.error(err);
      spiritualReportPayload = null;
      document.getElementById("spiritualReportPagination")?.setAttribute("hidden", "");
      document.getElementById("spiritualReportPaginationTop")?.setAttribute("hidden", "");
      const message = loadRequestError(err, "خطا در بارگذاری گزارش معنوی");
      [summaryGrid, barsContainer, timeline].forEach((panel) => renderRetryState(panel, message, () => loadSpiritualReport(period)));
      renderRetryState(qazaDays, message, () => loadSpiritualReport(period));
    }
  }


  // ==========================================
  // 12. UNIFIED REPORTS CENTER
  // ==========================================
  function escapeReportText(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  const ADVANCED_PRAYER_META = {
    sobh: { label: "🌅 صبح", name: "صبح" },
    zohr: { label: "☀️ ظهر", name: "ظهر" },
    asr: { label: "🌤️ عصر", name: "عصر" },
    maghreb: { label: "🌇 مغرب", name: "مغرب" },
    eshsa: { label: "🌌 عشاء", name: "عشاء" },
  };
  const ADVANCED_PRAYER_STATUS = {
    ada: { label: "اداء", className: "is-success", icon: "🟢" },
    qaza: { label: "قضا", className: "is-warning", icon: "🟡" },
    none: { label: "نخوانده", className: "is-alert", icon: "⚪" },
    unlogged: { label: "ثبت‌نشده", className: "is-muted", icon: "◌" },
  };

  function setAdvancedDropdownOptions(id, options, preferredValue = "") {
    const select = document.getElementById(id);
    select.replaceChildren(...options.map(({ value, label }) => new Option(toPersianDigits(label), value)));
    if (options.some(({ value }) => value === preferredValue)) select.value = preferredValue;
  }

  function getAdvancedItemOptions(domain) {
    if (domain === "habit") {
      return [
        { value: "", label: "همه عادت‌ها" },
        ...((currentReportData?.habits?.matrix?.habit_rankings || []).map((item) => ({
          value: item.key,
          label: `${item.info?.emoji || "🎯"} ${item.info?.fa || item.key}`,
        }))),
      ];
    }
    if (domain === "prayer") {
      return [
        { value: "", label: "هر کدام از نمازها" },
        ...Object.entries(ADVANCED_PRAYER_META).map(([value, item]) => ({ value, label: item.label })),
      ];
    }
    if (domain === "quran") return [{ value: "", label: "📖 تلاوت قرآن" }];
    const lifeTypes = currentReportData?.life?.available_types || currentReportData?.life?.breakdown || [];
    return [
      { value: "", label: "همه فعالیت‌ها" },
      ...(lifeTypes.map((item) => ({
        value: item.name,
        label: `${item.emoji || "🌱"} ${item.name}`,
      }))),
    ];
  }

  function getAdvancedConditionOptions(domain) {
    if (domain === "habit") return [
      { value: "missing", label: "ثبت نشده" },
      { value: "completed", label: "انجام شده" },
      { value: "failed", label: "انجام نشده" },
      { value: "full", label: "کامل" },
      { value: "partial", label: "نیمه‌کامل" },
      { value: "light", label: "سبک" },
      { value: "with_reason", label: "با دلیل انجام نشده" },
      { value: "without_reason", label: "بدون دلیل انجام نشده" },
    ];
    if (domain === "prayer") return [
      { value: "qaza", label: "قضا شده" },
      { value: "none", label: "خوانده نشده" },
      { value: "not_ada", label: "اداء نشده (قضا یا نخوانده)" },
      { value: "ada", label: "اداء شده" },
      { value: "perfect", label: "همه نمازها اداء" },
    ];
    if (domain === "quran") return [
      { value: "missing", label: "تلاوت ثبت نشده" },
      { value: "exists", label: "تلاوت ثبت شده" },
    ];
    return [
      { value: "missing", label: "فعالیت ثبت نشده" },
      { value: "exists", label: "فعالیت ثبت شده" },
    ];
  }

  function configureAdvancedReportFilters(resetValues = false) {
    const domain = document.getElementById("advancedDomain")?.value || "life";
    const currentItem = resetValues ? "" : (document.getElementById("advancedItem")?.value || "");
    const currentCondition = resetValues ? "" : (document.getElementById("advancedCondition")?.value || "");
    setAdvancedDropdownOptions("advancedItem", getAdvancedItemOptions(domain), currentItem);
    setAdvancedDropdownOptions("advancedCondition", getAdvancedConditionOptions(domain), currentCondition);
    renderAdvancedMultiControls(domain, resetValues);
    renderAdvancedReportResults();
  }

  function renderAdvancedMultiControls(domain, resetValues = false) {
    const itemField = document.getElementById("advancedItemField");
    const conditionField = document.getElementById("advancedConditionField");
    const lifePanel = document.getElementById("advancedLifeMultiPanel");
    const prayerPanel = document.getElementById("advancedPrayerRulesPanel");
    if (itemField) itemField.hidden = domain === "life" || domain === "prayer";
    if (conditionField) conditionField.hidden = domain === "prayer";
    if (lifePanel) lifePanel.hidden = domain !== "life";
    if (prayerPanel) prayerPanel.hidden = domain !== "prayer";

    if (domain === "life") {
      const options = getAdvancedItemOptions("life").filter((option) => option.value);
      if (resetValues) advancedLifeSelections = [];
      advancedLifeSelections = advancedLifeSelections.filter((value) => options.some((option) => option.value === value));
      const target = document.getElementById("advancedLifeChoices");
      if (target) {
        target.innerHTML = options.map((option) => `
          <button type="button" class="advanced-choice${advancedLifeSelections.includes(option.value) ? " active" : ""}" data-advanced-life-value="${escapeReportText(option.value)}" aria-pressed="${advancedLifeSelections.includes(option.value)}">
            ${escapeReportText(toPersianDigits(option.label))}
          </button>`).join("");
      }
      document.querySelectorAll("[data-advanced-life-match]").forEach((button) => {
        button.classList.toggle("active", button.dataset.advancedLifeMatch === advancedLifeMatch);
        button.setAttribute("aria-pressed", String(button.dataset.advancedLifeMatch === advancedLifeMatch));
      });
    }

    if (domain === "prayer") {
      if (resetValues || !Object.keys(advancedPrayerRulesState).length) {
        advancedPrayerRulesState = Object.fromEntries(
          Object.keys(ADVANCED_PRAYER_META).map((key) => [key, { enabled: false, status: "qaza" }])
        );
      }
      const target = document.getElementById("advancedPrayerRules");
      if (target) {
        target.innerHTML = Object.entries(ADVANCED_PRAYER_META).map(([key, meta]) => {
          const rule = advancedPrayerRulesState[key] || { enabled: false, status: "qaza" };
          const selected = rule.enabled ? rule.status : "";
          const options = [["", "بدون شرط"], ["ada", "ادا"], ["qaza", "قضا"], ["none", "نخوانده"], ["unlogged", "ثبت‌نشده"]];
          return `<label class="prayer-rule-select">${escapeReportText(meta.label)}
            <select data-prayer-rule="${key}">
              ${options.map(([value, label]) => `<option value="${value}" ${value === selected ? "selected" : ""}>${label}</option>`).join("")}
            </select>
          </label>`;
        }).join("");
      }
      document.querySelectorAll("[data-advanced-prayer-match]").forEach((button) => {
        button.classList.toggle("active", button.dataset.advancedPrayerMatch === advancedPrayerMatch);
        button.setAttribute("aria-pressed", String(button.dataset.advancedPrayerMatch === advancedPrayerMatch));
      });
    }
  }

  function getEnabledPrayerRules() {
    return Object.entries(advancedPrayerRulesState)
      .filter(([, rule]) => rule.enabled)
      .map(([key, rule]) => ({ key, status: rule.status }));
  }

  function habitConditionMatches(status, condition) {
    const value = String(status || "");
    if (condition === "missing") return !value;
    if (condition === "completed") return /^[123]-/.test(value);
    if (condition === "failed") return /^[45]-/.test(value);
    if (condition === "full") return value.startsWith("1-");
    if (condition === "partial") return value.startsWith("2-");
    if (condition === "light") return value.startsWith("3-");
    if (condition === "with_reason") return value.startsWith("4-");
    if (condition === "without_reason") return value.startsWith("5-");
    return false;
  }

  function advancedDayMatches(day, domain, item, condition) {
    if (domain === "habit") {
      const statuses = day.habit_statuses || {};
      const values = item
        ? [statuses[item]]
        : getAdvancedItemOptions("habit").filter((option) => option.value).map((option) => statuses[option.value]);
      return values.some((status) => habitConditionMatches(status, condition));
    }
    if (domain === "prayer") {
      const statuses = day.prayer_statuses || {};
      const rules = getEnabledPrayerRules();
      if (rules.length) {
        const matches = rules.map((rule) => (statuses[rule.key] || "none") === rule.status);
        return advancedPrayerMatch === "all" ? matches.every(Boolean) : matches.some(Boolean);
      }
      return false;
    }
    if (domain === "quran") {
      return condition === "exists" ? Number(day.quran_count || 0) > 0 : Number(day.quran_count || 0) === 0;
    }
    const types = day.life_types || [];
    if (advancedLifeSelections.length) {
      const presence = advancedLifeSelections.map((value) => types.includes(value));
      const matches = condition === "exists" ? presence : presence.map((value) => !value);
      return advancedLifeMatch === "all" ? matches.every(Boolean) : matches.some(Boolean);
    }
    const exists = item ? types.includes(item) : Number(day.life_count || 0) > 0;
    return condition === "exists" ? exists : !exists;
  }

  function advancedDaySeverity(day) {
    const prayerStatuses = Object.values(day.prayer_statuses || {});
    const missingHabits = Object.values(day.habit_statuses || {}).filter((status) => !status).length;
    return prayerStatuses.filter((status) => status === "none").length * 4
      + prayerStatuses.filter((status) => status === "qaza").length * 2
      + missingHabits
      + (Number(day.life_count || 0) === 0 ? 1 : 0)
      + (Number(day.quran_count || 0) === 0 ? 1 : 0);
  }

  function advancedDayBadges(day, domain, item) {
    if (domain === "prayer") {
      const selectedRules = getEnabledPrayerRules();
      const keys = selectedRules.length ? selectedRules.map((rule) => rule.key) : (item ? [item] : Object.keys(ADVANCED_PRAYER_META));
      return keys.map((key) => {
        const status = day.prayer_statuses?.[key] || "none";
        const meta = ADVANCED_PRAYER_STATUS[status] || ADVANCED_PRAYER_STATUS.none;
        return `<span class="advanced-day-badge ${meta.className}">${meta.icon} ${escapeReportText(ADVANCED_PRAYER_META[key]?.name || key)}: ${meta.label}</span>`;
      }).join("");
    }
    if (domain === "habit") {
      const labels = new Map(getAdvancedItemOptions("habit").map((option) => [option.value, option.label]));
      const keys = item ? [item] : [...labels.keys()].filter(Boolean);
      const missingKeys = keys.filter((key) => !day.habit_statuses?.[key]);
      const visibleKeys = item ? keys : missingKeys.slice(0, 4);
      const badges = visibleKeys.map((key) => {
        const status = day.habit_statuses?.[key];
        return `<span class="advanced-day-badge ${status ? "is-success" : "is-alert"}">${escapeReportText(toPersianDigits(labels.get(key) || key))}: ${escapeReportText(status || "ثبت نشده")}</span>`;
      });
      if (!item && missingKeys.length > visibleKeys.length) badges.push(`<span class="advanced-day-badge is-alert">+${toPersianDigits(missingKeys.length - visibleKeys.length)} مورد دیگر</span>`);
      return badges.join("") || '<span class="advanced-day-badge is-success">همه عادت‌ها ثبت شده‌اند</span>';
    }
    if (domain === "quran") {
      return `<span class="advanced-day-badge ${day.quran_count ? "is-success" : "is-alert"}">📖 ${day.quran_count ? `${toPersianDigits(day.quran_count)} جلسه تلاوت` : "بدون تلاوت"}</span>`;
    }
    const types = day.life_types || [];
    if (!types.length) return '<span class="advanced-day-badge is-alert">بدون ثبت روزمرگی</span>';
    const visibleTypes = advancedLifeSelections.length ? types.filter((type) => advancedLifeSelections.includes(type)) : types;
    return (visibleTypes.length ? visibleTypes : types).map((type) => `<span class="advanced-day-badge is-success">🌱 ${escapeReportText(toPersianDigits(type))}</span>`).join("");
  }

  function renderAdvancedReportResults() {
    const target = document.getElementById("advancedReportResults");
    if (!target) return;
    const timeline = currentReportData?.daily_timeline || [];
    const domain = document.getElementById("advancedDomain")?.value || "life";
    const item = document.getElementById("advancedItem")?.value || "";
    const condition = document.getElementById("advancedCondition")?.value || "missing";
    const sort = document.getElementById("advancedSort")?.value || "newest";
    let itemLabel = document.getElementById("advancedItem").selectedOptions[0]?.textContent || "همه موارد";
    let conditionLabel = document.getElementById("advancedCondition").selectedOptions[0]?.textContent || "شرط انتخابی";
    if (domain === "life" && advancedLifeSelections.length) {
      itemLabel = advancedLifeSelections.join("، ");
      conditionLabel = `${conditionLabel} · ${advancedLifeMatch === "all" ? "همه موارد" : "حداقل یکی"}`;
    }
    if (domain === "prayer") {
      const rules = getEnabledPrayerRules();
      itemLabel = rules.length
        ? rules.map((rule) => `${ADVANCED_PRAYER_META[rule.key]?.name}: ${ADVANCED_PRAYER_STATUS[rule.status]?.label || rule.status}`).join("، ")
        : "نمازی انتخاب نشده";
      conditionLabel = rules.length ? (advancedPrayerMatch === "all" ? "همه شروط" : "حداقل یک شرط") : "وضعیت حداقل یک نماز را انتخاب کن";
    }
    const rows = timeline.filter((day) => advancedDayMatches(day, domain, item, condition));
    rows.sort((a, b) => {
      if (sort === "oldest") return String(a.date_iso).localeCompare(String(b.date_iso));
      if (sort === "severity") return advancedDaySeverity(b) - advancedDaySeverity(a) || String(b.date_iso).localeCompare(String(a.date_iso));
      return String(b.date_iso).localeCompare(String(a.date_iso));
    });
    advancedFilteredDays = rows;
    target.dataset.view = advancedReportView;
    const count = document.getElementById("advancedResultCount");
    const summary = document.getElementById("advancedResultSummary");
    if (count) count.textContent = `${toPersianDigits(rows.length)} روز`;
    if (summary) summary.textContent = toPersianDigits(` با شرط «${itemLabel}، ${conditionLabel}»`);
    if (!timeline.length) {
      target.innerHTML = '<div class="report-empty">داده‌ای برای این بازه دریافت نشده است.</div>';
      return;
    }
    if (!rows.length) {
      target.innerHTML = '<div class="report-empty">هیچ روزی با این ترکیب فیلتر پیدا نشد.</div>';
      return;
    }
    const prayerRuleStatuses = getEnabledPrayerRules().map((rule) => rule.status);
    const dangerCondition = ["missing", "none", "not_ada", "failed", "without_reason"].includes(condition)
      || (domain === "prayer" && prayerRuleStatuses.includes("none"));
    const warningCondition = condition === "qaza" || condition === "with_reason"
      || (domain === "prayer" && prayerRuleStatuses.includes("qaza"));
    const statusColor = dangerCondition ? "var(--danger-color)" : warningCondition ? "var(--warning-color)" : "var(--success-color)";
    target.innerHTML = rows.map((day) => `
      <article class="advanced-day-card" style="--advanced-status-color:${statusColor}">
        <div class="advanced-day-card-header">
          <strong>${escapeReportText(formatIsoToPersianWeekday(day.date_iso))}</strong>
          <time datetime="${escapeReportText(day.date_iso)}">${escapeReportText(formatIsoToJalaliDisplay(day.date_iso))}</time>
        </div>
        <div class="advanced-day-badges">${advancedDayBadges(day, domain, item)}</div>
      </article>`).join("");
  }

  function applyAdvancedReportPreset(preset) {
    const presets = {
      "life-missing": { domain: "life", item: "", condition: "missing" },
      "habit-missing": { domain: "habit", item: "", condition: "missing" },
      "prayer-qaza": { domain: "prayer", item: "", condition: "qaza" },
      "prayer-none": { domain: "prayer", item: "", condition: "none" },
      "quran-missing": { domain: "quran", item: "", condition: "missing" },
    };
    const selected = presets[preset];
    if (!selected) return;
    advancedLifeSelections = [];
    advancedLifeMatch = "any";
    advancedPrayerMatch = "any";
    advancedPrayerRulesState = Object.fromEntries(
      Object.keys(ADVANCED_PRAYER_META).map((key) => [key, {
        enabled: selected.domain === "prayer",
        status: selected.condition === "none" ? "none" : "qaza",
      }])
    );
    document.getElementById("advancedDomain").value = selected.domain;
    setAdvancedDropdownOptions("advancedItem", getAdvancedItemOptions(selected.domain), selected.item);
    setAdvancedDropdownOptions("advancedCondition", getAdvancedConditionOptions(selected.domain), selected.condition);
    renderAdvancedMultiControls(selected.domain, false);
    renderAdvancedReportResults();
  }

  function selectReportPreset(button = null) {
    presetFilter.value = button?.dataset.advancedPreset || "";
    setSegmentSelection(document.querySelectorAll("[data-advanced-preset]"), button);
  }

  function initAdvancedReportExplorer() {
    selectReportPreset();
    document.querySelector(".advanced-filter-grid").addEventListener("change", (event) => {
      selectReportPreset();
      if (event.target.id === "advancedDomain") configureAdvancedReportFilters(true);
      else renderAdvancedReportResults();
      haptic("selection");
    });
    document.querySelectorAll("[data-advanced-preset]").forEach((button) => {
      button.addEventListener("click", () => {
        selectReportPreset(button);
        applyAdvancedReportPreset(button.dataset.advancedPreset);
        haptic("light");
      });
    });
    document.querySelectorAll("[data-advanced-view]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.classList.contains("active")));
      button.addEventListener("click", () => {
        advancedReportView = button.dataset.advancedView || "cards";
        setSegmentSelection(document.querySelectorAll("[data-advanced-view]"), button);
        renderAdvancedReportResults();
      });
    });
    document.getElementById("advancedLifeChoices")?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-advanced-life-value]");
      if (!button) return;
      const value = button.dataset.advancedLifeValue;
      advancedLifeSelections = advancedLifeSelections.includes(value)
        ? advancedLifeSelections.filter((item) => item !== value)
        : [...advancedLifeSelections, value];
      button.classList.toggle("active", advancedLifeSelections.includes(value));
      button.setAttribute("aria-pressed", String(advancedLifeSelections.includes(value)));
      selectReportPreset();
      renderAdvancedReportResults();
    });
    document.querySelectorAll("[data-advanced-life-match]").forEach((button) => {
      button.addEventListener("click", () => {
        advancedLifeMatch = button.dataset.advancedLifeMatch || "any";
        setSegmentSelection(document.querySelectorAll("[data-advanced-life-match]"), button);
        selectReportPreset();
        renderAdvancedReportResults();
      });
    });
    document.getElementById("advancedPrayerRules").addEventListener("change", (event) => {
      const key = event.target.dataset.prayerRule;
      if (!advancedPrayerRulesState[key]) return;
      const status = event.target.value;
      advancedPrayerRulesState[key] = { enabled: Boolean(status), status };
      selectReportPreset();
      renderAdvancedReportResults();
    });
    document.querySelectorAll("[data-advanced-prayer-match]").forEach((button) => {
      button.addEventListener("click", () => {
        advancedPrayerMatch = button.dataset.advancedPrayerMatch || "any";
        setSegmentSelection(document.querySelectorAll("[data-advanced-prayer-match]"), button);
        selectReportPreset();
        renderAdvancedReportResults();
      });
    });
    document.getElementById("btnExportAdvancedReport")?.addEventListener("click", () => {
      if (!advancedFilteredDays.length) {
        showToast("نتیجه‌ای برای خروجی گرفتن وجود ندارد", "warning");
        return;
      }
      const rows = [
        ["date", "habit_percent", "life_types", "sobh", "zohr", "asr", "maghreb", "eshsa", "quran_sessions"],
        ...advancedFilteredDays.map((day) => [
          formatIsoToJalaliDisplay(day.date_iso),
          toPersianDigits(day.habit_pct),
          (day.life_types || []).join(" | "),
          ...["sobh", "zohr", "asr", "maghreb", "eshsa"].map((key) => day.prayer_statuses?.[key] || "none"),
          toPersianDigits(day.quran_count || 0),
        ]),
      ];
      const csv = "\uFEFF" + rows.map((row) => row.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `notionyar-advanced-${currentReportPeriod}.csv`;
      link.click();
      URL.revokeObjectURL(url);
      showToast("خروجی فیلترشده آماده شد", "success");
    });
    configureAdvancedReportFilters(true);
  }

  function renderReportRows(target, items, valueLabel, color = "var(--button-color)") {
    if (!target) return;
    if (!items.length) {
      target.innerHTML = '<div class="report-empty">برای این بازه داده‌ای ثبت نشده است.</div>';
      return;
    }
    target.innerHTML = items.map((item) => `
      <div class="report-list-row">
        <span class="report-list-name">${escapeReportText(item.label)}</span>
        <div class="report-list-track"><div class="report-list-fill" style="width:${Math.max(0, Math.min(100, item.pct || 0))}%;background:${color}"></div></div>
        <span class="report-list-value">${escapeReportText(valueLabel(item))}</span>
      </div>
    `).join("");
  }

  function renderReportsDashboard(data) {
    currentReportData = data;
    const summary = data.summary || {};
    const period = data.period || {};
    const habits = data.habits || {};
    const matrix = habits.matrix || {};
    const streaks = habits.streaks || {};
    const spiritual = data.spiritual || {};

    const caption = document.getElementById("reportsPeriodCaption");
    if (caption) {
      const rangeName = period.label || periodPicker.selectedOptions[0]?.textContent || "بازهٔ انتخابی";
      caption.textContent = period.start_date && period.end_date
        ? `${rangeName}، از ${formatIsoToJalaliDisplay(period.start_date)} تا ${formatIsoToJalaliDisplay(period.end_date)}`
        : rangeName;
    }

    const warnings = document.getElementById("reportsWarnings");
    const warningItems = data.warnings || [];
    if (warnings) {
      warnings.hidden = warningItems.length === 0;
      warnings.innerHTML = warningItems.map((item) => `<div>• ${escapeReportText(item)}</div>`).join("");
    }

    const kpis = document.getElementById("reportsKpiGrid");
    if (kpis) {
      kpis.innerHTML = `
        <div class="report-kpi" style="--kpi-color:var(--success-color)">
          <div class="report-kpi-top"><span>مداومت عادت‌ها</span><span class="report-kpi-icon"><i data-lucide="circle-check-big"></i></span></div>
          <strong>${toPersianDigits(summary.habit_consistency_pct || 0)}٪</strong>
          <small>${toPersianDigits(summary.habit_logged_days || 0)} روز دارای ثبت</small>
        </div>
        <div class="report-kpi" style="--kpi-color:var(--info-color)">
          <div class="report-kpi-top"><span>ثبت‌های روزمرگی</span><span class="report-kpi-icon"><i data-lucide="notebook-pen"></i></span></div>
          <strong>${toPersianDigits(summary.life_records || 0)}</strong>
          <small>در ${toPersianDigits(summary.life_active_days || 0)} روز فعال</small>
        </div>
        <div class="report-kpi" style="--kpi-color:var(--warning-color)">
          <div class="report-kpi-top"><span>نماز ادای به‌موقع</span><span class="report-kpi-icon"><i data-lucide="clock-3"></i></span></div>
          <strong>${toPersianDigits(summary.prayer_ada_rate || 0)}٪</strong>
          <small>${toPersianDigits(spiritual.perfect_days || 0)} روز کامل</small>
        </div>
        <div class="report-kpi" style="--kpi-color:var(--purple-color)">
          <div class="report-kpi-top"><span>جلسات تلاوت</span><span class="report-kpi-icon"><i data-lucide="book-open-text"></i></span></div>
          <strong>${toPersianDigits(summary.quran_sessions || 0)}</strong>
          <small>جلسه در بازه انتخابی</small>
        </div>
      `;
    }

    const timeline = [...(data.daily_timeline || [])].sort((a, b) => String(b.date_iso).localeCompare(String(a.date_iso)));
    const chart = document.getElementById("reportsDailyChart");
    if (chart) {
      const maxLife = Math.max(1, ...timeline.map((day) => Number(day.life_count || 0)));
      chart.innerHTML = timeline.length ? timeline.map((day) => {
        const lifeHeight = Math.round((Number(day.life_count || 0) / maxLife) * 100);
        const prayerHeight = Math.round((Number(day.prayer_ada || 0) / 5) * 100);
        const shortDate = String(formatIsoToJalaliDisplay(day.date_iso)).split(" ")[0];
        return `
          <div class="report-chart-day" title="${escapeReportText(day.date_label)} | عادت ${toPersianDigits(day.habit_pct)}٪ | ${toPersianDigits(day.life_count)} روزمرگی | ${toPersianDigits(day.prayer_ada)} نماز اداء">
            <div class="report-chart-bars">
              <i class="report-chart-bar habit" style="height:${Math.max(2, Number(day.habit_pct || 0))}%"></i>
              <i class="report-chart-bar life" style="height:${Math.max(2, lifeHeight)}%"></i>
              <i class="report-chart-bar prayer" style="height:${Math.max(2, prayerHeight)}%"></i>
            </div>
            <span class="report-chart-label">${toPersianDigits(shortDate)}</span>
          </div>`;
      }).join("") : "";
      chart.scrollLeft = chart.scrollWidth;
    }

    document.getElementById("reportsDailyTablePanel").hidden = timeline.length === 0;
    document.getElementById("reportsDailyTable").innerHTML = timeline.map((day) => `
      <tr>
        <th scope="row">${escapeReportText(formatIsoToJalaliDisplay(day.date_iso))}</th>
        <td>${toPersianDigits(day.habit_pct || 0)}٪</td>
        <td>${toPersianDigits(day.life_count || 0)}</td>
        <td>${toPersianDigits(day.prayer_ada || 0)}</td>
      </tr>
    `).join("");
    document.getElementById("reportsDailyFeedback").textContent = timeline.length ? "" : "داده‌ای برای نمایش روند وجود ندارد.";
    document.getElementById("btnExportReports").disabled = timeline.length === 0;

    const overall = streaks.overall || {};
    const habitStats = document.getElementById("reportsHabitStats");
    if (habitStats) {
      habitStats.innerHTML = `
        <div class="report-mini-stat"><strong>${toPersianDigits(overall.current || 0)}</strong><span>زنجیره فعلی</span></div>
        <div class="report-mini-stat"><strong>${toPersianDigits(overall.best || 0)}</strong><span>بهترین زنجیره</span></div>
        <div class="report-mini-stat"><strong>${toPersianDigits(matrix.total_completed || 0)}</strong><span>انجام موفق</span></div>`;
    }
    const habitRows = (matrix.habit_rankings || []).map((item) => ({
      label: `${item.info?.emoji || ""} ${item.info?.fa || item.key}`,
      pct: Math.round(item.pct || 0),
    })).sort((a, b) => b.pct - a.pct).slice(0, 7);
    renderReportRows(
      document.getElementById("reportsHabitRanking"),
      habitRows,
      (item) => `${toPersianDigits(item.pct)}٪`,
      "var(--success-color)"
    );

    const lifeRows = (data.life?.breakdown || []).map((item) => ({
      label: `${item.emoji || ""} ${item.name}`,
      pct: item.pct || 0,
      count: item.count || 0,
    })).sort((a, b) => b.count - a.count).slice(0, 8);
    renderReportRows(
      document.getElementById("reportsLifeBreakdown"),
      lifeRows,
      (item) => toPersianDigits(item.count),
      "var(--info-color)"
    );

    const spiritualStats = document.getElementById("reportsSpiritualStats");
    if (spiritualStats) {
      spiritualStats.innerHTML = `
        <div class="report-mini-stat"><strong style="color:var(--success-color)">${toPersianDigits(spiritual.total_ada || 0)}</strong><span>اداء</span></div>
        <div class="report-mini-stat"><strong style="color:var(--warning-color)">${toPersianDigits(spiritual.total_qaza || 0)}</strong><span>قضاء</span></div>
        <div class="report-mini-stat"><strong style="color:var(--danger-color)">${toPersianDigits(spiritual.total_missed || 0)}</strong><span>ثبت‌نشده</span></div>`;
    }
    const prayerContainer = document.getElementById("reportsPrayerBreakdown");
    const prayerStats = spiritual.prayer_stats || {};
    if (prayerContainer) {
      const prayerIcons = { sobh: "sunrise", zohr: "sun", asr: "cloud-sun", maghreb: "sunset", eshsa: "moon" };
      prayerContainer.innerHTML = Object.keys(prayerStats).length ? ["sobh", "zohr", "asr", "maghreb", "eshsa"].map((key) => {
        const item = prayerStats[key] || {};
        return `<div class="prayer-report-item">
          <span><i data-lucide="${prayerIcons[key]}"></i>${escapeReportText(item.name || key)}</span>
          <strong>${toPersianDigits(item.rate || 0)}٪</strong>
          <small>${toPersianDigits(item.ada || 0)} اداء · ${toPersianDigits(item.qaza || 0)} قضاء</small>
        </div>`;
      }).join("") : '<div class="report-empty">برای این بازه گزارش نماز موجود نیست.</div>';
    }
    renderQazaDays(document.getElementById("reportsQazaDays"), spiritual.daily_salah);

    configureAdvancedReportFilters(false);
  }

  let reportsRequestId = 0;
  const reportPeriodButtons = [...document.querySelectorAll("[data-report-period]")];
  const reportCaption = document.getElementById("reportsPeriodCaption");
  const reportsLoading = document.getElementById("reportsLoading");
  const reportsLayout = document.querySelector("#tab-reports .reports-layout");

  async function loadReportsDashboard(period = currentReportPeriod) {
    const requestId = ++reportsRequestId;
    const periodButton = reportPeriodButtons.find((button) => button.dataset.reportPeriod === period);
    currentReportPeriod = period;
    periodPicker.value = period;
    setSegmentSelection(reportPeriodButtons, periodButton);
    const kpis = document.getElementById("reportsKpiGrid");
    if (dataCache.reports.has(period)) {
      reportsLoading.hidden = true;
      reportsLayout.removeAttribute("aria-busy");
      renderReportsDashboard(dataCache.reports.get(period));
      return;
    }
    currentReportData = null;
    document.getElementById("btnExportReports").disabled = true;
    document.getElementById("reportsWarnings").hidden = true;
    reportCaption.textContent = periodButton?.textContent.trim() || "بازهٔ انتخابی";
    reportsLayout.setAttribute("aria-busy", "true");
    reportsLoading.hidden = false;
    try {
      const response = await fetch(`/api/reports/dashboard?period=${encodeURIComponent(period)}`, { headers: getHeaders() });
      if (!response.ok) throw await loadResponseError(response, "گزارش دریافت نشد");
      const data = await response.json();
      if (requestId !== reportsRequestId) return;
      dataCache.reports.set(period, data);
      renderReportsDashboard(data);
    } catch (error) {
      if (requestId !== reportsRequestId) return;
      console.error(error);
      const message = loadRequestError(error, "دریافت گزارش ممکن نشد");
      document.getElementById("reportsDailyChart").replaceChildren();
      document.getElementById("reportsDailyTablePanel").hidden = true;
      [kpis, ...["reportsDailyFeedback", "reportsHabitStats", "reportsHabitRanking", "reportsLifeBreakdown", "reportsSpiritualStats", "reportsPrayerBreakdown", "reportsQazaDays", "advancedReportResults"].map((id) => document.getElementById(id))]
        .forEach((panel) => renderRetryState(panel, message, () => loadReportsDashboard(period)));
    } finally {
      if (requestId === reportsRequestId) {
        reportsLoading.hidden = true;
        reportsLayout.removeAttribute("aria-busy");
      }
    }
  }

  setSegmentSelection(reportPeriodButtons, reportPeriodButtons.find((button) => button.dataset.reportPeriod === currentReportPeriod));
  reportPeriodButtons.forEach((button) => {
    button.addEventListener("click", () => {
      loadReportsDashboard(button.dataset.reportPeriod);
      haptic("light");
    });
  });

  const reportSectionButtons = document.querySelectorAll("[data-report-section-target]");
  reportSectionButtons.forEach((button) => {
    button.setAttribute("aria-pressed", String(button.classList.contains("active")));
    button.addEventListener("click", () => {
      const target = button.dataset.reportSectionTarget || "overview";
      setSegmentSelection(reportSectionButtons, button);
      document.querySelectorAll("[data-report-section]").forEach((panel) => {
        panel.hidden = panel.dataset.reportSection !== target;
      });
      document.getElementById("tab-reports")?.scrollIntoView({ behavior: "smooth", block: "start" });
      haptic("light");
    });
  });

  document.getElementById("btnRefreshReports")?.addEventListener("click", () => {
    networkRefreshUntil = Date.now() + 10000;
    dataCache.reports.delete(currentReportPeriod);
    loadReportsDashboard(currentReportPeriod);
  });

  document.getElementById("btnExportReports")?.addEventListener("click", () => {
    const rows = currentReportData?.daily_timeline || [];
    if (!rows.length) {
      showToast("داده‌ای برای خروجی گرفتن وجود ندارد", "warning");
      return;
    }
    const csvRows = [
      ["date", "habit_percent", "life_records", "prayer_ada", "prayer_qaza", "quran_sessions"],
      ...rows.map((row) => [row.date_iso, row.habit_pct, row.life_count, row.prayer_ada, row.prayer_qaza, row.quran_count]),
    ];
    const csv = "\uFEFF" + csvRows.map((row) => row.join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `notionyar-report-${currentReportPeriod}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    showToast("خروجی گزارش آماده شد", "success");
  });

  // ==========================================
  // NOTES LIBRARY
  // ==========================================
  let notesLastRequestUrl = "";
  let notesRequestId = 0;

  function updateNoteDateControl(value) {
    const input = document.getElementById("noteDate");
    const label = document.getElementById("noteDateLabel");
    const iso = String(value || "").slice(0, 10);
    if (input) input.value = iso;
    if (label) label.textContent = iso ? formatIsoToJalaliDisplay(iso) : "انتخاب تاریخ شمسی";
  }

  function updateNoteChoiceSummary(name) {
    const inputs = Array.from(document.querySelectorAll(`input[name="${name}"]`));
    const details = inputs[0]?.closest(".note-choice-dropdown");
    const label = details?.dataset.label || (name === "note-type" ? "نوع یادداشت" : "نویسنده یا منبع");
    const count = inputs.filter((input) => input.checked).length;
    const text = details?.querySelector("summary span");
    if (text) text.textContent = count ? `${label} (${toPersianDigits(count)})` : label;
  }

  function noteOptionLabel(option) {
    return String(option?.name || "").trim();
  }

  function localizeNoteLabel(value) {
    return String(value || "").replace(/\bNotes\b/gi, "یادداشت‌ها").replace(/\bNote\b/gi, "یادداشت");
  }

  function fillNotesSelect(selectId, options, emptyLabel) {
    const select = document.getElementById(selectId);
    if (!select) return;
    select.innerHTML = `<option value="">${escapeReportText(emptyLabel)}</option>` + (options || []).map((item) => {
      const name = noteOptionLabel(item);
      return `<option value="${escapeReportText(name)}">${escapeReportText(localizeNoteLabel(name))}</option>`;
    }).join("");
  }

  function renderNoteInlineChoices(containerId, options, inputName) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = (options || []).map((item) => {
      const name = noteOptionLabel(item);
      const label = localizeNoteLabel(name);
      return `<label class="note-inline-choice"><input type="checkbox" name="${inputName}" value="${escapeReportText(name)}"><span dir="${isPersianNoteText(label) ? "rtl" : "ltr"}">${escapeReportText(label)}</span></label>`;
    }).join("");
  }

  function renderNoteTagChoices(filter = "") {
    const container = document.getElementById("noteTagChoices");
    if (!container || !notesSchemaData) return;
    const query = filter.trim().toLocaleLowerCase("fa");
    const liveSelection = Array.from(container.querySelectorAll('input[name="note-tag"]:checked')).map((input) => input.value);
    const selected = new Set(liveSelection.length ? liveSelection : (activeNoteDetail?.tag_ids || []));
    const tags = (notesSchemaData.tags || []).filter((tag) => !query || String(tag.name || "").toLocaleLowerCase("fa").includes(query));
    container.innerHTML = tags.map((tag) => `
      <label class="note-tag-choice">
        <input type="checkbox" name="note-tag" value="${escapeReportText(tag.id)}" ${selected.has(tag.id) ? "checked" : ""}>
        <span>${escapeReportText(localizeNoteLabel(tag.name))}</span>
      </label>`).join("") || '<div class="report-empty">تگی مطابق جست‌وجو پیدا نشد.</div>';
    updateNoteTagSelectionSummary();
  }

  function updateNoteTagSelectionSummary() {
    const count = document.querySelectorAll('input[name="note-tag"]:checked').length;
    const summary = document.getElementById("noteTagSelectionSummary");
    if (summary) summary.textContent = count ? `${toPersianDigits(count)} مورد انتخاب شده` : "بدون تگ";
  }

  function renderTagTreeNode(node, depth = 0) {
    const children = node.children || [];
    return `<div class="notes-tag-node ${depth === 0 ? "notes-tag-root" : ""} ${children.length ? "collapsed" : ""}" data-tag-node="${escapeReportText(node.id)}">
      <button type="button" data-note-tag="${escapeReportText(node.id)}" title="${escapeReportText(node.description || node.name)}">
        <span class="tag-expand" data-tag-expand>${children.length ? '<i data-lucide="chevron-down"></i>' : '<i data-lucide="tag"></i>'}</span>
        <span class="tag-name">${escapeReportText(localizeNoteLabel(node.name))}</span>
        ${node.note_count !== null && node.note_count !== undefined ? `<span class="tag-count">${toPersianDigits(node.note_count)} یادداشت</span>` : ""}
        <span class="tag-edit" data-tag-edit="${escapeReportText(node.id)}" title="ویرایش موضوع"><i data-lucide="pencil"></i></span>
      </button>
      ${children.length ? `<div class="notes-tag-children">${children.map((child) => renderTagTreeNode(child, depth + 1)).join("")}</div>` : ""}
    </div>`;
  }

  function renderNotesTagTree() {
    const tree = document.getElementById("notesTagTree");
    if (!tree || !notesSchemaData) return;
    tree.innerHTML = (notesSchemaData.tag_tree || []).map((node) => renderTagTreeNode(node, 0)).join("") || '<div class="report-empty">ساختار تگی یافت نشد.</div>';
    syncActiveNotesTag();
    refreshIconography();
  }

  function syncNotesTopicBrowser() {
    const browser = document.getElementById("notesTagSidebar");
    if (!browser) return;
    browser.hidden = notesCurrentView !== "tags";
  }

  function syncActiveNotesTag() {
    document.querySelectorAll("[data-note-tag]").forEach((button) => {
      button.classList.toggle("active", (button.dataset.noteTag || "") === notesSelectedTagId);
    });
    const active = (notesSchemaData?.tags || []).find((tag) => tag.id === notesSelectedTagId);
    const badge = document.getElementById("notesActiveTag");
    if (badge) {
      badge.hidden = !active;
      badge.textContent = active ? `# ${active.name}` : "";
    }
  }

  function renderNotesTagFilters() {
    const container = document.getElementById("notesTagFilterChoices");
    if (!container) return;
    const tags = notesSchemaData?.tags || [];
    container.innerHTML = tags.map((tag) => `<label class="note-filter-chip"><input type="checkbox" value="${escapeReportText(tag.id)}" ${notesFilterTagIds.has(tag.id) ? "checked" : ""}><span>${escapeReportText(localizeNoteLabel(tag.name))}</span></label>`).join("") || '<span class="report-empty">موضوعی تعریف نشده است.</span>';
    const summary = document.getElementById("notesTagFilterSummary");
    if (summary) summary.textContent = notesFilterTagIds.size ? `${toPersianDigits(notesFilterTagIds.size)} موضوع` : "همه موضوع‌ها";
  }

  const notionOptionColors = ["default", "gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];

  function renderNoteSchemaManager() {
    const field = document.getElementById("noteSchemaField")?.value || "statuses";
    const rows = document.getElementById("noteSchemaOptionRows");
    if (!rows || !notesSchemaData) return;
    rows.innerHTML = (notesSchemaData[field] || []).map((option) => `<div class="note-schema-option-row"><input type="text" value="${escapeReportText(option.name)}" maxlength="80" aria-label="نام گزینه"><select aria-label="رنگ گزینه">${notionOptionColors.map((color) => `<option value="${color}" ${color === (option.color || "default") ? "selected" : ""}>${color}</option>`).join("")}</select><button type="button" class="btn-icon" data-remove-schema-option aria-label="حذف گزینه"><i data-lucide="trash-2"></i></button></div>`).join("");
    refreshIconography();
  }

  async function saveNoteSchemaOptions() {
    const field = document.getElementById("noteSchemaField")?.value || "statuses";
    const options = Array.from(document.querySelectorAll("#noteSchemaOptionRows .note-schema-option-row")).map((row) => ({ name: row.querySelector("input")?.value.trim() || "", color: row.querySelector("select")?.value || "default" })).filter((item) => item.name);
    if (!options.length) return showToast("حداقل یک گزینه نگه دار", "warning");
    const button = document.getElementById("btnSaveNoteSchemaOptions");
    if (button) button.disabled = true;
    try {
      const response = await fetch("/api/notes/schema/options", { method: "PUT", headers: { ...getHeaders(), "Content-Type": "application/json" }, body: JSON.stringify({ field, options }) });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || "ذخیره گزینه‌ها ممکن نشد");
      notesSchemaData = null;
      await loadNotesSchema(true);
      await loadNotes({ reset: true, force: true });
      showToast("گزینه‌های دیتابیس ذخیره شدند", "success");
    } catch (error) {
      showToast(error.message || "ذخیره گزینه‌ها ممکن نشد", "error");
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function loadNotesSchema(force = false) {
    if (notesSchemaData && !force) return notesSchemaData;
    const response = await fetch("/api/notes/schema", { headers: getHeaders() });
    if (!response.ok) throw new Error("ساختار یادداشت‌ها دریافت نشد");
    notesSchemaData = await response.json();
    fillNotesSelect("notesStatusFilter", notesSchemaData.statuses, "همه وضعیت‌ها");
    fillNotesSelect("notesTypeFilter", notesSchemaData.types, "همه نوع‌ها");
    fillNotesSelect("notesAuthorFilter", notesSchemaData.authors, "همه منابع");
    fillNotesSelect("noteStatus", notesSchemaData.statuses, "بدون وضعیت");
    renderNoteInlineChoices("noteTypeChoices", notesSchemaData.types, "note-type");
    renderNoteInlineChoices("noteAuthorChoices", notesSchemaData.authors, "note-author");
    renderNotesTagTree();
    renderNoteTagChoices();
    renderNotesTagFilters();
    renderNoteSchemaManager();
    return notesSchemaData;
  }

  function notesFilterValues() {
    const status = document.getElementById("notesStatusFilter")?.value || "";
    const type = document.getElementById("notesTypeFilter")?.value || "";
    const author = document.getElementById("notesAuthorFilter")?.value || "";
    return {
      search: document.getElementById("notesSearch")?.value.trim() || "",
      statuses: status ? [status] : [],
      types: type ? [type] : [],
      authors: author ? [author] : [],
      sort: document.getElementById("notesSort")?.value || "edited_desc",
      pageSize: Number(document.getElementById("notesPageSize")?.value || 20),
      archived: Boolean(document.getElementById("notesArchivedFilter")?.checked),
      tagIds: Array.from(notesFilterTagIds),
    };
  }

  function buildNotesUrl(cursor = notesCursor) {
    const filters = notesFilterValues();
    const params = new URLSearchParams({ sort: filters.sort, page_size: String(filters.pageSize), archived: String(filters.archived) });
    if (filters.search) params.set("search", filters.search);
    filters.statuses.forEach((value) => params.append("status_filter", value));
    filters.types.forEach((value) => params.append("type_filter", value));
    filters.authors.forEach((value) => params.append("author_filter", value));
    filters.tagIds.forEach((value) => params.append("tag_filter", value));
    if (notesSelectedTagId) params.set("tag_id", notesSelectedTagId);
    if (notesCurrentView === "favorites") params.set("favorite", "true");
    if (notesCurrentView === "review") params.append("status_filter", "To Review");
    if (cursor) params.set("cursor", cursor);
    return `/api/notes?${params.toString()}`;
  }

  function formatNoteTime(value) {
    if (!value) return "";
    try {
      return new Intl.DateTimeFormat("fa-IR", { dateStyle: "medium" }).format(new Date(value));
    } catch (_) {
      return toPersianDigits(String(value).slice(0, 10));
    }
  }

  function notesCardFields() {
    const saved = localStorage.getItem("notionyar_notes_card_fields");
    return new Set(saved === null ? ["status", "types", "tags", "date", "flags"] : saved.split(",").filter(Boolean));
  }

  function applyNotesLayout(nextLayout, persist = false) {
    const layout = ["list", "grid", "compact"].includes(nextLayout) ? nextLayout : "list";
    const list = document.getElementById("notesList");
    if (list) list.dataset.layout = layout;
    document.querySelectorAll("[data-notes-layout]").forEach((button) => {
      const active = button.dataset.notesLayout === layout;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    if (persist) localStorage.setItem("notionyar_notes_layout", layout);
    return layout;
  }

  function isPersianNoteText(value) {
    const text = String(value || "");
    const rtl = (text.match(/[\u0600-\u06ff]/g) || []).length;
    const latin = (text.match(/[A-Za-z]/g) || []).length;
    return rtl >= latin;
  }

  function renderNotesList() {
    const list = document.getElementById("notesList");
    if (!list) return;
    applyNotesLayout(localStorage.getItem("notionyar_notes_layout") || list.dataset.layout || "list");
    const activeTag = (notesSchemaData?.tags || []).find((tag) => tag.id === notesSelectedTagId);
    const title = document.getElementById("notesResultTitle");
    const titleMap = { all: "همه یادداشت‌ها", tags: "یادداشت‌های موضوع", review: "نیازمند بررسی", favorites: "یادداشت‌های برگزیده" };
    if (title) title.textContent = activeTag?.name || titleMap[notesCurrentView] || titleMap.all;
    const count = document.getElementById("notesResultCount");
    if (count) count.textContent = `${toPersianDigits(notesItems.length)} مورد در این صفحه`;
    if (!notesItems.length) {
      list.innerHTML = notesFilterValues().search
        ? '<div class="report-empty">یادداشتی با این عنوان پیدا نشد.</div>'
        : '<div class="report-empty">یادداشتی برای نمایش وجود ندارد.</div>';
      renderNotesPagination();
      return;
    }
    const tagLimit = Number(localStorage.getItem("notionyar_notes_tag_limit") || document.getElementById("notesTagLimit")?.value || 3);
    const cardFields = notesCardFields();
    list.innerHTML = notesItems.map((note) => {
      const icons = [note.favorite ? "heart" : "", note.pin ? "map-pin" : "", note.private ? "shield-check" : "", note.archived ? "archive-restore" : ""].filter(Boolean);
      const meta = [
        ...(cardFields.has("status") && note.status ? [note.status] : []),
        ...(cardFields.has("types") ? (note.types || []).slice(0, 2) : []),
        ...(cardFields.has("authors") ? (note.authors || []).slice(0, 2) : []),
      ].filter(Boolean).map(localizeNoteLabel);
      const visibleTags = tagLimit >= 99 ? (note.tags || []) : (note.tags || []).slice(0, Math.max(0, tagLimit));
      const direction = isPersianNoteText(note.title) ? "rtl" : "ltr";
      return `<button type="button" dir="${direction}" class="note-list-item note-list-${direction}" data-note-id="${escapeReportText(note.id)}">
        <span class="note-item-main">
          <span class="note-item-title-row"><strong class="note-item-title">${escapeReportText(note.title)}</strong>${cardFields.has("flags") && icons.length ? `<span class="note-item-flags">${icons.map((icon) => `<i data-lucide="${icon}"></i>`).join("")}</span>` : ""}</span>
          <span class="note-item-meta">${meta.map((value, index) => `<span class="note-meta-badge ${index === 0 ? "note-status-badge" : ""}">${escapeReportText(value)}</span>`).join("")}</span>
          ${cardFields.has("tags") && tagLimit > 0 ? `<span class="note-item-tags">${visibleTags.map((tag) => `<span class="note-tag-badge">${escapeReportText(localizeNoteLabel(tag.name))}</span>`).join("")}${(note.tags || []).length > visibleTags.length ? `<span class="note-tag-badge note-tag-more">+${toPersianDigits(note.tags.length - visibleTags.length)}</span>` : ""}</span>` : ""}
        </span>
        ${cardFields.has("date") ? `<time class="note-item-time" datetime="${escapeReportText(note.last_edited_time || "")}">${formatNoteTime(note.last_edited_time)}</time>` : ""}
      </button>`;
    }).join("");
    renderNotesPagination();
    refreshIconography();
  }

  function renderNotesPagination() {
    const page = notesCursorStack.length + 1;
    ["notesPaginationTop", "notesPagination"].forEach((id) => {
      const container = document.getElementById(id);
      if (!container) return;
      container.hidden = !notesCursorStack.length && !notesNextCursor;
      container.innerHTML = `<button type="button" class="btn-step" data-notes-page="prev" ${notesCursorStack.length ? "" : "disabled"}><i data-lucide="chevron-right"></i><span>قبلی</span></button><span>صفحه ${toPersianDigits(page)}</span><button type="button" class="btn-step" data-notes-page="next" ${notesNextCursor ? "" : "disabled"}><span>بعدی</span><i data-lucide="chevron-left"></i></button>`;
    });
  }

  function updateNotesFilterSummary() {
    const values = notesFilterValues();
    const active = values.statuses.length + values.types.length + values.authors.length + values.tagIds.length + Number(values.archived) + Number(Boolean(notesSelectedTagId));
    const summary = document.getElementById("notesFilterSummary");
    if (summary) summary.textContent = active ? `${toPersianDigits(active)} فیلتر فعال` : "بدون فیلتر";
  }

  function notesLoadingSkeleton() {
    return `<div class="notes-loading-skeleton" aria-label="در حال آماده‌سازی یادداشت‌ها">
      ${Array.from({ length: 5 }, (_, index) => `<div class="notes-skeleton-row" style="--skeleton-delay:${index * 70}ms"><span></span><small></small></div>`).join("")}
    </div>`;
  }

  function applyNotesPageData(data, url) {
    notesItems = data.items || [];
    notesNextCursor = data.next_cursor || null;
    dataCache.notes.set(url, data);
    updateNotesFilterSummary();
    syncActiveNotesTag();
    renderNotesList();
    scheduleVisibleNotePrefetch(notesItems);
  }

  function scheduleVisibleNotePrefetch(items) {
    if (!navigator.onLine) return;
    const ids = (items || []).map((note) => note.id).filter((id) => id && !String(id).startsWith("offline-note-") && !dataCache.noteDetails.has(id)).slice(0, 5);
    if (!ids.length) return;
    const prefetch = async () => {
      for (const noteId of ids) {
        try {
          const response = await fetch(`/api/notes/${encodeURIComponent(noteId)}`, { headers: { ...getHeaders(), "X-NotionYar-Prime": "1" } });
          if (response.ok) dataCache.noteDetails.set(noteId, await response.json());
        } catch (_) {
          break;
        }
      }
    };
    if ("requestIdleCallback" in window) window.requestIdleCallback(prefetch, { timeout: 1800 });
    else window.setTimeout(prefetch, 500);
  }

  async function loadNotes({ reset = false, force = false } = {}) {
    const requestId = ++notesRequestId;
    if (reset) {
      notesCursor = null;
      notesNextCursor = null;
      notesCursorStack = [];
    }
    const list = document.getElementById("notesList");
    if (list && !notesSchemaData) list.innerHTML = notesLoadingSkeleton();
    try {
      await loadNotesSchema(force);
      if (requestId !== notesRequestId) return;
      if (force) networkRefreshUntil = Date.now() + 10000;
      const url = buildNotesUrl();
      notesLastRequestUrl = url;
      if (!force && dataCache.notes.has(url)) {
        applyNotesPageData(dataCache.notes.get(url), url);
        return;
      }
      if (list) list.innerHTML = notesLoadingSkeleton();
      const response = await fetch(url, { headers: getHeaders() });
      if (!response.ok) throw new Error("دریافت یادداشت‌ها ممکن نشد");
      const data = await response.json();
      if (requestId === notesRequestId) applyNotesPageData(data, url);
    } catch (error) {
      if (requestId !== notesRequestId) return;
      console.error(error);
      renderRetryState(list, "دریافت یادداشت‌ها ممکن نشد", () => loadNotes({ force: true }));
    }
  }

  async function initNotesLibrary() {
    if (notesSchemaData && notesItems.length) return;
    await loadNotes({ reset: true });
  }

  function setCheckedValues(name, values) {
    const selected = new Set(values || []);
    document.querySelectorAll(`input[name="${name}"]`).forEach((input) => { input.checked = selected.has(input.value); });
    updateNoteChoiceSummary(name);
    if (name === "note-tag") updateNoteTagSelectionSummary();
  }

  function blockTypeLabel(type) {
    return ({ paragraph: "پاراگراف", heading_1: "عنوان ۱", heading_2: "عنوان ۲", heading_3: "عنوان ۳", bulleted_list_item: "فهرست", numbered_list_item: "فهرست شماره‌ای", to_do: "کار", quote: "نقل‌قول", callout: "توضیح", code: "کد", image: "تصویر", file: "فایل", pdf: "PDF", video: "ویدیو", audio: "صدا", bookmark: "نشانک", embed: "محتوای تعبیه‌شده", link_preview: "پیش‌نمایش لینک", child_database: "دیتابیس", child_page: "صفحه", table: "جدول", table_row: "ردیف جدول", equation: "فرمول", divider: "جداکننده" })[type] || type;
  }

  function safeNoteAssetUrl(value) {
    try {
      const url = new URL(String(value || ""), window.location.origin);
      return ["http:", "https:"].includes(url.protocol) ? url.href : "";
    } catch (_) {
      return "";
    }
  }

  function highlightNoteCode(value, language) {
    const raw = String(value || "");
    const keywords = {
      python: "and|as|assert|async|await|break|class|continue|def|del|elif|else|except|False|finally|for|from|global|if|import|in|is|lambda|None|not|or|pass|raise|return|True|try|while|with|yield",
      javascript: "async|await|break|case|catch|class|const|continue|default|delete|do|else|export|extends|false|finally|for|from|function|if|import|in|instanceof|let|new|null|return|static|super|switch|this|throw|true|try|typeof|var|while|yield",
      typescript: "abstract|any|as|async|await|boolean|break|case|catch|class|const|continue|declare|default|do|else|enum|export|extends|false|finally|for|from|function|if|implements|import|in|interface|keyof|let|namespace|never|new|null|number|private|protected|public|readonly|return|static|string|super|switch|this|throw|true|try|type|typeof|undefined|unknown|var|void|while",
      "c#": "abstract|as|async|await|base|bool|break|byte|case|catch|char|class|const|continue|decimal|default|delegate|do|double|else|enum|event|explicit|extern|false|finally|fixed|float|for|foreach|from|get|if|implicit|in|int|interface|internal|is|lock|long|namespace|new|null|object|operator|out|override|params|private|protected|public|readonly|record|ref|return|sbyte|sealed|set|short|sizeof|stackalloc|static|string|struct|switch|this|throw|true|try|typeof|uint|ulong|unchecked|unsafe|ushort|using|virtual|void|volatile|while",
      sql: "ADD|ALTER|AND|AS|ASC|BETWEEN|BY|CASE|CREATE|DATABASE|DELETE|DESC|DISTINCT|DROP|ELSE|END|EXISTS|FROM|FULL|GROUP|HAVING|IN|INDEX|INNER|INSERT|INTO|IS|JOIN|LEFT|LIKE|LIMIT|NOT|NULL|ON|OR|ORDER|OUTER|PRIMARY|PROCEDURE|RIGHT|ROWNUM|SELECT|SET|TABLE|THEN|TOP|TRUNCATE|UNION|UNIQUE|UPDATE|VALUES|VIEW|WHEN|WHERE",
    };
    const normalized = String(language || "").toLowerCase();
    const family = normalized.includes("python") ? "python" : normalized.includes("typescript") ? "typescript" : normalized.includes("javascript") || normalized === "js" ? "javascript" : normalized.includes("c#") || normalized.includes("csharp") ? "c#" : normalized.includes("sql") ? "sql" : "";
    const keywordSet = new Set((keywords[family] || "").split("|").filter(Boolean).map((item) => family === "sql" ? item.toUpperCase() : item));
    return raw.split(/(`[^`\n]*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\n]*|#[^\n]*|\b[A-Za-z_$][\w$]*\b)/g).map((token) => {
      const escaped = escapeReportText(token);
      if (/^(\/\/|#)/.test(token)) return `<span class="syntax-comment">${escaped}</span>`;
      if (/^[`"']/.test(token)) return `<span class="syntax-string">${escaped}</span>`;
      const lookup = family === "sql" ? token.toUpperCase() : token;
      if (keywordSet.has(lookup)) return `<span class="syntax-keyword">${escaped}</span>`;
      return escaped;
    }).join("");
  }

  function noteBlockAlignment(block) {
    return localStorage.getItem(`notionyar_note_align_${block.id}`) || (isPersianNoteText(block.text) ? "right" : "left");
  }

  function renderNoteBlockTools(block) {
    const alignment = noteBlockAlignment(block);
    const next = alignment === "right" ? "left" : "right";
    return `<span class="note-block-tools" data-note-tools><button type="button" data-note-align-toggle="${next}" data-block-id="${escapeReportText(block.id)}" title="تغییر به ${next === "right" ? "راست‌چین" : "چپ‌چین"}"><i data-lucide="${alignment === "right" ? "align-right" : "align-left"}"></i></button></span>`;
  }

  function noteReaderSettings() {
    const defaults = { theme: "midnight", font: "vazirmatn", fontSize: 18, lineHeight: 2, width: 980, align: "right", direction: "rtl", wrap: true, fullWidth: false, compact: false };
    try {
      return { ...defaults, ...JSON.parse(localStorage.getItem("notionyar_note_reader_settings") || "{}") };
    } catch (_) {
      return defaults;
    }
  }

  function applyNoteReaderSettings(next = noteReaderSettings(), persist = false) {
    const dialog = document.getElementById("noteEditorDialog");
    if (!dialog) return;
    const themeAliases = { night: "midnight", charcoal: "slate", clear: "paper" };
    const merged = { ...noteReaderSettings(), ...next };
    const settings = { ...merged, theme: themeAliases[merged.theme] || merged.theme };
    dialog.dataset.readerTheme = settings.theme;
    dialog.dataset.readerAlign = settings.align;
    dialog.dataset.readerDirection = settings.direction;
    dialog.classList.toggle("note-reader-compact-mode", Boolean(settings.compact));
    dialog.classList.toggle("note-reader-no-wrap", settings.wrap === false);
    dialog.classList.toggle("note-reader-wide", Boolean(settings.fullWidth));
    dialog.style.setProperty("--note-reader-font-size", `${settings.fontSize}px`);
    dialog.style.setProperty("--note-reader-line-height", String(settings.lineHeight));
    dialog.style.setProperty("--note-reader-width", settings.fullWidth ? "calc(100vw - 80px)" : `${settings.width}px`);
    const readerFonts = { vazirmatn: "NotionYarVazir, Vazirmatn, sans-serif", yekan: "NotionYarYekan, NotionYarVazir, sans-serif", iransans: "NotionYarIRANSans, NotionYarVazir, sans-serif", bnazanin: "NotionYarBNazanin, serif", bzar: "NotionYarBZar, serif", naskh: "NotionYarNaskh, serif", tahoma: "NotionYarTahoma, Tahoma, sans-serif", inter: "Inter, sans-serif", georgia: "NotionYarGeorgia, Georgia, serif", merriweather: "NotionYarMerriweather, Georgia, serif", monospace: "ui-monospace, Consolas, monospace" };
    const readerFontFamily = readerFonts[settings.font] || readerFonts.vazirmatn;
    // The note reader and Markdown editor used to maintain two independent
    // font variables. Keep both in sync so neither view can override the
    // font selected in the other toolbar.
    dialog.style.setProperty("--note-reader-font-family", readerFontFamily);
    dialog.style.setProperty("--md-font-family", readerFontFamily);
    dialog.querySelector(".markdown-editor")?.style.setProperty("--md-font-family", readerFontFamily);
    document.getElementById("noteReaderCompact").checked = Boolean(settings.compact);
    document.getElementById("noteReaderFontFamily").value = settings.font;
    document.getElementById("noteReaderThemeSelect").value = settings.theme;
    document.getElementById("noteReaderFontValue").textContent = toPersianDigits(settings.fontSize);
    document.getElementById("noteReaderLineValue").textContent = toPersianDigits(settings.lineHeight);
    const alignButtons = [...document.querySelectorAll("[data-note-reader-align]")];
    setSegmentSelection(alignButtons, alignButtons.find((button) => button.dataset.noteReaderAlign === settings.align));
    document.getElementById("btnNoteWrap").setAttribute("aria-pressed", String(settings.wrap !== false));
    document.getElementById("btnNoteFullWidth").setAttribute("aria-pressed", String(Boolean(settings.fullWidth)));
    const directionButton = document.getElementById("btnNoteDirection");
    if (directionButton) directionButton.querySelector("span").textContent = settings.direction === "ltr" ? "از چپ" : "از راست";
    if (persist) localStorage.setItem("notionyar_note_reader_settings", JSON.stringify(settings));
    const markdownTheme = settings.theme;
    const markdownSettings = window.MarkdownEditor?.settings?.() || {};
    const markdownNext = { theme: markdownTheme, font: settings.font, fontSize: settings.fontSize, lineHeight: settings.lineHeight, direction: settings.direction, align: settings.align, wrap: settings.wrap, fullWidth: settings.fullWidth };
    if (Object.entries(markdownNext).some(([key, value]) => markdownSettings[key] !== value)) window.MarkdownEditor?.saveSettings(markdownNext);
    const sample = document.getElementById("readerSample");
    Object.assign(sample.style, {
      fontFamily: readerFontFamily,
      fontSize: `${settings.fontSize}px`,
      lineHeight: settings.lineHeight,
      direction: settings.direction,
      textAlign: settings.align,
      color: dialog.style.getPropertyValue("--md-text"),
      backgroundColor: dialog.style.getPropertyValue("--md-editor-background"),
    });
    requestAnimationFrame(() => document.querySelectorAll("#noteBlocksEditor textarea").forEach(autoSizeNoteTextarea));
  }

  function setNoteEditorMode(mode) {
    const dialog = document.getElementById("noteEditorDialog");
    if (!dialog) return;
    const previousMode = activeNoteMode;
    activeNoteMode = mode === "edit" ? "edit" : "read";
    dialog.dataset.noteMode = activeNoteMode;
    dialog.querySelectorAll("button[data-note-mode]").forEach((button) => {
      const selected = button.dataset.noteMode === activeNoteMode;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
    const titleInput = document.getElementById("noteTitle");
    const readerTitle = document.getElementById("noteReaderTitle");
    const editorHeading = document.getElementById("noteEditorHeading");
    if (editorHeading) editorHeading.textContent = activeNoteMode === "read" ? (titleInput?.value || "بدون عنوان") : (document.getElementById("noteEditorId")?.value ? "ویرایش یادداشت" : "نوشتن یادداشت");
    if (readerTitle) {
      readerTitle.textContent = titleInput?.value || "بدون عنوان";
      readerTitle.hidden = activeNoteMode !== "read";
      readerTitle.dir = isPersianNoteText(readerTitle.textContent) ? "rtl" : "ltr";
    }
    document.querySelectorAll("#noteBlocksEditor textarea").forEach((textarea) => { textarea.readOnly = activeNoteMode === "read"; });
    document.querySelectorAll("#noteBlocksEditor .note-todo-check").forEach((input) => { input.disabled = activeNoteMode === "read"; });
    const markdownSource = document.getElementById("noteMarkdownSource");
    if (markdownSource) markdownSource.readOnly = activeNoteMode === "read";
    if (activeNoteMode === "read" && previousMode === "edit" && markdownSource) {
      noteReadingSessionChanged = markdownSource.value !== noteReadingSessionOriginal;
      const readingActions = document.getElementById("noteReadingActions");
      if (readingActions) readingActions.hidden = !noteReadingSessionChanged;
    }
    document.getElementById("noteReaderSettings").close();
    hideNoteSelectionToolbar();
    requestAnimationFrame(() => document.querySelectorAll("#noteBlocksEditor textarea").forEach(autoSizeNoteTextarea));
  }

  let noteSelectionSnapshot = null;
  let noteSelectionFrame = 0;
  let noteReadingSessionOriginal = "";
  let noteReadingSessionChanged = false;
  let noteSaveInFlight = false;

  function hideNoteSelectionToolbar() {
    const toolbar = document.getElementById("noteSelectionToolbar");
    if (toolbar) toolbar.hidden = true;
  }

  function updateNoteSelectionToolbar() {
    cancelAnimationFrame(noteSelectionFrame);
    noteSelectionFrame = requestAnimationFrame(() => {
      const dialog = document.getElementById("noteEditorDialog");
      const preview = document.getElementById("noteMarkdownPreview");
      const toolbar = document.getElementById("noteSelectionToolbar");
      const selection = window.getSelection();
      if (!dialog?.open || dialog.dataset.noteMode !== "read" || !preview || !toolbar || !selection || selection.isCollapsed || !selection.rangeCount) {
        hideNoteSelectionToolbar();
        return;
      }
      const range = selection.getRangeAt(0);
      if (!preview.contains(range.commonAncestorContainer)) {
        hideNoteSelectionToolbar();
        return;
      }
      const text = selection.toString();
      if (!text.trim()) {
        hideNoteSelectionToolbar();
        return;
      }
      const rect = range.getBoundingClientRect();
      const beforeRange = document.createRange();
      beforeRange.selectNodeContents(preview);
      beforeRange.setEnd(range.startContainer, range.startOffset);
      const prefixText = beforeRange.toString();
      let occurrence = 0;
      let searchFrom = 0;
      while ((searchFrom = prefixText.indexOf(text, searchFrom)) >= 0) { occurrence += 1; searchFrom += Math.max(1, text.length); }
      noteSelectionSnapshot = { text, occurrence };
      toolbar.hidden = false;
      const markdown = document.getElementById("noteMarkdownSource")?.value || "";
      let sourceStart = -1;
      let from = 0;
      for (let index = 0; index <= occurrence; index += 1) { sourceStart = markdown.indexOf(text, from); if (sourceStart < 0) break; from = sourceStart + text.length; }
      const formats = {
        bold: sourceStart >= 2 && markdown.slice(sourceStart - 2, sourceStart) === "**" && markdown.slice(sourceStart + text.length, sourceStart + text.length + 2) === "**",
        italic: sourceStart >= 1 && markdown.slice(sourceStart - 1, sourceStart) === "_" && markdown.slice(sourceStart + text.length, sourceStart + text.length + 1) === "_",
        underline: sourceStart >= 3 && markdown.slice(sourceStart - 3, sourceStart) === "<u>" && markdown.slice(sourceStart + text.length, sourceStart + text.length + 4) === "</u>",
        strike: sourceStart >= 2 && markdown.slice(sourceStart - 2, sourceStart) === "~~" && markdown.slice(sourceStart + text.length, sourceStart + text.length + 2) === "~~",
      };
      toolbar.querySelectorAll("[data-selection-format]").forEach((button) => button.classList.toggle("active", Boolean(formats[button.dataset.selectionFormat])));
      const width = toolbar.offsetWidth || 260;
      const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.left + (rect.width - width) / 2));
      const top = Math.max(8, rect.top - (toolbar.offsetHeight || 44) - 9);
      toolbar.style.left = `${left}px`;
      toolbar.style.top = `${top}px`;
    });
  }

  function noteSelectionSourceStart(markdown, selected, occurrence = 0) {
    let start = -1;
    let from = 0;
    for (let index = 0; index <= occurrence; index += 1) {
      start = markdown.indexOf(selected, from);
      if (start < 0) return -1;
      from = start + selected.length;
    }
    return start;
  }

  function showNoteReadingActions(message = "تغییرات ذخیره نشده‌اند") {
    const actions = document.getElementById("noteReadingActions");
    const state = document.getElementById("noteReadingSaveState");
    if (actions) actions.hidden = false;
    if (state) state.textContent = message;
  }

  function applyNoteSelectionFormat(kind, value = "") {
    const selected = noteSelectionSnapshot?.text || "";
    const source = document.getElementById("noteMarkdownSource");
    if (!selected || !source) return;
    const markdown = source.value;
    const start = noteSelectionSourceStart(markdown, selected, noteSelectionSnapshot?.occurrence || 0);
    if (start < 0) {
      showToast("این انتخاب از چند بخش متفاوت عبور کرده و قابل قالب‌بندی نیست", "warning");
      hideNoteSelectionToolbar();
      return;
    }
    const wrappers = {
      bold: ["**", "**"],
      italic: ["_", "_"],
      underline: ["<u>", "</u>"],
      strike: ["~~", "~~"],
      color: [`<span style="color:${value}">`, "</span>"],
      highlight: [`<mark style="background-color:${value}">`, "</mark>"],
    };
    const [before, after] = wrappers[kind] || ["", ""];
    const end = start + selected.length;
    let replacement;
    let replaceStart = start;
    let replaceEnd = end;
    if (["bold", "italic", "underline", "strike"].includes(kind) && markdown.slice(start - before.length, start) === before && markdown.slice(end, end + after.length) === after) {
      replaceStart = start - before.length;
      replaceEnd = end + after.length;
      replacement = selected;
    } else if (kind === "color" || kind === "highlight") {
      const tag = kind === "color" ? "span" : "mark";
      const property = kind === "color" ? "color" : "background-color";
      const prefix = markdown.slice(0, start);
      const openMatch = new RegExp(`<${tag}\\s+style=["']${property}\\s*:\\s*(#[0-9a-f]{3,8})["']>$`, "i").exec(prefix);
      const closing = `</${tag}>`;
      if (openMatch && markdown.slice(end, end + closing.length).toLowerCase() === closing) {
        replaceStart = start - openMatch[0].length;
        replaceEnd = end + closing.length;
        replacement = openMatch[1].toLowerCase() === String(value).toLowerCase() ? selected : `${before}${selected}${after}`;
      } else replacement = `${before}${selected}${after}`;
    } else replacement = `${before}${selected}${after}`;
    source.value = `${markdown.slice(0, replaceStart)}${replacement}${markdown.slice(replaceEnd)}`;
    source.dispatchEvent(new Event("input", { bubbles: true }));
    noteReadingSessionChanged = source.value !== noteReadingSessionOriginal;
    showNoteReadingActions();
    window.getSelection()?.removeAllRanges();
    noteSelectionSnapshot = null;
    hideNoteSelectionToolbar();
  }

  function cancelNoteReadingEdits() {
    if (noteSaveInFlight) return;
    const source = document.getElementById("noteMarkdownSource");
    if (!source || !noteReadingSessionChanged) return;
    source.value = noteReadingSessionOriginal;
    source.dispatchEvent(new Event("input", { bubbles: true }));
    noteReadingSessionChanged = false;
    hideNoteSelectionToolbar();
    document.getElementById("noteReadingActions").hidden = true;
    showToast("ویرایش‌های این نوبت لغو شد", "success");
  }

  function toggleAllNoteSections() {
    if (window.MarkdownEditor) {
      navigator.clipboard?.writeText(window.MarkdownEditor.getMarkdown());
      showToast("متن کامل یادداشت کپی شد", "success");
      return;
    }
    const toggles = Array.from(document.querySelectorAll("#noteBlocksEditor .note-toggle-block"));
    if (!toggles.length) return showToast("بخش جمع‌شونده‌ای در این یادداشت نیست", "info");
    const shouldOpen = toggles.some((toggle) => !toggle.open);
    toggles.forEach((toggle) => { toggle.open = shouldOpen; });
    const button = document.getElementById("btnNoteToggleAll");
    if (button) {
      button.title = shouldOpen ? "بستن همه بخش‌ها" : "باز کردن همه بخش‌ها";
      button.setAttribute("aria-label", button.title);
      button.innerHTML = `<i data-lucide="${shouldOpen ? "list-collapse" : "list-tree"}"></i>`;
      refreshIconography();
    }
  }

  async function toggleNoteFullscreen() {
    const dialog = document.getElementById("noteEditorDialog");
    if (!dialog) return;
    const syncButton = (active) => {
      const button = document.getElementById("btnNoteFullscreen");
      if (!button) return;
      button.innerHTML = `<i data-lucide="${active ? "minimize" : "maximize-2"}"></i><span>${active ? "خروج" : "تمام‌صفحه"}</span>`;
      button.title = active ? "خروج از تمام صفحه" : "تمام صفحه";
      button.setAttribute("aria-label", button.title);
      button.setAttribute("aria-pressed", String(active));
      refreshIconography();
    };
    try {
      if (document.fullscreenElement === dialog) {
        await document.exitFullscreen();
        return;
      }
      if (dialog.dataset.fullscreenMode === "fallback") {
        delete dialog.dataset.fullscreenMode;
        dialog.classList.remove("note-reader-fullscreen");
        syncButton(false);
        return;
      }
      if (!dialog.requestFullscreen) throw new Error("Fullscreen API is unavailable");
      dialog.dataset.fullscreenMode = "native";
      await dialog.requestFullscreen();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (document.fullscreenElement !== dialog) throw new Error("Fullscreen request was ignored");
    } catch (_) {
      dialog.dataset.fullscreenMode = "fallback";
      dialog.classList.add("note-reader-fullscreen");
      syncButton(true);
    }
  }

  function renderReadOnlyNoteBlock(block, indent, childrenHtml = "") {
    const type = String(block.type || "unsupported");
    const label = escapeReportText(blockTypeLabel(type));
    const text = escapeReportText(block.text || block.title || block.caption || "");
    const url = safeNoteAssetUrl(block.url);
    const style = `style="--note-depth:${indent}px"`;
    if (type === "image" && url) return `<figure class="note-media-block note-image-block" ${style}><img src="${escapeReportText(url)}" alt="${escapeReportText(block.caption || block.title || "تصویر یادداشت")}" loading="lazy">${block.caption ? `<figcaption>${escapeReportText(block.caption)}</figcaption>` : ""}</figure>`;
    if (["video", "audio"].includes(type) && url) return `<div class="note-media-block" ${style}>${type === "video" ? `<video controls preload="metadata" src="${escapeReportText(url)}"></video>` : `<audio controls preload="metadata" src="${escapeReportText(url)}"></audio>`}${block.caption ? `<small>${escapeReportText(block.caption)}</small>` : ""}</div>`;
    if (["file", "pdf"].includes(type) && url) return `<a class="note-asset-link" ${style} href="${escapeReportText(url)}" target="_blank" rel="noopener"><i data-lucide="${type === "pdf" ? "file-text" : "paperclip"}"></i><span>${text || label}</span><i data-lucide="external-link"></i></a>`;
    if (["bookmark", "embed", "link_preview"].includes(type) && url) return `<a class="note-link-preview" ${style} href="${escapeReportText(url)}" target="_blank" rel="noopener"><i data-lucide="link-2"></i><span><strong>${text || label}</strong><small>${escapeReportText(url)}</small></span><i data-lucide="external-link"></i></a>`;
    if (["child_database", "child_page", "link_to_page"].includes(type)) {
      const icon = type === "child_database" ? "database" : "file-text";
      const content = `<i data-lucide="${icon}"></i><span><small>${type === "link_to_page" ? "صفحه مرتبط" : label}</small><strong>${text || "بدون عنوان"}</strong></span>${url ? '<i data-lucide="external-link"></i>' : ""}`;
      return url ? `<a class="note-linked-block" ${style} href="${escapeReportText(url)}" target="_blank" rel="noopener">${content}</a>` : `<div class="note-linked-block" ${style}>${content}</div>`;
    }
    if (type === "table") {
      const rows = block._children || [];
      const body = rows.map((row, rowIndex) => `<tr>${(row.cells || []).map((cell, cellIndex) => {
        const header = (block.has_column_header && rowIndex === 0) || (block.has_row_header && cellIndex === 0);
        return `<${header ? "th" : "td"}>${escapeReportText(cell)}</${header ? "th" : "td"}>`;
      }).join("")}</tr>`).join("");
      return `<div class="note-table-wrap" ${style}><table><tbody>${body}</tbody></table></div>`;
    }
    if (type === "table_row") return "";
    if (type === "equation") return `<div class="note-equation" ${style} dir="ltr">${escapeReportText(block.expression || block.text || "")}</div>`;
    if (type === "divider") return `<hr class="note-divider" ${style}>`;
    if (type === "column_list") return `<div class="note-column-list" ${style}>${childrenHtml}</div>`;
    if (type === "column") return `<div class="note-column">${childrenHtml}</div>`;
    if (type === "synced_block") return `<div class="note-nested-blocks">${childrenHtml}</div>`;
    return `<div class="note-block-unsupported" ${style}><i data-lucide="box"></i><span><strong>${label}</strong>${text ? ` — ${text}` : ""}</span></div>`;
  }

  function renderNoteBlocks(blocks) {
    const container = document.getElementById("noteBlocksEditor");
    if (!container) return;
    const all = (blocks || []).map((block) => ({ ...block, _children: [] }));
    const byId = new Map(all.map((block) => [block.id, block]));
    const roots = [];
    all.forEach((block) => {
      const parent = byId.get(block.parent_id);
      if (parent) parent._children.push(block); else roots.push(block);
    });
    const renderBlock = (block) => {
      const indent = block.parent_id ? 0 : Math.min(24, Number(block.depth || 0) * 6);
      const childrenHtml = (block._children || []).map(renderBlock).join("");
      if (!block.editable) return renderReadOnlyNoteBlock(block, indent, childrenHtml);
      const empty = !String(block.text || "").trim();
      if (empty) return childrenHtml ? `<div class="note-nested-blocks">${childrenHtml}</div>` : "";
      const todo = block.type === "to_do" ? `<input class="note-todo-check" type="checkbox" data-note-block-check="${escapeReportText(block.id)}" ${block.checked ? "checked" : ""}>` : "";
      const alignment = noteBlockAlignment(block);
      const direction = alignment === "left" ? "ltr" : "rtl";
      const textarea = `<textarea dir="${direction}" style="text-align:${alignment}" rows="1" aria-label="${escapeReportText(blockTypeLabel(block.type))}" data-note-block-id="${escapeReportText(block.id)}" data-note-block-type="${escapeReportText(block.type)}" data-note-original="${escapeReportText(block.text || "")}">${escapeReportText(block.text || "")}</textarea>`;
      if (block.type === "toggle" || block.is_toggleable) return `<details class="note-toggle-block note-toggle-${escapeReportText(block.type)}" style="--note-depth:${indent}px"><summary><i data-lucide="chevron-down"></i>${renderNoteBlockTools(block)}${textarea}</summary><div class="note-toggle-children">${childrenHtml || '<div class="note-toggle-empty">محتوایی ثبت نشده است</div>'}</div></details>`;
      const codePreview = block.type === "code" ? `<pre class="note-code-preview" data-code-preview="${escapeReportText(block.id)}"><code>${highlightNoteCode(block.text, block.language)}</code><small>${escapeReportText(block.language || "کد")}</small></pre>` : "";
      return `<div class="note-block-wrap">${renderNoteBlockTools(block)}<label dir="${direction}" class="note-block-editor note-block-${escapeReportText(block.type)} ${empty ? "note-block-empty" : ""}" style="--note-depth:${indent}px"><span>${escapeReportText(blockTypeLabel(block.type))}</span>${todo}${codePreview}${textarea}</label>${childrenHtml ? `<div class="note-nested-blocks">${childrenHtml}</div>` : ""}</div>`;
    };
    container.innerHTML = roots.map(renderBlock).join("");
    requestAnimationFrame(() => container.querySelectorAll("textarea").forEach(autoSizeNoteTextarea));
    setNoteEditorMode(activeNoteMode);
    refreshIconography();
  }

  function autoSizeNoteTextarea(textarea) {
    if (!textarea) return;
    textarea.style.height = "0px";
    const minimum = textarea.closest(".note-block-empty") ? 18 : 36;
    textarea.style.height = `${Math.max(minimum, textarea.scrollHeight)}px`;
  }

  async function openNoteEditor(noteId = "") {
    const generation = ++noteOpenGeneration;
    const dialog = document.getElementById("noteEditorDialog");
    if (dialog && !dialog.open) {
      if (dialog.showModal) dialog.showModal(); else dialog.setAttribute("open", "");
    }
    // Clear the previous note before any network work. On a slow mobile
    // connection the old note must never look like the note being opened.
    activeNoteDetail = null;
    document.getElementById("noteEditorForm")?.reset();
    const earlyHeading = document.getElementById("noteEditorHeading");
    const earlyKicker = document.getElementById("noteEditorKicker");
    const earlyReaderTitle = document.getElementById("noteReaderTitle");
    if (earlyHeading) earlyHeading.textContent = noteId ? "در حال بارگذاری…" : "نوشتن یادداشت";
    if (earlyKicker) earlyKicker.textContent = noteId ? "یادداشت" : "یادداشت جدید";
    if (earlyReaderTitle) { earlyReaderTitle.textContent = ""; earlyReaderTitle.hidden = true; }
    window.MarkdownEditor?.load({ markdown: "", blocks: [] });
    dialog?.classList.toggle("is-note-loading", Boolean(noteId));
    dialog?.setAttribute("aria-busy", String(Boolean(noteId)));

    // Fetch the note and its schema concurrently; schema latency should not
    // postpone starting the actual note request.
    const detailPromise = noteId ? (async () => {
      const cached = dataCache.noteDetails.get(noteId);
      if (cached) return cached;
      const response = await fetch(`/api/notes/${encodeURIComponent(noteId)}`, { headers: getHeaders() });
      if (!response.ok) throw new Error("باز کردن یادداشت ممکن نشد");
      const detail = await response.json();
      dataCache.noteDetails.set(noteId, detail);
      return detail;
    })() : Promise.resolve(null);
    try {
      await loadNotesSchema();
    } catch (error) {
      showToast("ویرایشگر باز شد؛ گزینه‌های دیتابیس پس از اتصال کامل می‌شوند", "info");
    }
    const heading = document.getElementById("noteEditorHeading");
    const kicker = document.getElementById("noteEditorKicker");
    activeNoteDetail = null;
    document.getElementById("noteEditorForm")?.reset();
    const propertiesPanel = document.querySelector(".note-properties-panel");
    if (propertiesPanel) propertiesPanel.open = false;
    dialog?.classList.remove("note-details-visible");
    const detailsButton = document.getElementById("btnToggleNoteDetails");
    detailsButton?.setAttribute("aria-pressed", "false");
    const notionLink = document.getElementById("noteNotionUrl");
    if (notionLink) { notionLink.hidden = true; notionLink.removeAttribute("href"); }
    noteReadingSessionOriginal = "";
    noteReadingSessionChanged = false;
    const readingActions = document.getElementById("noteReadingActions");
    if (readingActions) readingActions.hidden = true;
    document.querySelectorAll(".note-choice-dropdown").forEach((item) => { item.open = false; });
    document.getElementById("noteEditorId").value = noteId;
    document.getElementById("btnDeleteNote").hidden = !noteId;
    document.getElementById("noteBlocksEditor").innerHTML = noteId ? '<div class="loading-state">در حال باز کردن محتوا...</div>' : "";
    document.getElementById("noteNewBodyField").hidden = true;
    if (heading) heading.textContent = noteId ? "ویرایش یادداشت" : "نوشتن یادداشت";
    if (kicker) kicker.textContent = noteId ? "همگام با نوشن" : "یادداشت جدید";
    applyNoteReaderSettings();
    setNoteEditorMode(noteId ? "read" : "edit");
    if (!noteId) {
      activeNoteDetail = { tag_ids: notesSelectedTagId ? [notesSelectedTagId] : [], blocks: [] };
      const status = document.getElementById("noteStatus");
      if (status && Array.from(status.options).some((option) => option.value === "Inbox")) status.value = "Inbox";
      updateNoteDateControl(currentDateIso || getDateFromOffset(0));
      renderNoteTagChoices();
      setCheckedValues("note-tag", activeNoteDetail.tag_ids);
      setCheckedValues("note-type", ["📝 Note"]);
      setCheckedValues("note-author", ["✍️ Me"]);
      window.MarkdownEditor?.load(activeNoteDetail);
      noteReadingSessionOriginal = window.MarkdownEditor?.getMarkdown() || "";
      dialog?.classList.remove("is-note-loading");
      dialog?.setAttribute("aria-busy", "false");
      refreshIconography();
      return;
    }
    try {
      const detail = await detailPromise;
      if (generation !== noteOpenGeneration) return;
      activeNoteDetail = detail;
      document.getElementById("noteTitle").value = detail.title || "";
      if (heading) heading.textContent = detail.title || "بدون عنوان";
      if (kicker) kicker.textContent = "یادداشت";
      document.getElementById("noteStatus").value = detail.status || "";
      updateNoteDateControl(detail.date);
      document.getElementById("noteExternalUrl").value = detail.external_url || "";
      document.getElementById("noteMore").value = detail.more || "";
      document.getElementById("noteFavorite").checked = Boolean(detail.favorite);
      document.getElementById("notePin").checked = Boolean(detail.pin);
      document.getElementById("notePrivate").checked = Boolean(detail.private);
      document.getElementById("noteArchived").checked = Boolean(detail.archived);
      if (notionLink && detail.url) {
        notionLink.href = detail.url;
        notionLink.hidden = false;
      }
      const readonly = document.getElementById("noteReadOnlyMeta");
      if (readonly) {
        const files = (detail.files || []).map((file) => ({ name: file.name || "فایل", url: file.external?.url || file.file?.url || "" }));
        const sessions = detail.programming_sessions || [];
        const rows = [
          detail.jalali_date ? `<span>تاریخ شمسی: <strong>${escapeReportText(toPersianDigits(detail.jalali_date))}</strong></span>` : "",
          detail.created_time ? `<span>ایجاد: ${formatNoteTime(detail.created_time)}</span>` : "",
          detail.last_edited_time ? `<span>آخرین ویرایش: ${formatNoteTime(detail.last_edited_time)}</span>` : "",
          sessions.length ? `<span>Programming Session: ${sessions.map((item) => item.url ? `<a href="${escapeReportText(item.url)}" target="_blank" rel="noopener">${escapeReportText(item.title)}</a>` : escapeReportText(item.title)).join("، ")}</span>` : "",
          files.length ? `<span>فایل‌ها: ${files.map((item) => item.url ? `<a href="${escapeReportText(item.url)}" target="_blank" rel="noopener">${escapeReportText(item.name)}</a>` : escapeReportText(item.name)).join("، ")}</span>` : "",
        ].filter(Boolean);
        readonly.hidden = !rows.length;
        readonly.innerHTML = rows.join("");
      }
      setCheckedValues("note-type", detail.types);
      setCheckedValues("note-author", detail.authors);
      renderNoteTagChoices();
      setCheckedValues("note-tag", detail.tag_ids);
      renderNoteBlocks(detail.blocks);
      window.MarkdownEditor?.load(detail);
      noteReadingSessionOriginal = window.MarkdownEditor?.getMarkdown() || "";
      setNoteEditorMode("read");
      dialog?.classList.remove("is-note-loading");
      dialog?.setAttribute("aria-busy", "false");
      refreshIconography();
    } catch (error) {
      console.error(error);
      dialog?.classList.remove("is-note-loading");
      dialog?.setAttribute("aria-busy", "false");
      showToast("باز کردن محتوای یادداشت ممکن نشد", "error");
      dialog?.close();
    }
  }

  function selectedNoteValues(name) {
    return Array.from(document.querySelectorAll(`input[name="${name}"]:checked`)).map((input) => input.value);
  }

  async function saveActiveNote({ keepOpen = false, silent = false } = {}) {
    if (noteSaveInFlight) return false;
    const id = document.getElementById("noteEditorId")?.value || "";
    const title = document.getElementById("noteTitle")?.value.trim() || "";
    if (!title) {
      showToast("عنوان یادداشت را وارد کن", "warning");
      document.getElementById("noteTitle")?.focus();
      return false;
    }
    const payload = {
      title,
      status: document.getElementById("noteStatus")?.value || null,
      types: selectedNoteValues("note-type"),
      authors: selectedNoteValues("note-author"),
      tag_ids: selectedNoteValues("note-tag"),
      favorite: Boolean(document.getElementById("noteFavorite")?.checked),
      pin: Boolean(document.getElementById("notePin")?.checked),
      private: Boolean(document.getElementById("notePrivate")?.checked),
      archived: Boolean(document.getElementById("noteArchived")?.checked),
      date: document.getElementById("noteDate")?.value || null,
      external_url: document.getElementById("noteExternalUrl")?.value.trim() || null,
      more: document.getElementById("noteMore")?.value.trim() || "",
    };
    if (!id || window.MarkdownEditor?.isDirty()) payload.markdown = window.MarkdownEditor?.getMarkdown() || "";
    if (!id) payload.body = payload.markdown;
    const button = document.getElementById("btnSaveNote");
    const readingSaveButton = document.getElementById("btnSaveNoteReading");
    const readingCancelButton = document.getElementById("btnCancelNoteReading");
    const readingState = document.getElementById("noteReadingSaveState");
    noteSaveInFlight = true;
    if (button) { button.disabled = true; button.classList.add("is-saving"); button.title = "در حال ذخیره…"; }
    if (readingSaveButton) readingSaveButton.disabled = true;
    if (readingCancelButton) readingCancelButton.disabled = true;
    if (readingState && !document.getElementById("noteReadingActions")?.hidden) readingState.textContent = "در حال ذخیره…";
    try {
      const response = await fetch(id ? `/api/notes/${encodeURIComponent(id)}` : "/api/notes", {
        method: id ? "PATCH" : "POST",
        headers: { ...getHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.detail || "ذخیره یادداشت ممکن نشد");
      }
      const result = await response.json();
      const queued = Boolean(result.queued || response.headers.get("X-Offline-Queued") === "1");
      if (result.note) {
        dataCache.noteDetails.set(result.note.id, result.note);
        const index = notesItems.findIndex((note) => note.id === result.note.id);
        if (index >= 0) notesItems[index] = result.note; else notesItems.unshift(result.note);
        if (!id) {
          const editorId = document.getElementById("noteEditorId");
          if (editorId) editorId.value = result.note.id;
          document.getElementById("btnDeleteNote").hidden = false;
          activeNoteDetail = result.note;
        }
      } else if (queued) {
        const optimistic = { ...payload, id: id || `offline-note-${Date.now()}`, title, tags: (notesSchemaData.tags || []).filter((tag) => payload.tag_ids.includes(tag.id)), last_edited_time: new Date().toISOString() };
        const index = notesItems.findIndex((note) => note.id === id);
        if (index >= 0) notesItems[index] = { ...notesItems[index], ...optimistic }; else notesItems.unshift(optimistic);
      }
      renderNotesList();
      window.MarkdownEditor?.markSaved();
      noteReadingSessionOriginal = window.MarkdownEditor?.getMarkdown() || "";
      noteReadingSessionChanged = false;
      const readingActions = document.getElementById("noteReadingActions");
      if (readingActions) readingActions.hidden = true;
      if (!keepOpen) document.getElementById("noteEditorDialog")?.close();
      if (!silent) showToast(queued ? "یادداشت آفلاین ذخیره شد و پس از اتصال همگام می‌شود" : "یادداشت ذخیره شد", "success");
      if (notesLastRequestUrl) persistOfflineJson(notesLastRequestUrl, { items: notesItems, has_more: Boolean(notesNextCursor), next_cursor: notesNextCursor }).catch(console.error);
      return true;
    } catch (error) {
      console.error(error);
      if (readingState && !document.getElementById("noteReadingActions")?.hidden) readingState.textContent = "ذخیره نشد؛ دوباره تلاش کن";
      if (!silent) showToast(error.message || "ذخیره یادداشت ممکن نشد", "error");
      return false;
    } finally {
      noteSaveInFlight = false;
      if (button) { button.disabled = false; button.classList.remove("is-saving"); button.title = "ذخیره یادداشت"; }
      if (readingSaveButton) readingSaveButton.disabled = false;
      if (readingCancelButton) readingCancelButton.disabled = false;
    }
  }

  async function cacheAllNotesForOffline() {
    const button = document.getElementById("btnCacheAllNotes");
    if (button) button.disabled = true;
    showToast("دانلود فهرست یادداشت‌ها برای استفاده آفلاین شروع شد", "info");
    try {
      await loadNotesSchema(true);
      const noteIds = [];
      for (const archived of [false, true]) {
        let cursor = null;
        do {
          const params = new URLSearchParams({ page_size: "100", archived: String(archived), sort: "edited_desc" });
          if (cursor) params.set("cursor", cursor);
          const response = await fetch(`/api/notes?${params.toString()}`, { headers: getHeaders() });
          if (!response.ok) throw new Error("دانلود کامل نشد");
          const data = await response.json();
          noteIds.push(...(data.items || []).map((note) => note.id));
          cursor = data.next_cursor || null;
        } while (cursor);
      }
      let downloaded = 0;
      for (const noteId of [...new Set(noteIds)]) {
        const response = await fetch(`/api/notes/${encodeURIComponent(noteId)}`, { headers: getHeaders() });
        if (response.ok) downloaded += 1;
        await new Promise((resolve) => setTimeout(resolve, 360));
      }
      showToast(`${toPersianDigits(downloaded)} یادداشت با محتوا و ساختار تگ‌ها برای حالت آفلاین ذخیره شد`, "success");
    } catch (error) {
      console.error(error);
      showToast("دانلود آفلاین یادداشت‌ها کامل نشد", "error");
    } finally {
      if (button) button.disabled = false;
    }
  }

  function openNoteTopicEditor(tagId) {
    const tag = (notesSchemaData?.tags || []).find((item) => item.id === tagId);
    if (!tag) return;
    document.getElementById("noteTopicId").value = tag.id;
    document.getElementById("noteTopicName").value = tag.name || "";
    document.getElementById("noteTopicDescription").value = tag.description || "";
    document.getElementById("noteTopicFavorite").checked = Boolean(tag.favorite);
    document.getElementById("noteTopicPrivate").checked = Boolean(tag.private);
    document.getElementById("noteTopicArchived").checked = Boolean(tag.archived);
    const parent = document.getElementById("noteTopicParent");
    parent.innerHTML = '<option value="">بدون موضوع والد</option>' + (notesSchemaData.tags || []).filter((item) => item.id !== tag.id).map((item) => `<option value="${escapeReportText(item.id)}">${escapeReportText(localizeNoteLabel(item.name))}</option>`).join("");
    parent.value = tag.parent_id || "";
    const dialog = document.getElementById("noteTopicDialog");
    if (dialog?.showModal) dialog.showModal(); else dialog?.setAttribute("open", "");
  }

  async function saveNoteTopic() {
    const id = document.getElementById("noteTopicId")?.value || "";
    const name = document.getElementById("noteTopicName")?.value.trim() || "";
    if (!id || !name) return showToast("عنوان موضوع را وارد کن", "warning");
    const button = document.getElementById("btnSaveTopic");
    if (button) button.disabled = true;
    try {
      const response = await fetch(`/api/notes/tags/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { ...getHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          description: document.getElementById("noteTopicDescription")?.value.trim() || "",
          parent_id: document.getElementById("noteTopicParent")?.value || null,
          favorite: Boolean(document.getElementById("noteTopicFavorite")?.checked),
          private: Boolean(document.getElementById("noteTopicPrivate")?.checked),
          archived: Boolean(document.getElementById("noteTopicArchived")?.checked),
        }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || "ویرایش موضوع ممکن نشد");
      notesSchemaData = null;
      await loadNotesSchema(true);
      document.getElementById("noteTopicDialog")?.close();
      showToast("موضوع ذخیره شد", "success");
    } catch (error) {
      showToast(error.message || "ویرایش موضوع ممکن نشد", "error");
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function archiveActiveNote() {
    const id = document.getElementById("noteEditorId")?.value || "";
    if (!id || !await askAction("بایگانی یادداشت", "این یادداشت به بایگانی منتقل شود؟", "بایگانی")) return;
    const button = document.getElementById("btnDeleteNote");
    if (button) button.disabled = true;
    try {
      const response = await fetch(`/api/notes/${encodeURIComponent(id)}`, { method: "DELETE", headers: getHeaders() });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || "بایگانی یادداشت ممکن نشد");
      notesItems = notesItems.filter((note) => note.id !== id);
      dataCache.noteDetails.delete(id);
      renderNotesList();
      document.getElementById("noteEditorDialog")?.close();
      showToast("یادداشت به بایگانی منتقل شد", "success");
    } catch (error) {
      showToast(error.message || "بایگانی یادداشت ممکن نشد", "error");
    } finally {
      if (button) button.disabled = false;
    }
  }

  document.getElementById("btnNewNote")?.addEventListener("click", () => openNoteEditor());
  document.getElementById("noteEditorDialog")?.addEventListener("close", () => {
    const dialog = document.getElementById("noteEditorDialog");
    dialog?.classList.remove("note-reader-minimal", "note-reader-fullscreen", "is-note-loading");
    if (dialog) delete dialog.dataset.fullscreenMode;
  });
  document.getElementById("noteEditorDialog")?.addEventListener("cancel", (event) => {
    if (!window.MarkdownEditor?.isDirty()) return;
    event.preventDefault();
    document.getElementById("btnCloseNoteEditor").click();
  });
  document.getElementById("btnCloseNoteEditor")?.addEventListener("click", async () => {
    if (window.MarkdownEditor?.isDirty() && !await askAction("خروج از ویرایشگر", "تغییرات ذخیره نشده‌اند. بدون ذخیره خارج می‌شوی؟", "خروج بدون ذخیره", { danger: true })) return;
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    const dialog = document.getElementById("noteEditorDialog");
    dialog?.classList.remove("note-reader-minimal", "note-reader-fullscreen", "is-note-loading");
    if (dialog) delete dialog.dataset.fullscreenMode;
    dialog?.close();
  });
  document.getElementById("btnSaveNote")?.addEventListener("click", () => saveActiveNote());
  document.getElementById("btnDeleteNote")?.addEventListener("click", archiveActiveNote);
  document.querySelectorAll("[data-note-mode]").forEach((button) => button.addEventListener("click", () => setNoteEditorMode(button.dataset.noteMode)));
  document.getElementById("btnNoteToggleAll")?.addEventListener("click", toggleAllNoteSections);
  document.getElementById("btnNoteFullscreen")?.addEventListener("click", toggleNoteFullscreen);
  document.getElementById("btnToggleNoteDetails")?.addEventListener("click", () => {
    const dialog = document.getElementById("noteEditorDialog");
    const panel = document.querySelector(".note-properties-panel");
    if (!dialog || !panel) return;
    const visible = dialog.classList.toggle("note-details-visible");
    panel.open = visible;
    const button = document.getElementById("btnToggleNoteDetails");
    button?.setAttribute("aria-pressed", String(visible));
    button?.classList.toggle("active", visible);
    if (button) button.title = visible ? "بستن جزئیات یادداشت" : "نمایش جزئیات یادداشت";
  });
  document.getElementById("btnSaveNoteDetails")?.addEventListener("click", () => saveActiveNote({ keepOpen: true }));
  document.getElementById("btnSaveNoteReading")?.addEventListener("click", () => saveActiveNote({ keepOpen: true }));
  document.getElementById("btnCancelNoteReading")?.addEventListener("click", cancelNoteReadingEdits);
  document.getElementById("btnToggleNoteToolbar")?.addEventListener("click", () => {
    const dialog = document.getElementById("noteEditorDialog");
    if (!dialog) return;
    const hidden = dialog.classList.toggle("note-reader-toolbar-hidden");
    const button = document.getElementById("btnToggleNoteToolbar");
    button?.setAttribute("aria-expanded", String(!hidden));
    if (button) {
      button.title = hidden ? "نمایش نوار ابزار" : "مخفی کردن نوار ابزار";
      button.setAttribute("aria-label", button.title);
    }
    if (hidden) document.getElementById("noteReaderSettings").close();
  });
  document.getElementById("btnNoteMinimal")?.addEventListener("click", () => {
    const dialog = document.getElementById("noteEditorDialog");
    dialog?.classList.toggle("note-reader-minimal");
    const active = dialog?.classList.contains("note-reader-minimal");
    const button = document.getElementById("btnNoteMinimal");
    if (button) {
      button.classList.toggle("active", Boolean(active));
      button.innerHTML = `<i data-lucide="${active ? "eye" : "eye-off"}"></i><span>${active ? "نمایش ابزارها" : "فقط متن"}</span>`;
      button.title = active ? "نمایش ابزارها" : "فقط متن";
      refreshIconography();
    }
  });
  document.getElementById("btnExitNoteMinimal")?.addEventListener("click", () => document.getElementById("btnNoteMinimal")?.click());
  const readerSettingsDialog = document.getElementById("noteReaderSettings");
  document.getElementById("btnReaderSettings").addEventListener("click", () => {
    applyNoteReaderSettings();
    readerSettingsDialog.showModal();
  });
  document.getElementById("btnReaderDone").addEventListener("click", () => readerSettingsDialog.close());
  document.querySelectorAll("[data-note-reader-align]").forEach((button) => button.addEventListener("click", () => {
    applyNoteReaderSettings({ align: button.dataset.noteReaderAlign }, true);
  }));
  document.querySelectorAll("[data-reader-step]").forEach((button) => button.addEventListener("click", () => {
    const key = button.dataset.readerStep;
    const current = noteReaderSettings();
    const delta = Number(button.dataset.delta || 0);
    const limits = key === "fontSize" ? [14, 28] : [1.4, 2.5];
    const value = Math.min(limits[1], Math.max(limits[0], Number((Number(current[key]) + delta).toFixed(1))));
    applyNoteReaderSettings({ [key]: value }, true);
  }));
  document.getElementById("noteReaderFontFamily")?.addEventListener("change", (event) => applyNoteReaderSettings({ font: event.target.value }, true));
  document.getElementById("noteReaderThemeSelect")?.addEventListener("change", (event) => applyNoteReaderSettings({ theme: event.target.value }, true));
  document.getElementById("btnNoteDirection")?.addEventListener("click", () => applyNoteReaderSettings({ direction: noteReaderSettings().direction === "rtl" ? "ltr" : "rtl" }, true));
  document.getElementById("btnNoteWrap")?.addEventListener("click", () => applyNoteReaderSettings({ wrap: noteReaderSettings().wrap === false }, true));
  document.getElementById("btnNoteFullWidth")?.addEventListener("click", () => applyNoteReaderSettings({ fullWidth: !noteReaderSettings().fullWidth }, true));
  document.getElementById("btnNoteQuickTheme")?.addEventListener("click", () => applyNoteReaderSettings({ theme: ["midnight", "aurora", "obsidian", "cyberpunk", "slate", "evergreen", "rosepine", "solarized", "night", "charcoal"].includes(noteReaderSettings().theme) ? "paper" : "midnight" }, true));
  document.getElementById("noteReaderCompact")?.addEventListener("change", (event) => applyNoteReaderSettings({ compact: event.target.checked }, true));
  document.addEventListener("selectionchange", updateNoteSelectionToolbar);
  document.getElementById("noteSelectionToolbar")?.addEventListener("pointerdown", (event) => {
    if (event.target.closest("button")) event.preventDefault();
  });
  document.querySelectorAll("[data-selection-format]").forEach((button) => button.addEventListener("click", () => applyNoteSelectionFormat(button.dataset.selectionFormat)));
  document.querySelectorAll("[data-selection-palette-toggle]").forEach((button) => button.addEventListener("click", () => {
    const palette = document.querySelector(`[data-selection-palette="${button.dataset.selectionPaletteToggle}"]`);
    const willOpen = Boolean(palette?.hidden);
    document.querySelectorAll("[data-selection-palette]").forEach((item) => { item.hidden = true; });
    document.querySelectorAll("[data-selection-palette-toggle]").forEach((item) => item.setAttribute("aria-expanded", "false"));
    if (palette) palette.hidden = !willOpen;
    button.setAttribute("aria-expanded", String(willOpen));
  }));
  document.querySelectorAll("[data-selection-color]").forEach((button) => {
    button.addEventListener("click", () => applyNoteSelectionFormat("color", button.dataset.selectionColor));
  });
  document.querySelectorAll("[data-selection-highlight]").forEach((button) => {
    button.addEventListener("click", () => applyNoteSelectionFormat("highlight", button.dataset.selectionHighlight));
  });
  document.addEventListener("fullscreenchange", () => {
    const dialog = document.getElementById("noteEditorDialog");
    const active = document.fullscreenElement === dialog;
    const button = document.getElementById("btnNoteFullscreen");
    if (active) {
      dialog?.classList.add("note-reader-fullscreen");
      if (dialog) dialog.dataset.fullscreenMode = "native";
    } else if (dialog?.dataset.fullscreenMode === "native") {
      dialog.classList.remove("note-reader-fullscreen");
      delete dialog.dataset.fullscreenMode;
    }
    const visualActive = active || dialog?.dataset.fullscreenMode === "fallback";
    if (button) {
      button.innerHTML = `<i data-lucide="${visualActive ? "minimize" : "maximize-2"}"></i><span>${visualActive ? "خروج" : "تمام‌صفحه"}</span>`;
      button.title = visualActive ? "خروج از تمام صفحه" : "تمام صفحه";
      button.setAttribute("aria-label", button.title);
      button.setAttribute("aria-pressed", String(visualActive));
      refreshIconography();
    }
  });
  document.getElementById("btnCancelTopic")?.addEventListener("click", () => document.getElementById("noteTopicDialog")?.close());
  document.getElementById("btnSaveTopic")?.addEventListener("click", saveNoteTopic);
  document.getElementById("btnRefreshNotes")?.addEventListener("click", () => {
    notesSchemaData = null;
    dataCache.notes.clear();
    dataCache.noteDetails.clear();
    loadNotes({ reset: true, force: true });
  });
  document.getElementById("btnCacheAllNotes")?.addEventListener("click", cacheAllNotesForOffline);
  document.getElementById("btnCloseTagTree")?.addEventListener("click", () => {
    notesCurrentView = "all";
    notesSelectedTagId = "";
    syncNotesView();
    syncNotesTopicBrowser();
    loadNotes({ reset: true });
  });
  document.getElementById("noteTagSearch")?.addEventListener("input", (event) => renderNoteTagChoices(event.target.value));
  document.getElementById("noteTagChoices")?.addEventListener("change", updateNoteTagSelectionSummary);
  document.getElementById("noteTypeChoices")?.addEventListener("change", () => updateNoteChoiceSummary("note-type"));
  document.getElementById("noteAuthorChoices")?.addEventListener("change", () => updateNoteChoiceSummary("note-author"));
  document.getElementById("btnAppendNoteBlock")?.addEventListener("click", () => {
    const container = document.getElementById("noteBlocksEditor");
    if (!container) return;
    const label = document.createElement("label");
    label.className = "note-block-editor note-block-paragraph note-block-new";
    label.innerHTML = '<span>پاراگراف جدید</span><textarea rows="1" data-note-new-block placeholder="ادامه یادداشت را بنویس..."></textarea>';
    container.appendChild(label);
    const textarea = label.querySelector("textarea");
    autoSizeNoteTextarea(textarea);
    textarea?.focus();
  });
  document.getElementById("noteBlocksEditor")?.addEventListener("input", (event) => {
    if (event.target.matches("textarea")) {
      autoSizeNoteTextarea(event.target);
      const id = event.target.dataset.noteBlockId;
      const preview = id ? document.querySelector(`[data-code-preview="${id}"] code`) : null;
      if (preview) preview.innerHTML = highlightNoteCode(event.target.value, activeNoteDetail?.blocks?.find((block) => block.id === id)?.language);
    }
  });
  document.getElementById("noteBlocksEditor")?.addEventListener("click", (event) => {
    const preview = event.target.closest("[data-code-preview]");
    if (preview && activeNoteMode === "edit") {
      preview.closest(".note-block-code")?.classList.add("editing");
      preview.parentElement?.querySelector("textarea")?.focus();
      return;
    }
    const align = event.target.closest("[data-note-align-toggle]");
    if (!align || activeNoteMode !== "edit") return;
    const id = align.dataset.blockId;
    const value = align.dataset.noteAlignToggle;
    localStorage.setItem(`notionyar_note_align_${id}`, value);
    const textarea = document.querySelector(`[data-note-block-id="${id}"]`);
    if (textarea) {
      textarea.dir = value === "left" ? "ltr" : "rtl";
      textarea.style.textAlign = value;
    }
    align.dataset.noteAlignToggle = value === "right" ? "left" : "right";
    align.title = `تغییر به ${value === "right" ? "چپ‌چین" : "راست‌چین"}`;
    align.innerHTML = `<i data-lucide="align-${value}"></i>`;
    refreshIconography();
  });
  document.getElementById("noteBlocksEditor")?.addEventListener("focusout", (event) => {
    if (event.target.matches(".note-block-code textarea")) event.target.closest(".note-block-code")?.classList.remove("editing");
  });

  const notesSearch = document.getElementById("notesSearch");
  const clearNotesSearch = document.getElementById("btnClearNotesSearch");

  function resetNotesSearch() {
    clearTimeout(notesSearchTimer);
    notesSearch.value = "";
    clearNotesSearch.hidden = true;
    notesSearch.focus();
    loadNotes({ reset: true });
  }

  notesSearch.addEventListener("input", () => {
    clearTimeout(notesSearchTimer);
    clearNotesSearch.hidden = !notesSearch.value;
    notesSearchTimer = setTimeout(() => loadNotes({ reset: true }), 350);
  });
  clearNotesSearch.addEventListener("click", resetNotesSearch);
  notesSearch.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && notesSearch.value) {
      event.preventDefault();
      resetNotesSearch();
    }
  });
  document.getElementById("notesTagFilterChoices")?.addEventListener("change", (event) => {
    if (!event.target.matches('input[type="checkbox"]')) return;
    if (event.target.checked) notesFilterTagIds.add(event.target.value);
    else notesFilterTagIds.delete(event.target.value);
    renderNotesTagFilters();
    loadNotes({ reset: true });
  });
  document.getElementById("noteSchemaField")?.addEventListener("change", renderNoteSchemaManager);
  document.getElementById("btnAddNoteSchemaOption")?.addEventListener("click", () => {
    const rows = document.getElementById("noteSchemaOptionRows");
    if (!rows) return;
    const row = document.createElement("div");
    row.className = "note-schema-option-row";
    row.innerHTML = `<input type="text" maxlength="80" placeholder="نام گزینه" aria-label="نام گزینه"><select aria-label="رنگ گزینه">${notionOptionColors.map((color) => `<option value="${color}">${color}</option>`).join("")}</select><button type="button" class="btn-icon" data-remove-schema-option aria-label="حذف گزینه"><i data-lucide="trash-2"></i></button>`;
    rows.appendChild(row);
    row.querySelector("input")?.focus();
    refreshIconography();
  });
  document.getElementById("noteSchemaOptionRows")?.addEventListener("click", (event) => event.target.closest("[data-remove-schema-option]")?.closest(".note-schema-option-row")?.remove());
  document.getElementById("btnSaveNoteSchemaOptions")?.addEventListener("click", saveNoteSchemaOptions);
  ["notesStatusFilter", "notesTypeFilter", "notesAuthorFilter", "notesSort", "notesPageSize", "notesArchivedFilter"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", () => loadNotes({ reset: true }));
  });
  const notesTagLimit = document.getElementById("notesTagLimit");
  if (notesTagLimit) {
    notesTagLimit.value = localStorage.getItem("notionyar_notes_tag_limit") || "3";
    notesTagLimit.addEventListener("change", () => {
      localStorage.setItem("notionyar_notes_tag_limit", notesTagLimit.value);
      renderNotesList();
    });
  }
  const cardFieldInputs = Array.from(document.querySelectorAll(".notes-card-options input"));
  const savedCardFields = notesCardFields();
  cardFieldInputs.forEach((input) => {
    input.checked = savedCardFields.has(input.value);
    input.addEventListener("change", () => {
      localStorage.setItem("notionyar_notes_card_fields", cardFieldInputs.filter((item) => item.checked).map((item) => item.value).join(","));
      renderNotesList();
    });
  });
  const notesCardTitleSize = document.getElementById("notesCardTitleSize");
  const savedTitleSize = Number(localStorage.getItem("notionyar_notes_card_title_size") || 15);
  if (notesCardTitleSize) {
    notesCardTitleSize.value = String(savedTitleSize);
    document.getElementById("tab-notes")?.style.setProperty("--notes-card-title-size", `${savedTitleSize}px`);
    const output = document.getElementById("notesCardTitleSizeValue");
    if (output) output.textContent = toPersianDigits(savedTitleSize);
    notesCardTitleSize.addEventListener("input", () => {
      localStorage.setItem("notionyar_notes_card_title_size", notesCardTitleSize.value);
      document.getElementById("tab-notes")?.style.setProperty("--notes-card-title-size", `${notesCardTitleSize.value}px`);
      if (output) output.textContent = toPersianDigits(notesCardTitleSize.value);
    });
  }
  document.getElementById("btnClearNotesFilters")?.addEventListener("click", () => {
    ["notesStatusFilter", "notesTypeFilter", "notesAuthorFilter"].forEach((id) => { const el = document.getElementById(id); if (el) el.value = ""; });
    document.getElementById("notesSort").value = "edited_desc";
    document.getElementById("notesArchivedFilter").checked = false;
    notesSelectedTagId = "";
    notesFilterTagIds.clear();
    renderNotesTagFilters();
    loadNotes({ reset: true });
  });

  function syncNotesView() {
    notesPicker.value = notesCurrentView;
    setSegmentSelection(document.querySelectorAll("[data-notes-view]"), document.querySelector(`[data-notes-view="${notesCurrentView}"]`));
  }
  syncNotesView();
  document.querySelectorAll("[data-notes-view]").forEach((button) => {
    button.addEventListener("click", () => {
      notesCurrentView = button.dataset.notesView || "all";
      if (notesCurrentView === "review") {
        const statusFilter = document.getElementById("notesStatusFilter");
        if (statusFilter) statusFilter.value = "";
      }
      syncNotesView();
      syncNotesTopicBrowser();
      loadNotes({ reset: true });
    });
  });

  applyNotesLayout(localStorage.getItem("notionyar_notes_layout") || "list");
  document.querySelectorAll("[data-notes-layout]").forEach((button) => {
    button.addEventListener("click", () => {
      applyNotesLayout(button.dataset.notesLayout, true);
      haptic("light");
    });
  });

  document.getElementById("notesTagSidebar")?.addEventListener("click", (event) => {
    const edit = event.target.closest("[data-tag-edit]");
    if (edit) {
      event.preventDefault();
      event.stopPropagation();
      openNoteTopicEditor(edit.dataset.tagEdit);
      return;
    }
    const expand = event.target.closest("[data-tag-expand]");
    if (expand) {
      event.preventDefault();
      expand.closest(".notes-tag-node")?.classList.toggle("collapsed");
      return;
    }
    const button = event.target.closest("[data-note-tag]");
    if (!button) return;
    notesSelectedTagId = button.dataset.noteTag || "";
    notesCurrentView = notesSelectedTagId ? "tags" : "all";
    syncNotesView();
    syncNotesTopicBrowser();
    loadNotes({ reset: true });
  });

  document.getElementById("notesList")?.addEventListener("click", (event) => {
    const item = event.target.closest("[data-note-id]");
    if (item) openNoteEditor(item.dataset.noteId);
  });
  function handleNotesPagination(event) {
    const button = event.target.closest("[data-notes-page]");
    if (!button || button.disabled) return;
    if (button.dataset.notesPage === "next" && notesNextCursor) {
      notesCursorStack.push(notesCursor);
      notesCursor = notesNextCursor;
    } else if (button.dataset.notesPage === "prev" && notesCursorStack.length) {
      notesCursor = notesCursorStack.pop() || null;
    }
    loadNotes();
  }
  document.getElementById("notesPagination")?.addEventListener("click", handleNotesPagination);
  document.getElementById("notesPaginationTop")?.addEventListener("click", handleNotesPagination);
  document.addEventListener("click", (event) => {
    document.querySelectorAll(".note-choice-dropdown[open]").forEach((details) => {
      if (!details.contains(event.target)) details.open = false;
    });
  });

  // ==========================================
  // START APPLICATION
  // ==========================================
  window.NotionYarBackup?.bind({
    owner: () => offlineAccount(currentUser),
    read: async (url) => {
      const response = await nativeFetch(url, {
        headers: { ...getHeaders(), "X-NotionYar-Network-Only": "1" },
        cache: "no-store",
        signal: AbortSignal.timeout?.(30000),
      });
      if (!response.ok) throw await loadResponseError(response, "دریافت دادهٔ پشتیبان انجام نشد");
      return response.json();
    },
    local: async (owner) => {
      const db = await openOfflineCacheDb();
      try {
        const [cached, pending] = await Promise.all([
          new Promise((resolve, reject) => {
            const request = db.transaction(OFFLINE_CACHE_STORE).objectStore(OFFLINE_CACHE_STORE).getAll();
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
          }),
          getOfflineQueueItems(),
        ]);
        return {
          cached: cached.filter((item) => !item.owner || item.owner === owner),
          pending: pending.filter((item) => item.owner === owner),
        };
      } finally {
        db.close();
      }
    },
  });
  initAdvancedReportExplorer();
  setupOfflineSupport();
  checkForAppUpdate({ automatic: true });
  initApp();
})();
