(function () {
  "use strict";

  const FORMAT = "notionyar-tab-backup";
  const TAB_CONFIG = {
    habits: {
      title: "عادت‌ها",
      sources: { "تاریخچهٔ عادت‌ها": "/api/backup/habit-days" },
      paths: ["/api/habits/"],
      settings: /^notionyar_(habit_presets|auto_apply_preset_id)$/,
    },
    life: {
      title: "روزمرگی",
      sources: { "تاریخچهٔ روزمرگی": "/api/life-tracker/history", "گزینه‌های ثبت": "/api/life-tracker/options" },
      paths: ["/api/life-tracker/"],
      settings: /^notionyar_life_history_page_size$/,
    },
    spiritual: {
      title: "معنوی",
      sources: { "تاریخچهٔ نماز": "/api/backup/prayer-days", "تاریخچهٔ تلاوت": "/api/spiritual/quran/history" },
      paths: ["/api/spiritual/"],
      settings: /^notionyar_(prayer_auto_template_v1|spiritual_report_(page_size|sort|display))$/,
    },
    notes: {
      title: "یادداشت‌ها",
      sources: { "ساختار یادداشت‌ها و تگ‌ها": "/api/notes/schema" },
      paths: ["/api/notes"],
      settings: /^notionyar_notes?_([a-z_]+)$/,
    },
    reports: {
      title: "گزارش‌ها",
      sources: Object.fromEntries(Object.entries({
        "۷ روز اخیر": "7d", "۳۰ روز اخیر": "30d", "۹۰ روز اخیر": "90d", "ماه جاری": "month", "سال جاری": "year",
      }).map(([label, period]) => [label, `/api/reports/dashboard?period=${period}`])),
      paths: ["/api/reports/"],
      settings: /^notionyar_report_font_scale$/,
    },
    appearance: {
      title: "ظاهر و خوانایی",
      sources: {},
      paths: [],
      settings: /^notionyar_(theme_v4|theme_palette|custom_accent|tab_accents|ui_font_scale|report_font_scale|stealth)$/,
    },
    admin: {
      title: "مدیریت",
      sources: { "یادآورها": "/api/admin/reminders", "کاربران و نقش‌ها": "/api/admin/users" },
      paths: ["/api/admin/"],
      settings: /^notionyar_(admin_section|auto_app_updates)$/,
    },
  };

  function openStore() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("notionyar-tab-backups", 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("copies", { autoIncrement: true });
        store.createIndex("scope", ["owner", "tab"]);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function useStore(mode, action) {
    const db = await openStore();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction("copies", mode, { durability: "strict" });
        const request = action(transaction.objectStore("copies"));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error || new Error("Backup storage aborted"));
      });
    } finally {
      db.close();
    }
  }

  function settingsFor(config) {
    return Object.fromEntries(Object.keys(localStorage)
      .filter((key) => config.settings.test(key))
      .map((key) => [key, localStorage.getItem(key)]));
  }

  function matchesTab(url, config) {
    const target = new URL(url, location.origin);
    return target.origin === location.origin && config.paths.some((prefix) =>
      target.pathname === prefix || target.pathname.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`));
  }

  function parseJson(body) {
    try { return JSON.parse(body); } catch (_) { return body; }
  }

  async function collectNotes(read, notes, missing, report) {
    const seen = new Set();
    for (const archived of [false, true]) {
      const cursors = new Set();
      let cursor = "";
      do {
        const query = new URLSearchParams({ page_size: "100", archived: String(archived), sort: "edited_desc" });
        if (cursor) query.set("cursor", cursor);
        const listing = await read(`/api/notes?${query}`);
        for (const note of listing.items) {
          if (seen.has(note.id)) continue;
          seen.add(note.id);
          try {
            notes.push(await read(`/api/notes/${encodeURIComponent(note.id)}`));
          } catch (_) {
            notes.push(note);
            missing.push(`متن یادداشت ${note.title || note.id}`);
          }
          report(`یادداشت‌های دریافت‌شده: ${notes.length}`);
        }
        cursor = listing.has_more ? listing.next_cursor : "";
        if (listing.has_more && (!cursor || cursors.has(cursor))) throw new Error("Invalid note pagination");
        cursors.add(cursor);
      } while (cursor);
    }
  }

  async function capture(tab, owner, source, report) {
    const createdAt = new Date().toISOString();
    const config = TAB_CONFIG[tab];
    const sections = [];
    const missing = [];
    const { cached, pending } = await source.local(owner).catch(() => {
      missing.push("داده‌های آفلاین این دستگاه");
      return { cached: [], pending: [] };
    });
    const sources = Object.entries(config.sources);
    if (navigator.onLine) {
      for (const [label, url] of sources) {
        try {
          const data = await source.read(url);
          sections.push({ label, data });
          if (data.warnings?.length) missing.push(label);
        } catch (_) {
          missing.push(label);
        }
      }
      if (tab === "notes") {
        const notes = [];
        sections.push({ label: "یادداشت‌ها و متن آن‌ها", data: notes });
        try {
          await collectNotes(source.read, notes, missing, report);
        } catch (_) {
          missing.push("بخشی از فهرست یادداشت‌ها");
        }
      }
    } else {
      missing.push(...sources.map(([label]) => label));
      if (tab === "notes") missing.push("فهرست کامل یادداشت‌ها");
    }
    const settings = settingsFor(config);
    if (Object.keys(settings).length || tab === "appearance") sections.push({ label: "تنظیمات دستگاه", data: settings });

    for (const item of cached) {
      if (!matchesTab(item.url, config)) continue;
      const url = new URL(item.url);
      sections.push({ label: url.pathname + url.search, data: parseJson(item.body) });
    }
    const queuedChanges = pending.filter((item) => matchesTab(item.url, config))
      .map(({ url, method, body, createdAt }) => {
        const target = new URL(url);
        return { path: target.pathname + target.search, method, data: parseJson(body), createdAt };
      });
    if (queuedChanges.length) sections.push({ label: "تغییرات در انتظار همگام‌سازی", data: queuedChanges });
    if (!sections.length) throw new Error("هنوز داده‌ای از این تب روی دستگاه ذخیره نشده است.");
    return { format: FORMAT, version: 1, tab, createdAt, missing, sections };
  }

  function validate(copy, tab) {
    if (copy?.format !== FORMAT || copy.version !== 1 ||
        !Object.hasOwn(TAB_CONFIG, copy.tab) || !Number.isFinite(Date.parse(copy.createdAt)) ||
        !Array.isArray(copy.missing) || !copy.missing.every((item) => typeof item === "string") ||
        !Array.isArray(copy.sections) || !copy.sections.length ||
        !copy.sections.every((item) => item && typeof item.label === "string" && Object.hasOwn(item, "data"))) {
      throw new Error("ساختار فایل پشتیبان نوشن‌یار معتبر نیست.");
    }
    if (copy.tab !== tab) throw new Error(`این فایل برای تب «${TAB_CONFIG[copy.tab].title}» است.`);
    const { format, version, createdAt, missing, sections } = copy;
    return { format, version, tab, createdAt, missing, sections };
  }

  async function download(copy) {
    const filename = `notionyar-${copy.tab}-${new Date(copy.createdAt).toISOString().replace(/[:.]/g, "-")}.json`;
    const content = JSON.stringify(copy, null, 2);
    const blob = new Blob([content], { type: "application/json" });
    const android = window.NotionYarAndroidBackup;
    if (android?.postMessage) {
      const result = await new Promise((resolve) => {
        android.onmessage = (event) => {
          android.onmessage = null;
          resolve(event.data);
        };
        android.postMessage(`${filename}\n${content}`);
      });
      if (result === "error") throw new Error("نوشتن فایل پشتیبان در مسیر انتخاب‌شده ممکن نشد.");
      return result === "saved";
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return true;
  }

  window.NotionYarBackup = {
    bind(source) {
      const byId = (id) => document.getElementById(id);
      const dialog = byId("tabBackupDialog");
      const status = byId("backupStatus");
      const fileInput = byId("backupFile");
      const copyPicker = byId("backupCopy");
      const partPicker = byId("backupPart");
      const controls = ["backupSave", "backupExport", "backupImport", "backupDownload"].map(byId);
      const dateFormat = new Intl.DateTimeFormat("fa-IR", { dateStyle: "medium", timeStyle: "medium" });
      let copies = [];
      let scope = null;
      let busy = false;

      function selected() {
        return copies[Number(copyPicker.value)];
      }

      function preview() {
        const section = selected()?.sections[Number(partPicker.value)];
        const json = section ? JSON.stringify(section.data, null, 2) : "";
        byId("backupPreview").textContent = json.length > 200000
          ? `${json.slice(0, 200000)}\n… ادامه در فایل خروجی موجود است.` : json;
      }

      function showCopy() {
        const copy = selected();
        partPicker.replaceChildren(...(copy?.sections || []).map(({ label }, index) => new Option(label, index)));
        preview();
      }

      async function refreshCopies() {
        const { owner, tab } = scope;
        const records = await useStore("readonly", (store) => store.index("scope").getAll([owner, tab]));
        copies = records.reverse().map((record) => record.copy);
        copyPicker.replaceChildren(...copies.map((copy, index) => new Option(
          `${dateFormat.format(new Date(copy.createdAt))}${copy.missing.length ? " · دادهٔ موجود" : ""}`, index,
        )));
        byId("backupLibrary").hidden = !copies.length;
        showCopy();
      }

      async function run(action) {
        if (busy || !scope) return;
        busy = true;
        controls.forEach((button) => { button.disabled = true; });
        status.textContent = "";
        try {
          await action();
        } catch (error) {
          console.error("Backup operation failed", error);
          status.textContent = error instanceof DOMException
            ? "دسترسی به فضای ذخیره‌سازی ممکن نشد. فضای دستگاه یا تنظیمات مرورگر را بررسی کنید."
            : error.message;
        } finally {
          busy = false;
          controls.forEach((button) => { button.disabled = false; });
        }
      }

      async function save(copy) {
        if (scope.owner !== source.owner()) throw new Error("حساب فعال تغییر کرده است.");
        await useStore("readwrite", (store) => store.add({ ...scope, copy }));
        await refreshCopies();
      }

      function captureCopy(exportFile) {
        return run(async () => {
          navigator.storage?.persist?.().catch(() => {});
          status.textContent = "در حال جمع‌آوری داده‌های تب…";
          const copy = await capture(scope.tab, scope.owner, source, (message) => { status.textContent = message; });
          if (scope.owner !== source.owner()) throw new Error("حساب فعال تغییر کرده است.");
          if (exportFile) {
            if (!await download(copy)) {
              status.textContent = "دانلود لغو شد.";
              return;
            }
          } else {
            await save(copy);
          }
          const result = exportFile ? "فایل JSON آماده شد." : "نسخه روی دستگاه ذخیره شد.";
          status.textContent = copy.missing.length ? `${result} دریافت این بخش‌ها کامل نشد: ${copy.missing.join("، ")}.` : result;
        });
      }

      byId("btnTabBackup").addEventListener("click", () => {
        if (busy) return;
        const tab = document.querySelector(".tab-panel.active")?.id.slice(4);
        const owner = source.owner();
        if (!owner || !Object.hasOwn(TAB_CONFIG, tab)) return;
        scope = { owner, tab };
        copies = [];
        byId("backupLibrary").hidden = true;
        byId("tabBackupTitle").textContent = `پشتیبان JSON · ${TAB_CONFIG[tab].title}`;
        dialog.showModal();
        run(refreshCopies);
      });
      byId("backupSave").addEventListener("click", () => captureCopy(false));
      byId("backupExport").addEventListener("click", () => captureCopy(true));
      byId("backupImport").addEventListener("click", () => fileInput.click());
      byId("backupDownload").addEventListener("click", () => run(async () => {
        if (selected()) status.textContent = await download(selected()) ? "فایل JSON آماده شد." : "دانلود لغو شد.";
      }));
      copyPicker.addEventListener("change", showCopy);
      partPicker.addEventListener("change", preview);
      fileInput.addEventListener("change", () => {
        const file = fileInput.files[0];
        fileInput.value = "";
        if (!file) return;
        run(async () => {
          const content = await file.text();
          let parsed;
          try { parsed = JSON.parse(content); } catch (_) { throw new Error("فایل JSON خوانده نشد."); }
          const copy = validate(parsed, scope.tab);
          await save(copy);
          status.textContent = "نسخهٔ محلی از فایل بازیابی شد.";
        });
      });
    },
  };
})();
