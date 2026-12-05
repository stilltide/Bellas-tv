/*
 * Bellas TV sync core — shared by the TV app and the phone app.
 *
 *  - Sign-in: TMDB v4 (approve on themoviedb.org), converted to a v3 session
 *  - My List  = TMDB watchlist
 *  - Seen     = private v4 list "Bellas TV – sett"; for series the item comment
 *               holds which episodes are seen, e.g. "*" or "1:1-10;2:1-3"
 *  - Scores   = TMDB ratings (films, series, episodes)
 *  - New episode/season checks (pure function, storage left to each app)
 *
 * Plain ES5 + Promise so it also runs on older Samsung TVs.
 */
var TmdbSync = (function () {
  var API3 = "https://api.themoviedb.org/3", API4 = "https://api.themoviedb.org/4";
  var LIST_NAME = "Bellas TV – sett";
  var cfg = { token: function () { return ""; }, get: function () {}, set: function () {}, lang: function () { return "en-US"; } };

  function configure(c) { for (var k in c) cfg[k] = c[k]; }
  function readToken() { var t = (cfg.token() || "").trim(); return t.length > 40 ? t : ""; }
  function apiKey() { var t = (cfg.token() || "").trim(); return t.length <= 40 ? t : ""; }
  function canSignIn() { return !!readToken(); }

  function qs(p) {
    var o = [];
    for (var k in p) if (p[k] !== undefined && p[k] !== null) o.push(encodeURIComponent(k) + "=" + encodeURIComponent(p[k]));
    return o.length ? "?" + o.join("&") : "";
  }
  function send(method, url, body, bearer) {
    var h = { accept: "application/json", "Content-Type": "application/json;charset=utf-8" };
    if (bearer) h.Authorization = "Bearer " + bearer;
    return fetch(url, { method: method, headers: h, body: body ? JSON.stringify(body) : undefined }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || j.success === false) { var e = new Error(j.status_message || ("http " + r.status)); e.status = r.status; e.code = j.status_code; throw e; }
        return j;
      });
    });
  }
  function v3(method, path, params, body) {
    params = params || {};
    var bearer = readToken();
    if (!bearer) params.api_key = apiKey();
    return send(method, API3 + path + qs(params), body, bearer);
  }
  function v4(method, path, body, userToken) {
    return send(method, API4 + path, body, userToken || readToken());
  }

  /* ---------------- account ---------------- */
  function acct() { return cfg.get("acct") || null; }
  function signedIn() { var a = acct(); return !!(a && a.session && a.access && a.list); }

  function startLogin(redirectTo) {
    var body = redirectTo ? { redirect_to: redirectTo } : {};
    return v4("POST", "/auth/request_token", body).then(function (j) {
      return { token: j.request_token, url: "https://www.themoviedb.org/auth/access?request_token=" + j.request_token };
    });
  }

  // Fails (401) until the person has approved on themoviedb.org
  function finishLogin(token) {
    var a = {};
    return v4("POST", "/auth/access_token", { request_token: token }).then(function (j) {
      a.access = j.access_token; a.accountObj = j.account_id;
      return v3("POST", "/authentication/session/convert/4", {}, { access_token: a.access });
    }).then(function (j) {
      a.session = j.session_id;
      return v3("GET", "/account", { session_id: a.session });
    }).then(function (u) {
      a.account = u.id; a.username = u.username || u.name || "";
      return ensureList(a);
    }).then(function (listId) {
      a.list = listId;
      cfg.set("acct", a);
      return a;
    });
  }

  function ensureList(a) {
    function page(n) {
      return v4("GET", "/account/" + a.accountObj + "/lists" + qs({ page: n }), null, a.access).then(function (j) {
        var hit = (j.results || []).filter(function (l) { return l.name === LIST_NAME; })[0];
        if (hit) return hit.id;
        if (n < (j.total_pages || 1)) return page(n + 1);
        return v4("POST", "/list", { name: LIST_NAME, iso_639_1: "en", public: false,
          description: "Used by the Bellas TV app to remember what you have seen. Please don't edit." }, a.access)
          .then(function (c) { return c.id; });
      });
    }
    return page(1);
  }

  function logout() {
    var a = acct();
    cfg.set("acct", null); cfg.set("seen", null); cfg.set("ratings", null);
    if (a && a.access) v4("DELETE", "/auth/access_token", { access_token: a.access }, a.access).catch(function () {});
  }

  /* ---------------- watchlist (My List) ---------------- */
  function watchlist(normList) {
    var a = acct();
    if (!a) return Promise.resolve(null);
    function all(kind, type) {
      var out = [];
      function page(n) {
        return v3("GET", "/account/" + a.account + "/watchlist/" + kind, { session_id: a.session, page: n, sort_by: "created_at.desc", language: cfg.lang() })
          .then(function (j) {
            out = out.concat(normList(j, type));
            return n < Math.min(j.total_pages || 1, 10) ? page(n + 1) : out;
          });
      }
      return page(1);
    }
    return Promise.all([all("movies", "movie"), all("tv", "tv")]).then(function (rs) {
      var out = [], m = rs[0], t = rs[1];
      for (var i = 0; i < Math.max(m.length, t.length); i++) { if (t[i]) out.push(t[i]); if (m[i]) out.push(m[i]); }
      return out;
    }).catch(authFail);
  }
  function setWatchlist(type, id, on) {
    var a = acct();
    if (!a) return Promise.resolve();
    return v3("POST", "/account/" + a.account + "/watchlist", { session_id: a.session }, { media_type: type, media_id: id, watchlist: !!on });
  }
  function authFail(e) {
    if (e && e.status === 401) cfg.set("acct", null);   // signed out on TMDB
    throw e;
  }

  /* ---------------- seen ---------------- */
  // entry for a film: {} ; for a series: { all: bool, eps: { "1": [1,2,3], ... } }
  function encode(type, en) {
    if (type !== "tv") return "";
    var parts = [];
    Object.keys(en.eps || {}).sort(function (a, b) { return a - b; }).forEach(function (s) {
      var eps = en.eps[s].slice().sort(function (a, b) { return a - b; });
      if (!eps.length) return;
      var runs = [], start = eps[0], prev = eps[0];
      for (var i = 1; i <= eps.length; i++) {
        if (i < eps.length && eps[i] === prev + 1) { prev = eps[i]; continue; }
        runs.push(start === prev ? String(start) : start + "-" + prev);
        if (i < eps.length) { start = prev = eps[i]; }
      }
      parts.push(s + ":" + runs.join(","));
    });
    return (en.all ? "*" : "") + (parts.length ? "|" + parts.join(";") : "");
  }
  function decode(type, c) {
    var en = { all: false, eps: {} };
    if (type !== "tv") { en.all = true; return en; }
    c = c || "";
    if (c.charAt(0) === "*") en.all = true;
    var body = c.indexOf("|") >= 0 ? c.slice(c.indexOf("|") + 1) : (c.charAt(0) === "*" ? "" : c);
    body.split(";").forEach(function (part) {
      var m = part.split(":");
      if (m.length !== 2) return;
      var eps = [];
      m[1].split(",").forEach(function (r) {
        var ab = r.split("-"), a = parseInt(ab[0], 10), b = parseInt(ab[1] || ab[0], 10);
        if (isNaN(a) || isNaN(b)) return;
        for (var e = a; e <= b && e - a < 500; e++) eps.push(e);
      });
      if (eps.length) en.eps[m[0]] = eps;
    });
    return en;
  }

  function seenMap() { return cfg.get("seen") || {}; }

  // Load the whole seen list. Keeps titles/posters so apps can show "Seen" rows.
  function loadSeen() {
    var a = acct();
    if (!a || !a.list) return Promise.resolve(seenMap());
    var map = {}, prev = seenMap();
    function page(n) {
      return v4("GET", "/list/" + a.list + qs({ page: n }), null, a.access).then(function (j) {
        var comments = j.comments || {};
        (j.results || []).forEach(function (r) {
          var type = r.media_type, k = type + ":" + r.id;
          var c = comments[k] !== undefined ? comments[k] : r.comment;
          var en = decode(type, c);
          var was = prev[k] || {};
          en.title = r.title || r.name || was.title || "";
          en.poster = r.poster_path || was.poster || null;
          en.backdrop = r.backdrop_path || null;
          en.date = r.release_date || r.first_air_date || "";
          map[k] = en;
        });
        return n < Math.min(j.total_pages || 1, 50) ? page(n + 1) : map;
      });
    }
    return page(1).then(function (m) { cfg.set("seen", m); return m; }).catch(authFail);
  }

  function getSeen(type, id) { return seenMap()[type + ":" + id] || null; }
  function isSeen(type, id) {
    var en = getSeen(type, id);
    return !!en && (type !== "tv" || en.all);
  }
  function episodeSeen(tvId, s, e) {
    var en = getSeen("tv", tvId);
    if (!en) return false;
    if (en.all) return true;
    return !!(en.eps[s] && en.eps[s].indexOf(e) >= 0);
  }
  function seenCount(tvId) {
    var en = getSeen("tv", tvId), n = 0;
    if (!en) return 0;
    for (var s in en.eps) n += en.eps[s].length;
    return n;
  }

  // Save one entry (null removes it). Updates locally first, TMDB after.
  function putSeen(type, id, en, meta) {
    var a = acct();
    var map = seenMap(), k = type + ":" + id, had = !!map[k];
    var before = map[k] ? JSON.parse(JSON.stringify(map[k])) : null;
    if (en) {
      if (meta) { en.title = meta.title; en.poster = meta.posterPath || en.poster || null; en.date = meta.date || en.date || ""; }
      map[k] = en;
    } else delete map[k];
    cfg.set("seen", map);
    if (!a || !a.list) return Promise.resolve();
    var item = { media_type: type, media_id: id };
    var p;
    if (!en) p = v4("DELETE", "/list/" + a.list + "/items", { items: [item] }, a.access);
    else {
      item.comment = encode(type, en);
      p = had ? v4("PUT", "/list/" + a.list + "/items", { items: [item] }, a.access)
              : v4("POST", "/list/" + a.list + "/items", { items: [item] }, a.access);
    }
    return p.catch(function (e) {
      var m2 = seenMap();
      if (before) m2[k] = before; else delete m2[k];
      cfg.set("seen", m2);
      throw e;
    });
  }

  function setMovieSeen(id, on, meta) { return putSeen("movie", id, on ? { all: true, eps: {} } : null, meta); }

  // Whole series. seasons = { "1": 10, "2": 8 } (episode counts) marks every episode.
  function setShowSeen(id, on, meta, seasons) {
    if (!on) return putSeen("tv", id, null, meta);
    var en = { all: true, eps: {} };
    for (var s in (seasons || {})) { var l = []; for (var e = 1; e <= seasons[s]; e++) l.push(e); en.eps[s] = l; }
    return putSeen("tv", id, en, meta);
  }

  function setEpisodes(tvId, season, episodes, on, meta, totalEpisodes) {
    var cur = getSeen("tv", tvId);
    var en = cur ? JSON.parse(JSON.stringify(cur)) : { all: false, eps: {} };
    var l = (en.eps[season] || []).slice();
    episodes.forEach(function (e) {
      var i = l.indexOf(e);
      if (on && i < 0) l.push(e);
      if (!on && i >= 0) l.splice(i, 1);
    });
    if (l.length) en.eps[season] = l; else delete en.eps[season];
    if (!on) en.all = false;
    var count = 0; for (var s in en.eps) count += en.eps[s].length;
    if (totalEpisodes && count >= totalEpisodes) en.all = true;
    return putSeen("tv", tvId, (count || en.all) ? en : null, meta);
  }

  /* ---------------- scores (TMDB ratings) ---------------- */
  function ratings() { return cfg.get("ratings") || {}; }
  function loadRatings() {
    var a = acct();
    if (!a) return Promise.resolve(ratings());
    var map = {};
    function all(path, fn) {
      function page(n) {
        return v3("GET", "/account/" + a.account + path, { session_id: a.session, page: n }).then(function (j) {
          (j.results || []).forEach(fn);
          return n < Math.min(j.total_pages || 1, 10) ? page(n + 1) : null;
        });
      }
      return page(1);
    }
    return Promise.all([
      all("/rated/movies", function (r) { map["movie:" + r.id] = r.rating; }),
      all("/rated/tv", function (r) { map["tv:" + r.id] = r.rating; }),
      all("/rated/tv/episodes", function (r) { map["ep:" + r.show_id + ":" + r.season_number + ":" + r.episode_number] = r.rating; })
    ]).then(function () { cfg.set("ratings", map); return map; }).catch(authFail);
  }
  function scoreKey(t) { return t.kind === "ep" ? "ep:" + t.tv + ":" + t.s + ":" + t.e : t.kind + ":" + t.id; }
  function getScore(t) { return ratings()[scoreKey(t)] || null; }
  // t = {kind:"movie"|"tv", id} or {kind:"ep", tv, s, e}; value 1–10, or null to remove
  function setScore(t, value) {
    var a = acct(), map = ratings(), k = scoreKey(t), before = map[k];
    if (value) map[k] = value; else delete map[k];
    cfg.set("ratings", map);
    if (!a) return Promise.resolve();
    var path = t.kind === "ep" ? "/tv/" + t.tv + "/season/" + t.s + "/episode/" + t.e + "/rating" : "/" + t.kind + "/" + t.id + "/rating";
    var p = value ? v3("POST", path, { session_id: a.session }, { value: value }) : v3("DELETE", path, { session_id: a.session });
    return p.catch(function (e) {
      var m2 = ratings(); if (before) m2[k] = before; else delete m2[k]; cfg.set("ratings", m2);
      throw e;
    });
  }

  /* ---------------- new episodes / seasons ---------------- */
  // shows: [{id, title, poster}] ; known: previous state per show ; returns {known, notes}
  function checkNew(shows, known, today) {
    known = known || {};
    var notes = [];
    var queue = shows.slice(0, 60), out = {};
    function one(sh) {
      return v3("GET", "/tv/" + sh.id, { language: cfg.lang() }).then(function (d) {
        var last = d.last_episode_to_air, next = d.next_episode_to_air;
        var cur = {
          last: last ? last.season_number + ":" + last.episode_number : "",
          seasons: d.number_of_seasons || 0,
          soon: next && next.episode_number === 1 ? next.season_number : 0
        };
        var was = known[sh.id];
        var title = d.name || sh.title, poster = d.poster_path || sh.poster || null;
        if (was) {
          if (last && cur.last !== was.last && last.air_date && last.air_date <= today) {
            notes.push({ kind: "episode", tv: sh.id, title: title, poster: poster, s: last.season_number, e: last.episode_number, name: last.name || "", date: last.air_date });
          }
          if (cur.soon && cur.soon !== was.soon && cur.soon > (was.seasons || 0)) {
            notes.push({ kind: "season-soon", tv: sh.id, title: title, poster: poster, s: cur.soon, date: next.air_date || "" });
          } else if (cur.seasons > (was.seasons || 0) && was.seasons && !was.soon) {
            notes.push({ kind: "season", tv: sh.id, title: title, poster: poster, s: cur.seasons, date: today });
          }
        }
        out[sh.id] = cur;
      }).catch(function () { if (known[sh.id]) out[sh.id] = known[sh.id]; });
    }
    // four at a time, kind to TMDB's rate limit
    function run() {
      var batch = queue.splice(0, 4);
      if (!batch.length) return Promise.resolve();
      return Promise.all(batch.map(one)).then(run);
    }
    return run().then(function () { return { known: out, notes: notes }; });
  }

  return {
    configure: configure, canSignIn: canSignIn, acct: acct, signedIn: signedIn,
    startLogin: startLogin, finishLogin: finishLogin, logout: logout,
    watchlist: watchlist, setWatchlist: setWatchlist,
    loadSeen: loadSeen, seenMap: seenMap, getSeen: getSeen, isSeen: isSeen, episodeSeen: episodeSeen, seenCount: seenCount,
    setMovieSeen: setMovieSeen, setShowSeen: setShowSeen, setEpisodes: setEpisodes, putSeen: putSeen,
    loadRatings: loadRatings, getScore: getScore, setScore: setScore,
    checkNew: checkNew, encode: encode, decode: decode, LIST_NAME: LIST_NAME
  };
})();
if (typeof module !== "undefined") module.exports = TmdbSync;
