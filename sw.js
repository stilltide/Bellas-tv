/* Bellas TV service worker: checks for new episodes in the background
   (Chrome on Android, app added to the home screen) and shows notifications. */
importScripts("tmdbsync.js");

const idb = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open("btv", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = (mode, fn) => open().then(db => new Promise((res, rej) => {
    const t = db.transaction("kv", mode), rq = fn(t.objectStore("kv"));
    t.oncomplete = () => res(rq && rq.result); t.onerror = () => rej(t.error);
  }));
  return { get: k => tx("readonly", s => s.get(k)), set: (k, v) => tx("readwrite", s => s.put(v, k)) };
})();

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

const TEXT = {
  no: { ep: (s, e) => `Sesong ${s}, episode ${e} er ute`, soon: (s, d) => `Sesong ${s} starter ${d}`, season: s => `Sesong ${s} er ute` },
  en: { ep: (s, e) => `Season ${s}, episode ${e} is out`, soon: (s, d) => `Season ${s} starts ${d}`, season: s => `Season ${s} is out` }
};

async function check() {
  const cfg = await idb.get("cfg");
  if (!cfg || !cfg.token || !cfg.shows || !cfg.shows.length) return;
  TmdbSync.configure({ token: () => cfg.token, get: () => null, set: () => {}, lang: () => cfg.lang });
  const d = new Date(), today = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const r = await TmdbSync.checkNew(cfg.shows, (await idb.get("known")) || null, today);
  await idb.set("known", r.known);
  if (!r.notes.length) return;
  const old = (await idb.get("notifs")) || [];
  await idb.set("notifs", r.notes.map(n => Object.assign(n, { ts: Date.now(), read: false })).concat(old).slice(0, 60));
  const tx = TEXT[cfg.lang === "nb-NO" ? "no" : "en"];
  for (const n of r.notes) {
    const body = n.kind === "episode" ? tx.ep(n.s, n.e) : n.kind === "season-soon" ? tx.soon(n.s, n.date) : tx.season(n.s);
    await self.registration.showNotification(n.title, {
      body, icon: "icon-192.png", badge: "icon-192.png",
      tag: "btv-" + n.tv + "-" + n.s + "-" + (n.e || 0), data: { tv: n.tv }
    });
  }
}

self.addEventListener("periodicsync", e => { if (e.tag === "btv-check") e.waitUntil(check().catch(() => {})); });

self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = "./?tv=" + (e.notification.data && e.notification.data.tv || "");
  e.waitUntil(self.clients.matchAll({ type: "window" }).then(list => {
    for (const c of list) if ("navigate" in c) { c.focus(); return c.navigate(url); }
    return self.clients.openWindow(url);
  }));
});
