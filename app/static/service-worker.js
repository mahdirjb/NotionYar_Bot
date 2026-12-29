const APP_VERSION = "6.42.0";
const SHELL_CACHE = `notionyar-shell-v${APP_VERSION}`;
const API_CACHE = "notionyar-api-persistent-v1";
const DB_NAME = "notionyar-offline";
const DB_VERSION = 1;
const QUEUE_STORE = "mutation-queue";

const SHELL_ASSETS = [
  "/",
  "/manifest.webmanifest",
  `/static/app.css?v=${APP_VERSION}`,
  `/static/ui.css?v=${APP_VERSION}`,
  "/static/markdown-editor.css?v=1.3.4",
  "/static/vendor/lucide.min.js?v=1.72.0",
  "/static/markdown-editor.js?v=1.3.3",
  `/static/app.js?v=${APP_VERSION}`,
  `/static/backup.js?v=${APP_VERSION}`,
  "/static/fonts/vazir.ttf",
  "/static/fonts/vazir-bold.ttf",
  "/static/fonts/yekan.ttf",
  "/static/fonts/iransans.ttf",
  "/static/fonts/iransans-bold.ttf",
  "/static/fonts/bzar.ttf",
  "/static/fonts/bzar-bold.ttf",
  "/static/fonts/bnazanin.ttf",
  "/static/fonts/bnazanin-bold.ttf",
  "/static/fonts/naskh.ttf",
  "/static/fonts/tahoma.ttf",
  "/static/fonts/tahoma-bold.ttf",
  "/static/fonts/georgia.ttf",
  "/static/fonts/georgia-bold.ttf",
  "/static/fonts/merriweather.ttf",
  "/static/fonts/merriweather-bold.ttf",
  "/static/icon.svg?v=5.0.2",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const apiCache = await caches.open(API_CACHE);
    const legacyApiCaches = keys.filter((key) => key.startsWith("notionyar-api-") && key !== API_CACHE);

    for (const cacheName of legacyApiCaches) {
      const legacyCache = await caches.open(cacheName);
      const requests = await legacyCache.keys();
      for (const request of requests) {
        if (await apiCache.match(request, { ignoreVary: true })) continue;
        const response = await legacyCache.match(request, { ignoreVary: true });
        if (response) await apiCache.put(request, response);
      }
    }

    await Promise.all(keys
      .filter((key) => (key.startsWith("notionyar-shell-") && key !== SHELL_CACHE) || legacyApiCaches.includes(key))
      .map((key) => caches.delete(key)));
    await self.clients.claim();
    await broadcastQueueCount();
  })());
});

function openQueueDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(QUEUE_STORE)) {
        db.createObjectStore(QUEUE_STORE, { keyPath: "id", autoIncrement: true });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withQueueStore(mode, callback) {
  const db = await openQueueDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(QUEUE_STORE, mode, { durability: "strict" });
    const store = transaction.objectStore(QUEUE_STORE);
    const result = callback(store);
    transaction.oncomplete = () => {
      db.close();
      resolve(result);
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

async function queueMutation(request) {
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
  };
  await withQueueStore("readwrite", (store) => store.add(item));
  await broadcastQueueCount();

  if (self.registration.sync) {
    try {
      await self.registration.sync.register("notionyar-sync");
    } catch (_) {}
  }
}

async function getQueuedItems() {
  const db = await openQueueDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(QUEUE_STORE, "readonly");
    const request = transaction.objectStore(QUEUE_STORE).getAll();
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

async function deleteQueuedItem(id) {
  const db = await openQueueDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(QUEUE_STORE, "readwrite");
    transaction.objectStore(QUEUE_STORE).delete(id);
    transaction.oncomplete = () => {
      db.close();
      resolve();
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

async function clearLocalData() {
  await caches.delete(API_CACHE);
}

async function notifyClients(message) {
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  clients.forEach((client) => client.postMessage(message));
}

async function broadcastQueueCount() {
  const items = await getQueuedItems().catch(() => []);
  await notifyClients({ type: "QUEUE_STATUS", count: items.length });
}

let activeFlush;

function flushQueue(owner) {
  if (self.navigator.locks) return self.navigator.locks.request("notionyar-outbox", () => replayQueue(owner));
  if (activeFlush) return activeFlush;
  activeFlush = replayQueue(owner).finally(() => { activeFlush = null; });
  return activeFlush;
}

async function replayQueue(owner) {
  const queued = await getQueuedItems();
  const owners = owner ? [owner] : [...new Set(queued.map((item) => item.owner).filter(Boolean))];
  for (const account of owners) {
    await replayAccountQueue(queued.filter((item) => item.owner === account), account);
  }
  await broadcastQueueCount();
}

async function replayAccountQueue(items, owner) {
  let synced = 0;
  let failedStatus = null;
  let failedDetail = "";
  let failedPath = "";

  if (items.length) await notifyClients({ type: "SYNC_STARTED", owner, count: items.length });

  for (const item of items) {
    try {
      const session = await fetch("/api/me", { headers: item.headers, credentials: "include", cache: "no-store" });
      if (!session.ok && ![401, 403].includes(session.status)) break;
      const user = session.ok ? (await session.json()).user : null;
      const source = user?._is_dev_mock ? "dev" : user?.auth_source || "telegram";
      if (user?.id == null || `${source}:${user.id}` !== owner) {
        await notifyClients({ type: "SYNC_AUTH_REQUIRED", owner });
        break;
      }
      const response = await fetch(item.url, {
        method: item.method,
        headers: item.headers,
        body: item.body || undefined,
        credentials: "include",
      });

      if (response.status === 401 || response.status === 403) {
        await notifyClients({ type: "SYNC_AUTH_REQUIRED", owner });
        break;
      }
      if (!response.ok) {
        failedStatus = response.status;
        failedPath = new URL(item.url).pathname;
        const body = await response.clone().json().catch(() => ({}));
        failedDetail = typeof body.detail === "string" ? body.detail : "";
        break;
      }

      await deleteQueuedItem(item.id);
      synced += 1;
    } catch (_) {
      break;
    }
  }

  await broadcastQueueCount();
  if (synced > 0) await notifyClients({ type: "SYNC_COMPLETE", owner, count: synced });
  if (failedStatus) await notifyClients({ type: "SYNC_FAILED", owner, status: failedStatus, detail: failedDetail, path: failedPath });
}

async function handleMutation(request) {
  try {
    const response = await fetch(request.clone());
    const transientStatuses = [408, 425, 429, 502, 503, 504, 520, 521, 522, 523, 524];
    if (transientStatuses.includes(response.status)) {
      await queueMutation(request);
      await notifyClients({ type: "NETWORK_UNAVAILABLE" });
      const body = await response.clone().json().catch(() => ({}));
      const reason = typeof body.detail === "string" ? body.detail : `خطای موقت سرور (HTTP ${response.status})`;
      return new Response(JSON.stringify({ success: false, queued: true, reason }), {
        status: 202,
        headers: {
          "Content-Type": "application/json",
          "X-Offline-Queued": "1",
        },
      });
    }
    return response;
  } catch (_) {
    await queueMutation(request);
    await notifyClients({ type: "NETWORK_UNAVAILABLE" });
    return new Response(JSON.stringify({ success: false, queued: true, reason: "ارتباط با سرور برقرار نشد" }), {
      status: 202,
      headers: {
        "Content-Type": "application/json",
        "X-Offline-Queued": "1",
      },
    });
  }
}

function withOfflineCacheHeader(response) {
  const headers = new Headers(response.headers);
  headers.set("X-Offline-Cache", "1");
  return new Response(response.clone().body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function refreshApiCache(request, cache) {
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    await notifyClients({ type: "NETWORK_RESTORED" });
    return response;
  } catch (_) {
    await notifyClients({ type: "NETWORK_UNAVAILABLE" });
    return null;
  }
}

async function handleApiGet(request, event) {
  const cache = await caches.open(API_CACHE);
  const response = await refreshApiCache(request, cache);
  if (response?.ok || (response && ![408, 425, 429, 502, 503, 504, 520, 521, 522, 523, 524].includes(response.status))) return response;
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) return withOfflineCacheHeader(cached);
  if (response) return response;
  return new Response(JSON.stringify({ detail: "این اطلاعات هنوز برای استفاده آفلاین ذخیره نشده‌اند." }), {
    status: 503,
    headers: { "Content-Type": "application/json" },
  });
}

async function handleNavigation(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request, { cache: "no-store" });
    if (response.ok) await cache.put("/", response.clone()).catch(() => {});
    return response;
  } catch (_) {
    const cached = await cache.match(request, { ignoreSearch: true }) || await cache.match("/");
    if (cached) return cached;
    return new Response("برنامه هنوز برای استفاده آفلاین آماده نشده است.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const isApi = url.pathname.startsWith("/api/");
  const isAuth = url.pathname.startsWith("/api/auth/");
  const isMutation = ["POST", "PUT", "PATCH", "DELETE"].includes(request.method);

  if (isAuth || url.pathname === "/api/me" || url.pathname === "/api/app-version" ||
      request.headers.has("X-NotionYar-Network-Only") ||
      request.headers.has("X-NotionYar-Page-Outbox") ||
      (url.pathname === "/" && url.searchParams.has("app-update") && request.mode !== "navigate")) return;
  if (url.pathname === "/api/spiritual/template") return;
  if (url.pathname === "/api/spiritual/apply-template" && isMutation) return;
  if (isApi && isMutation && !isAuth) {
    event.respondWith(handleMutation(request));
    return;
  }
  if (isApi && request.method === "GET") {
    event.respondWith(handleApiGet(request, event));
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
    return;
  }
  if (request.method === "GET") {
    event.respondWith(caches.match(request).then((cached) => cached || fetch(request)));
  }
});

self.addEventListener("sync", (event) => {
  if (event.tag === "notionyar-sync") event.waitUntil(flushQueue());
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "FLUSH_QUEUE") event.waitUntil(flushQueue(event.data.owner));
  if (event.data?.type === "GET_QUEUE_STATUS") event.waitUntil(broadcastQueueCount());
  if (event.data?.type === "CLEAR_API_CACHE" || event.data?.type === "CLEAR_LOCAL_DATA") event.waitUntil(clearLocalData());
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});
