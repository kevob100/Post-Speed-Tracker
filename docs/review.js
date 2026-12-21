// Review tab (NFL, private): the weekly template review with KOB.
// Data: ./data/nfl/review.enc.json, AES-GCM encrypted by src/template_review.py; decrypted here with
// the password (PBKDF2-SHA256). The tab only shows on this device once unlocked, or with ?review in the URL.
// Decisions and notes stay in this browser (localStorage) and are copied out as one list for Jira.
(function () {
  const PW_KEY = "pst-rev-pw", DEC_KEY = "pst-rev-decisions", RANGE_KEY = "pst-rev-range";
  const REASONS = [
    ["style", "Style only", "var(--red)", "Same facts, reworded to taste", "Desk habit · aim for 0"],
    ["template", "Template wording", "#4493f8", "Right template, wording off or a detail missing", "Fix with Kulina"],
    ["wrong_match", "Wrong template", "#8b6cf0", "The news called for another template or case", "Fix with Kulina"],
    ["other", "Other", "#6b7888", "Typos, facts the template couldn't know", "Look into"],
    ["expected", "Expected", "#3fa58b", "Added a second injury or the game quarter: the data can't supply these yet", "Measured separately"],
  ];
  const RC = Object.fromEntries(REASONS.map(r => [r[0], r]));
  const CHOICES = {
    style: [["template", "Fix the template"], ["either", "Draft was fine"]],
    fix: [["change", "Fix the template"], ["desk", "Draft was fine"]],
    wrong: [["other", "Wrong template: use another"], ["fill", "Right template: change it to handle this"], ["fine", "Draft was fine"]],
    other: [["template", "Fix the template"], ["fine", "Nothing to fix"]],
    ff: [["template", "Should have used a template"], ["fine", "Fine as freeform"]],
  };
  let R = null, pw = null, range = { days: 7, from: null, to: null }, dec = {};
  const $ = s => document.getElementById(s);
  const h = v => v == null ? "" : String(v).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const pct = (a, b) => b ? 100 * a / b : null;
  const fp = v => v == null ? "–" : `${Math.round(v)}%`;
  const day = s => { const [y, m, d] = s.slice(0, 10).split("-"); return `${+m}/${+d}`; };
  const addD = (s, n) => { const x = new Date(s + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const median = xs => { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
  const dur = v => { if (v == null) return "–"; const s = Math.round(v); return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`; };
  const span = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5) + 1;
  try { dec = JSON.parse(localStorage.getItem(DEC_KEY) || "{}"); } catch (e) { dec = {}; }
  try { Object.assign(range, JSON.parse(localStorage.getItem(RANGE_KEY) || "{}")); } catch (e) { /* default */ }

  // ------------------------------------------------------------ unlock
  const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  async function decrypt(blob, pass) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: b64(blob.salt), iterations: blob.iter }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(blob.iv) }, key, b64(blob.ct))));
  }
  async function load(pass) {
    const blob = await fetch("./data/nfl/review.enc.json?t=" + Date.now(), { cache: "no-store" }).then(r => { if (!r.ok) throw new Error("missing"); return r.json(); });
    return markExpected(await decrypt(blob, pass));
  }
  // Edits we expect until the data catches up (KOB review 12/3): a second injury the player database can't hold
  // ('(knee)' -> '(knee/calf)'), and the game quarter when a player leaves a game (no live game feed yet). Counted on their own.
  function expectedKind(p) {
    if (!p.x || p.t === "freeform") return null;
    const q = /\b(first|second|third|fourth) quarter\b|\bovertime\b|\bhalftime\b/i;
    if (q.test(p.p) && !q.test(p.d || "") && p.c !== "returned") return "quarter";  // exits only: returns don't need the quarter
    const a = /\(([^)]+)\)/.exec(p.d || ""), b = /\(([^)]+)\)/.exec(p.p || "");
    if (a && b && b[1].includes("/") && !a[1].includes("/") && b[1].toLowerCase().split("/").map(x => x.trim()).includes(a[1].toLowerCase().trim())) return "second injury";
    return null;
  }
  function markExpected(R) {
    (R.posts || []).forEach(p => { const k = expectedKind(p); if (k) { p.reason0 = p.reason; p.reason = "expected"; p.exp = k; } });
    return R;
  }
  function gate(msg) {
    $("rev").innerHTML = `<form class="rv-gate sm-card" id="rv-gate">
      <h2>Template review</h2>
      <p>Private to Nick. Type the password to open this week's review.</p>
      <label for="rv-pw">Password</label>
      <div class="rv-gate-row"><input id="rv-pw" type="password" autocomplete="current-password" required>
      <button type="submit" class="rv-btn primary">Open</button></div>
      ${msg ? `<p class="rv-err" role="alert">${h(msg)}</p>` : ""}</form>`;
    $("rv-gate").onsubmit = async e => {
      e.preventDefault();
      const v = $("rv-pw").value;
      try { R = await load(v); }
      catch (err) { gate(err.message === "missing" ? "The review data isn't published yet. It appears after the next nightly run." : "That password didn't open it. Check it and try again."); return; }
      pw = v; try { localStorage.setItem(PW_KEY, v); } catch (e2) { /* private window: unlocked for this visit only */ }
      render();
    };
    setTimeout(() => $("rv-pw") && $("rv-pw").focus(), 0);
  }

  // ------------------------------------------------------------ data
  function bounds() {
    const last = R.cases.reduce((m, c) => c[0] > m ? c[0] : m, "");
    const today = new Date().toISOString().slice(0, 10);
    const lastFull = last >= today ? addD(today, -1) : last;
    if (range.days) return { from: addD(lastFull, -(range.days - 1)), to: lastFull, last: lastFull };
    return { from: range.from || addD(lastFull, -6), to: range.to || lastFull, last: lastFull };
  }
  function sum(from, to) {
    const s = { tp: 0, fp: 0, ts: 0, tu: 0, fs: 0, fu: 0, cases: {} };
    for (const [d, t, c, posts, scored, un, dist] of R.cases) {
      if (d < from || d > to) continue;
      const ff = t === "freeform";
      s[ff ? "fp" : "tp"] += posts; s[ff ? "fs" : "ts"] += scored; s[ff ? "fu" : "tu"] += un;
      if (!ff) { const k = t + "|" + c, o = s.cases[k] || (s.cases[k] = { t, c, posts: 0, scored: 0, un: 0, dist: 0 }); o.posts += posts; o.scored += scored; o.un += un; o.dist += dist; }
    }
    s.share = pct(s.tp, s.tp + s.fp); s.unedited = pct(s.tu, s.ts); s.auto = pct(s.tu, s.tp + s.fp);
    return s;
  }
  function daily(from, to) {
    const out = [];
    for (let d = from; d <= to; d = addD(d, 1)) {
      const a = sum(d, d), w = sum(addD(d, -6), d);
      out.push([d, a.share, a.unedited, w.share, w.unedited, a.tp, a.tp + a.fp, a.tu, a.ts]);
    }
    return out;
  }
  const inRange = (p, from, to) => p.at.slice(0, 10) >= from && p.at.slice(0, 10) <= to;
  function rule(t, c) {
    const C = R.catalog; if (!C) return null;
    if (t === "catalog") { const x = C.types.find(y => y.type === c); return x ? { title: x.type, section: x.section, lines: [x.wording, ...x.notes] } : null; }
    const rows = (C.legacy || []).filter(x => x.template === t);
    return rows.length ? { title: t.replace(/_/g, " ") + " (older template)", lines: rows.map(x => `${x.variant}: ${x.wording}`) } : null;
  }
  const caseName = (t, c) => t === "catalog" ? (c || "catalog") : `${t.replace(/_/g, " ")}${c ? " · " + c : ""}`;

  // Word diff (LCS on words): removed words struck, added words marked.
  function diff(a, b) {
    const A = (a || "").split(/(\s+)/).filter(Boolean), B = (b || "").split(/(\s+)/).filter(Boolean);
    if (A.length * B.length > 250000) return `<span>${h(b)}</span>`;
    const n = A.length, m = B.length, L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0, out = "", del = "", ins = "";
    const flush = () => { if (del.trim()) out += `<del>${h(del)}</del>`; else out += h(del); if (ins.trim()) out += `<ins>${h(ins)}</ins>`; else out += h(ins); del = ins = ""; };
    while (i < n || j < m) {
      if (i < n && j < m && A[i] === B[j]) { flush(); out += h(A[i]); i++; j++; }
      else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) { ins += B[j++]; }
      else { del += A[i++]; }
    }
    flush();
    return out;
  }

  // ------------------------------------------------------------ decisions
  // dec[id] = { kind, title, n, choice, note, ex, ts, day }. Saved to localStorage and, once linked,
  // to a local JSON file (Chrome's File System Access API) on every change, so nothing gets lost.
  const today = () => new Date().toLocaleDateString("en-CA");
  let fileHandle = null, fileState = "none", writeTimer = null;   // fileState: none | linked | needs-permission | error | unsupported
  const idb = (op, val) => new Promise(res => {
    try {
      const rq = indexedDB.open("pst-review", 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore("kv");
      rq.onsuccess = () => { const tx = rq.result.transaction("kv", op === "get" ? "readonly" : "readwrite"), st = tx.objectStore("kv");
        const r = op === "get" ? st.get("file") : st.put(val, "file"); r.onsuccess = () => res(r.result); r.onerror = () => res(null); };
      rq.onerror = () => res(null);
    } catch (e) { res(null); }
  });
  function merge(other) {
    Object.entries(other || {}).forEach(([id, d]) => { if (!dec[id] || (d.ts || "") > (dec[id].ts || "")) dec[id] = d; });
  }
  async function readFile() {
    try { const txt = await (await fileHandle.getFile()).text(); if (txt.trim()) merge((JSON.parse(txt) || {}).decisions); } catch (e) { /* empty or new file */ }
  }
  function writeFile() {
    if (!fileHandle || fileState !== "linked") return;
    clearTimeout(writeTimer);
    writeTimer = setTimeout(async () => {
      try { const w = await fileHandle.createWritable(); await w.write(JSON.stringify({ updated: new Date().toISOString(), decisions: dec }, null, 1)); await w.close(); fileState = "linked"; }
      catch (e) { fileState = "error"; }
      tray();
    }, 250);
  }
  async function initFile() {
    if (!window.showSaveFilePicker) { fileState = "unsupported"; return; }
    fileHandle = await idb("get");
    if (!fileHandle) { fileState = "none"; return; }
    const p = await fileHandle.queryPermission({ mode: "readwrite" }).catch(() => "denied");
    if (p === "granted") { fileState = "linked"; await readFile(); saveLocal(); } else fileState = "needs-permission";
  }
  async function linkFile() {
    try {
      fileHandle = await window.showSaveFilePicker({ suggestedName: "decisions.json", types: [{ description: "JSON", accept: { "application/json": [".json"] } }] });
      await idb("put", fileHandle); fileState = "linked"; await readFile(); save(); render();
    } catch (e) { /* picker cancelled */ }
  }
  async function reconnectFile() {
    const p = await fileHandle.requestPermission({ mode: "readwrite" }).catch(() => "denied");
    if (p === "granted") { fileState = "linked"; await readFile(); save(); render(); }
  }
  function saveLocal() { try { localStorage.setItem(DEC_KEY, JSON.stringify(dec)); } catch (e) { /* private window */ } }
  function save() { saveLocal(); writeFile(); tray(); }
  function setDec(id, base, patch) {
    const cur = dec[id] || {}, next = { ...cur, ...base, ...patch, ts: new Date().toISOString(), day: today() };
    if (!next.choice && !next.note) delete dec[id]; else dec[id] = next;
    save();
  }
  function label(kind, v) { const o = (CHOICES[kind] || []).find(x => x[0] === v); return o ? o[1] : ""; }
  const NEW_TPL = "(new template)";
  const SEC = { style: "Style edits", fix: "Template wording", wrong: "Wrong template picked", other: "Other edits", ff: "Freeform posts" };
  function markdown(all) {
    const b = bounds(), items = Object.values(dec).filter(x => all || x.day === today());
    let md = `Template review, NFL, ${day(b.from)}–${day(b.to)}${all ? " (every decision on file)" : ""}\n`;
    for (const k of Object.keys(SEC)) {
      const xs = items.filter(x => x.kind === k);
      if (!xs.length) continue;
      md += `\n${SEC[k]}\n`;
      xs.forEach(x => {
        md += k === "wrong"
          ? `- Picked ${x.title} (${x.n} post${x.n === 1 ? "" : "s"})${x.choice === "other" ? (x.note === NEW_TPL ? ": wrong template, needs a new one" : x.note ? `: wrong template, use ${x.note}` : ": wrong template") : x.choice === "fill" ? `: right template, change it${x.note ? `. ${x.note}` : ""}` : x.choice ? `: ${label(k, x.choice)}${x.note ? `. ${x.note}` : ""}` : x.note ? `. ${x.note}` : ""}\n`
          : `- ${x.title} (${x.n} post${x.n === 1 ? "" : "s"})${x.choice ? `: ${label(k, x.choice)}` : ""}${x.note ? `. ${x.note}` : ""}\n`;
        if (x.ex && x.ex.p) md += `  e.g. ${x.ex.d ? `Draft: ${x.ex.d.replace(/\n+/g, " ")} | ` : ""}Posted: ${x.ex.p.replace(/\n+/g, " ")}\n`;
      });
    }
    return md;
  }
  function tray() {
    const el = $("rv-tray"); if (!el) return;
    const n = Object.values(dec).filter(x => x.day === today()).length, total = Object.keys(dec).length;
    el.querySelector(".rv-tray-n").textContent = n ? `${n} decided today` : total ? `${total} decision${total === 1 ? "" : "s"} on file, none today` : "No decisions yet";
    $("rv-copy").disabled = !n; $("rv-show").disabled = !total;
    const f = $("rv-file"), map = {
      linked: [`Saving to ${fileHandle && fileHandle.name}`, "ok", null],
      none: ["Link save file", "", "link"], "needs-permission": [`Reconnect ${fileHandle && fileHandle.name}`, "warn", "reconnect"],
      error: ["Couldn't write the file: reconnect", "warn", "reconnect"], unsupported: ["Saved in this browser only", "", null] };
    const [txt, cls, act] = map[fileState] || map.none;
    f.textContent = txt; f.className = `rv-file ${cls}`; f.disabled = !act; f.dataset.act = act || "";
    const pre = $("rv-md"); if (pre && !pre.hidden) pre.textContent = markdown(true);
  }

  // ------------------------------------------------------------ pieces
  function delta(cur, prev, good = "up") {
    if (cur == null || prev == null) return `<span class="rv-delta">no earlier data</span>`;
    const d = Math.round(cur - prev);
    if (!d) return `<span class="rv-delta">same as the ${span(bounds().from, bounds().to)} days before</span>`;
    const better = good === "up" ? d > 0 : d < 0;
    return `<span class="rv-delta ${better ? "good" : "bad"}">${d > 0 ? "▲" : "▼"} ${Math.abs(d)} pts</span> <span class="rv-delta">vs ${fp(prev)} the ${span(bounds().from, bounds().to)} days before</span>`;
  }
  function post(p, opts = {}) {
    const edited = p.x > 0;
    const meta = [day(p.at), opts.showCase !== false && p.t !== "freeform" ? caseName(p.t, p.c) : "", p.m ? "Add Line" : "", opts.freeform ? "" : edited ? `${Math.round(p.x * 100)}% changed` : "sent as is"].filter(Boolean).join(" · ");
    const body = opts.freeform ? `<div class="rv-txt">${h(p.p)}</div>${p.d && p.d !== p.p ? `<div class="rv-sub">AI draft: ${h(p.d)}</div>` : ""}`
      : p.x > .35 ? `<div class="rv-sub rv-was">Draft: ${h(p.d)}</div><div class="rv-txt">Posted: ${h(p.p)}</div>`
      : `<div class="rv-txt rv-diff">${edited ? diff(p.d, p.p) : h(p.p)}</div>`;
    return `<li class="rv-post"><div class="rv-meta">${h(meta)}</div>${body}</li>`;
  }
  function posts(list, opts, show = 3) {
    if (!list.length) return "";
    const head = list.slice(0, show).map(p => post(p, opts)).join(""), rest = list.slice(show);
    return `<ul class="rv-posts">${head}</ul>${rest.length ? `<details class="rv-more"><summary>${rest.length} more</summary><ul class="rv-posts">${rest.map(p => post(p, opts)).join("")}</ul></details>` : ""}`;
  }
  function ruleBox(t, c, open) {
    const r = rule(t, c);
    if (!r) return `<p class="rv-sub">No rule on file for ${h(caseName(t, c))}.</p>`;
    return `<details class="rv-rule"${open ? " open" : ""}><summary>Template rule: ${h(r.title)}${r.section ? ` <span>${h(r.section)}</span>` : ""}</summary>
      <div class="rv-rule-body">${r.lines.map(l => `<p>${h(l)}</p>`).join("")}</div></details>`;
  }
  // A call made before this tool existed (config review_standing_calls), matched on the pattern's words.
  // A KOB call covers a style swap 'A' -> 'B' only when it swaps one of the call's terms for another
  // ('injury report' -> 'practice report'), or only adds a term ('remained' -> 'remained listed as').
  function standingFor(pattern) {
    const m = /'([^']+)'\s*->\s*'([^']+)'/.exec(pattern || ""); if (!m) return null;
    const A = m[1].toLowerCase(), B = m[2].toLowerCase(), words = x => x.split(/\W+/).filter(Boolean);
    return (R.standing || []).find(x => { const T = (x.match || []).map(t => String(t).toLowerCase());
      const swap = T.some(ti => A.includes(ti) && !B.includes(ti)) && T.some(tj => B.includes(tj) && !A.includes(tj));
      const adds = words(A).every(w => words(B).includes(w)) && T.some(t => B.includes(t) && !A.includes(t));
      return swap || adds; }) || null;
  }
  const NOT_GROUPED = "Not grouped yet (labels come with the nightly run)";
  const group = (xs, key) => { const m = new Map(); xs.forEach(x => { const k = key(x) || NOT_GROUPED; (m.get(k) || m.set(k, []).get(k)).push(x); }); return [...m.entries()].sort((a, b) => b[1].length - a[1].length); };

  // Everything that takes a decision, in review order: style, then wording/matching, then freeform.
  function buildItems(judged, ffPosts) {
    const items = [];
    group(judged.filter(p => p.reason === "style"), p => p.pat).forEach(([pat, xs]) => {
      if (pat === NOT_GROUPED) return;
      items.push({ id: "style:" + pat, kind: "style", title: pat, list: xs, cases: [...new Set(xs.map(p => caseName(p.t, p.c)))], t: xs[0].t, c: xs[0].c, sug: xs[0].sug, standing: standingFor(pat) });
    });
    group(judged.filter(p => p.reason === "template"), p => p.t + "|" + p.c).forEach(([k, xs]) => {
      const [t, c] = k.split("|");
      items.push({ id: "fix:" + k, kind: "fix", title: caseName(t, c), list: xs, t, c, pats: group(xs, p => p.pat) });
    });
    // Wrong template picked: one card per template that was picked; the review names the one it should have been.
    group(judged.filter(p => p.reason === "wrong_match"), p => p.t + "|" + p.c).forEach(([k, xs]) => {
      const [t, c] = k.split("|");
      items.push({ id: "wrong:" + k, kind: "wrong", title: caseName(t, c), list: xs, t, c });
    });
    group(judged.filter(p => p.reason === "other"), p => p.t + "|" + p.c).forEach(([k, xs]) => {
      const [t, c] = k.split("|");
      items.push({ id: "other:" + k, kind: "other", title: caseName(t, c), list: xs, t, c });
    });
    // Last: each freeform post on its own. Should a template have written it?
    ffPosts.forEach(p => items.push({ id: "ff:" + p.id, kind: "ff", title: "Freeform", list: [p],
      t: p.fit === "existing" && p.ftype ? "catalog" : null, c: p.ftype }));
    // KOB's examples first (he runs the review), then newest.
    const kob = p => p.ed === "Kevin O'Brien" ? 0 : 1;
    items.forEach(it => { it.list = [...it.list].sort((a, b) => kob(a) - kob(b) || (a.at < b.at ? 1 : -1)); it.n = it.list.length; it.ex = it.list[0]; });
    return items;
  }
  // Decided = you answered it before, or a standing KOB call covers it. Either way the wizard skips it.
  function decidedBy(it) {
    const d = dec[it.id];
    if (d && d.choice) return { by: "you", when: d.day, text: label(it.kind, d.choice), note: d.note };
    if (it.standing) return { by: "KOB", when: it.standing.when, text: it.standing.call };
    return null;
  }

  // ------------------------------------------------------------ takeaways (computed for the range shown)
  function takeaways(cur, prev, caseRows, judged, items) {
    const out = [], n = span(bounds().from, bounds().to);
    const move = (a, b) => a == null || b == null ? "" : Math.round(a - b) > 0 ? `, up ${Math.round(a - b)} pts on the ${n} days before` : Math.round(a - b) < 0 ? `, down ${Math.round(b - a)} pts on the ${n} days before` : ", flat on the period before";
    out.push(`Templates wrote <b>${fp(cur.share)}</b> of posts (${cur.tp} of ${cur.tp + cur.fp})${move(cur.share, prev.share)}.`);
    out.push(`<b>${fp(cur.unedited)}</b> of template posts went out unedited (${cur.tu} of ${cur.ts})${move(cur.unedited, prev.unedited)}.`);
    const bad = caseRows.filter(o => o.scored >= 5 && (o.unp || 0) <= 15).sort((a, b) => b.scored - a.scored).slice(0, 4);
    if (bad.length) { const s = bad.reduce((a, o) => a + o.scored, 0), u = bad.reduce((a, o) => a + o.un, 0), chg = bad.reduce((a, o) => a + o.dist, 0) / s * 100;
      out.push(`Almost never sent as is: ${bad.map(o => `<b>${h(caseName(o.t, o.c))}</b>`).join(", ")}. ${u} of ${s} unedited; editors change about ${fp(chg)} of each draft.`); }
    const good = caseRows.filter(o => o.scored >= 5 && (o.unp || 0) >= 50).sort((a, b) => b.unp - a.unp).slice(0, 3);
    if (good.length) out.push(`Holding up: ${good.map(o => `${h(caseName(o.t, o.c))} (${fp(o.unp)})`).join(", ")}.`);
    if (judged.length) {
      const st = judged.filter(p => p.reason === "style"), top = group(st, p => p.pat).filter(([k]) => k !== NOT_GROUPED)[0];
      out.push(`Style-only edits are <b>${fp(pct(st.length, judged.length))}</b> of judged edits${top ? `; the most common is <b>${h(top[0])}</b> (${top[1].length})` : ""}.`);
    }
    const settled = items.filter(it => { const d = decidedBy(it); return d && (it.standing || ["either", "desk", "fine"].includes((dec[it.id] || {}).choice)); });
    const again = settled.reduce((a, it) => a + it.n, 0);
    if (again) out.push(`The desk made <b>${again} edit${again === 1 ? "" : "s"}</b> you've already called fine as is (${settled.slice(0, 3).map(it => h(it.title)).join(", ")}). That's a desk habit, not a template fix.`);
    return out;
  }

  // Edits the desk keeps making after KOB (or you) already said send the draft as is.
  function stillFixing(items) {
    const calls = new Map();
    items.forEach(it => {
      const d = decidedBy(it); if (!d) return;
      const fine = it.standing || ["either", "desk", "fine"].includes((dec[it.id] || {}).choice); if (!fine) return;
      const key = it.standing ? it.standing.call : d.text;
      const o = calls.get(key) || calls.set(key, { call: key, who: d.by === "KOB" ? `KOB, ${day(d.when)}` : `You, ${day(d.when)}`, list: [] }).get(key);
      o.list.push(...it.list);
    });
    const rows = [...calls.values()].sort((a, b) => b.list.length - a.list.length), n = rows.reduce((a, o) => a + o.list.length, 0);
    if (!n) return "";
    const eds = l => { const c = {}; l.forEach(p => { const k = p.ed || "Unknown"; c[k] = (c[k] || 0) + 1; }); return Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${h(k)} ${v}`).join(", "); };
    return `<section class="rv-step" aria-labelledby="rv-sf"><h3 class="rv-h rv-hot" id="rv-sf">Still fixing what's already been called fine</h3>
      <div class="sm-card rv-still"><p class="rv-still-lede"><b>${n} edit${n === 1 ? "" : "s"}</b> this range changed a draft that was already called fine to send as is. These are pure desk habit: no template change will remove them.</p>
      <table><thead><tr><th class="rv-l">The call</th><th>Edits</th><th class="rv-l">Who made them</th><th class="rv-l">Example</th></tr></thead>
      <tbody>${rows.map(o => { const p = o.list.find(x => x.ed === "Kevin O'Brien") || o.list[0];
        return `<tr><td class="rv-l"><b>${h(o.call)}</b><div class="rv-sub">${h(o.who)}</div></td><td>${o.list.length}</td><td class="rv-l">${eds(o.list)}</td>
          <td class="rv-l rv-still-ex"><div class="rv-sub">${h(p.d)}</div><div>${h(p.p)}</div>
            ${o.list.length > 1 ? `<details class="rv-still-all"><summary>All ${o.list.length} examples</summary>${[...o.list].sort((a, b) => a.at < b.at ? 1 : -1).map(x =>
              `<div class="rv-still-one"><div class="rv-sub">${h([x.ed, day(x.at)].filter(Boolean).join(" · "))}${x.src ? ` · <a href="https://x.com/i/status/${h(x.src)}" target="_blank" rel="noopener">Source ↗</a>` : ""}</div><div>${diff(x.d, x.p)}</div></div>`).join("")}</details>` : ""}</td></tr>`; }).join("")}</tbody></table></div></section>`;
  }

  // Which template it should have used: the picked template's own section first, then the rest by section.
  function tplPicker(it, cur) {
    const T = ((R.catalog || {}).types || []).filter(x => x.type !== it.c && x.section !== "FREEFORM");
    const home = (T.find(x => x.type === it.c) || ((R.catalog || {}).types || []).find(x => x.type === it.c) || {}).section;
    const secs = [...new Set(T.map(x => x.section))].sort((a, b) => (b === home) - (a === home));
    const pick = T.find(x => x.type === cur);
    return `<select id="rv-wz-tpl" aria-label="Template it should have used"><option value="">Which template should it have used?</option>
      <option value="${NEW_TPL}"${cur === NEW_TPL ? " selected" : ""}>No template fits: needs a new one</option>
      ${secs.map(sc => `<optgroup label="${h(sc)}">${T.filter(x => x.section === sc).map(x => `<option value="${h(x.type)}"${x.type === cur ? " selected" : ""}>${h(x.type)}</option>`).join("")}</optgroup>`).join("")}</select>
      ${pick ? `<p class="rv-tplw"><span>${h(pick.type)} says</span>${h(pick.wording)}</p>` : ""}`;
  }

  // ------------------------------------------------------------ wizard
  let WZ = { open: false, queue: [], i: 0, items: [] };
  // Impact = posts the item touches in the range. High first, then medium; low only on request or once it's all that's left.
  const TIER = it => it.n >= 4 ? "high" : it.n >= 2 ? "medium" : "low";
  const TIER_NAME = { high: "High impact", medium: "Medium", low: "Low" };
  const KIND_ORDER = { style: 0, fix: 1, wrong: 2, other: 3, ff: 4 };
  const byImpact = (a, b) => b.n - a.n || KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
  // One example at a time: draft and posted on two plain lines, who posted it, the suggested fix; the rule on demand.
  function exampleCard(it) {
    const xs = it.list, k = Math.min(WZ.ex || 0, xs.length - 1), p = xs[k], ff = it.kind === "ff";
    const who = [p.ed, day(p.at)].filter(Boolean).join(" · ");
    const sug = p.sug || (!ff || !p.fit ? "" : p.fit === "existing" ? `Closest template: ${p.ftype}` : p.fit === "new" ? `No template for this yet; could be ${p.ftype}` : "Looks like a one-off");
    return `<dl class="rv-ex">
        ${p.d && (!ff || p.d !== p.p) ? `<dt>${ff ? "AI draft" : "Draft"}</dt><dd class="rv-ex-d">${h(p.d)}</dd>` : ""}
        <dt>Posted</dt><dd>${h(p.p)}</dd></dl>
      <div class="rv-ex-meta"><span>${h(who)}${p.src ? ` · <a href="https://x.com/i/status/${h(p.src)}" target="_blank" rel="noopener">Source tweet ↗</a>` : ""}</span>${xs.length > 1 ? `<span class="rv-ex-nav"><button type="button" class="rv-icon" id="rv-ex-prev" aria-label="Previous example" ${k ? "" : "disabled"}>‹</button>${k + 1} of ${xs.length} examples<button type="button" class="rv-icon" id="rv-ex-next" aria-label="Next example" ${k < xs.length - 1 ? "" : "disabled"}>›</button></span>` : ""}</div>
      ${it.kind === "wrong" && rule(it.t, it.c) ? `<p class="rv-tplw"><span>${h(it.title)} says</span>${h(rule(it.t, it.c).lines[0])}</p>` : ""}
      ${it.kind === "wrong" && p.why ? `<p class="rv-why">${h(p.why)}</p>` : ""}
      ${sug ? `<p class="rv-sug">${h(sug)}</p>` : ""}
      ${p.via ? `<p class="rv-via">Via ${h(p.via)}${p.dvia && p.dvia !== p.via ? ` <span class="rv-sub">(draft had ${h(p.dvia)})</span>` : ""}</p>` : ""}
      ${p.src ? `<details class="rv-rule rv-srcbox"><summary>Show source tweet</summary><iframe loading="lazy" title="Source tweet" src="https://platform.twitter.com/embed/Tweet.html?id=${h(p.src)}&theme=dark&dnt=true"></iframe></details>` : ""}
      ${it.t ? ruleBox(it.t, it.c).replace("Template rule:", "Show rule:") : ""}`;
  }
  function renderWizard() {
    const host = $("rv-wz"); if (!host) return;
    host.classList.toggle("rv-wz-full", WZ.open); document.documentElement.classList.toggle("rv-noscroll", WZ.open);
    if (WZ.open) host.scrollTop = 0;
    const items = WZ.items, open = items.filter(it => !decidedBy(it)), done = items.filter(it => decidedBy(it));
    if (!WZ.open) {
      const t = k => open.filter(it => TIER(it) === k), hi = t("high"), md = t("medium"), lo = t("low");
      const main = [...hi, ...md].sort(byImpact), all = [...open].sort(byImpact);
      host.innerHTML = `<div class="sm-card rv-wz-start">
        <div><div class="rv-wz-n">${hi.length}</div><div class="rv-sub">high impact<br>4+ posts each</div></div>
        <div><div class="rv-wz-n">${md.length}</div><div class="rv-sub">medium<br>2–3 posts</div></div>
        <div><div class="rv-wz-n quiet">${lo.length}</div><div class="rv-sub">low<br>1 post</div></div>
        <div><div class="rv-wz-n quiet">${done.length}</div><div class="rv-sub">already<br>decided</div></div>
        <div class="rv-wz-start-c"><p>${open.length ? `Biggest first: ${hi.length + md.length ? `${hi.length + md.length} high and medium items cover ${main.reduce((a, it) => a + it.n, 0)} posts.` : "Only low-impact items are left."}` : "Nothing new to decide in this range."}</p>
          <div class="rv-wz-go"><button type="button" class="rv-btn primary" id="rv-wz-go" ${open.length ? "" : "disabled"}>${main.length ? "Start: high and medium" : "Start: low"}</button>
          ${main.length && lo.length ? `<button type="button" class="rv-btn quiet" id="rv-wz-all">Include the ${lo.length} low</button>` : ""}</div></div></div>`;
      const startWith = list => { WZ.queue = list.map(it => it.id); WZ.i = 0; WZ.ex = 0; WZ.open = true; renderWizard(); };
      const go = $("rv-wz-go"); if (go) go.onclick = () => startWith(main.length ? main : all);
      const al = $("rv-wz-all"); if (al) al.onclick = () => startWith(all);
      return;
    }
    if (WZ.i >= WZ.queue.length) {
      const answered = WZ.queue.filter(id => dec[id] && dec[id].choice).length;
      host.innerHTML = `<div class="sm-card rv-wz-done"><h4>Done: ${answered} of ${WZ.queue.length} answered</h4>
        <p class="rv-sub">Copy today's decisions from the bar below to turn them into Jira tickets.</p>
        <div class="rv-wz-nav"><button type="button" class="rv-btn" id="rv-wz-back">← Back</button>
        ${WZ.queue.length > answered ? `<button type="button" class="rv-btn" id="rv-wz-skipped">Go through the ${WZ.queue.length - answered} skipped</button>` : ""}
        ${(() => { const lo = items.filter(it => !decidedBy(it) && TIER(it) === "low" && !WZ.queue.includes(it.id)); return lo.length ? `<button type="button" class="rv-btn" id="rv-wz-low">Go through the ${lo.length} low</button>` : ""; })()}
        <button type="button" class="rv-btn quiet" id="rv-wz-close">Close</button></div></div>`;
      const lw = $("rv-wz-low"); if (lw) lw.onclick = () => { WZ.queue = items.filter(it => !decidedBy(it) && TIER(it) === "low").sort(byImpact).map(it => it.id); WZ.i = 0; WZ.ex = 0; renderWizard(); };
      $("rv-wz-back").onclick = () => { WZ.i = WZ.queue.length - 1; renderWizard(); };
      const sk = $("rv-wz-skipped"); if (sk) sk.onclick = () => { WZ.queue = WZ.queue.filter(id => !(dec[id] && dec[id].choice)); WZ.i = 0; renderWizard(); };
      $("rv-wz-close").onclick = () => { WZ.open = false; render(); };
      return;
    }
    const it = items.find(x => x.id === WZ.queue[WZ.i]);
    if (!it) { WZ.i++; renderWizard(); return; }
    const d = dec[it.id] || {}, opts = CHOICES[it.kind], prior = decidedBy(it);
    const unit = it.kind === "ff" ? "" : "edit";
    host.innerHTML = `<div class="sm-card rv-wz">
      <div class="rv-wz-top"><span class="rv-wz-kind">${WZ.i + 1} of ${WZ.queue.length} · <span class="rv-tier ${TIER(it)}">${TIER_NAME[TIER(it)]}</span> · <b>${it.kind === "wrong" ? "Picked: " : ""}${h(it.title)}</b>${unit ? ` · ${it.n} ${unit}${it.n === 1 ? "" : "s"}` : ""}</span>
        <span class="rv-dots" aria-hidden="true">${WZ.queue.map((id, k) => `<i class="${k === WZ.i ? "cur" : dec[id] && dec[id].choice ? "done" : ""}"></i>`).join("")}</span></div>
      ${prior && prior.by === "you" && d.day !== today() ? `<p class="rv-standing">You decided ${day(prior.when)}: ${h(prior.text)}</p>` : ""}
      <div class="rv-wz-body">${exampleCard(it)}</div>
      <div class="rv-dec">
        <div class="rv-chips" role="group" aria-label="Decision">${opts.map(([v, t], k) => `<button type="button" data-v="${v}" class="${d.choice === v ? "on" : ""}" aria-pressed="${d.choice === v}"><kbd>${k + 1}</kbd>${h(t)}</button>`).join("")}<button type="button" data-skip="1"><kbd>${opts.length + 1}</kbd>Skip</button></div>
        ${it.kind === "wrong" && d.choice === "other" ? tplPicker(it, d.note) : it.kind === "wrong" ? `<textarea rows="1" id="rv-wz-note" placeholder="${d.choice === "fill" ? "What should it handle? (e.g. say 'upgraded to' when the status improved)" : "Note (optional)"}" aria-label="Note">${h(d.note || "")}</textarea>`
        : `<textarea rows="1" id="rv-wz-note" placeholder="${it.kind === "ff" ? "Which template? (optional)" : "Note (optional)"}" aria-label="Note">${h(d.note || "")}</textarea>`}</div>
      <div class="rv-wz-nav"><button type="button" class="rv-btn quiet" id="rv-wz-close">Close</button>
        <button type="button" class="rv-btn" id="rv-wz-back" ${WZ.i ? "" : "disabled"}>← Back</button>
        <button type="button" class="rv-btn primary" id="rv-wz-next">Next →</button></div></div>`;
    const base = { kind: it.kind, title: it.title, n: it.n, ex: it.ex ? { d: it.ex.d, p: it.ex.p } : null };
    const pick = v => { const cur = dec[it.id] || {}; setDec(it.id, base, { choice: cur.choice === v ? null : v }); renderWizard(); };
    host.querySelectorAll(".rv-chips button[data-v]").forEach(b => b.onclick = () => pick(b.dataset.v));
    host.querySelector(".rv-chips [data-skip]").onclick = () => { WZ.i++; WZ.ex = 0; renderWizard(); };
    const pv = $("rv-ex-prev"), nx = $("rv-ex-next");
    if (pv) pv.onclick = () => { WZ.ex = Math.max(0, (WZ.ex || 0) - 1); renderWizard(); };
    if (nx) nx.onclick = () => { WZ.ex = Math.min(it.list.length - 1, (WZ.ex || 0) + 1); renderWizard(); };
    const sel = $("rv-wz-tpl"); if (sel) sel.onchange = () => { setDec(it.id, base, { note: sel.value }); renderWizard(); };
    const ta = $("rv-wz-note") || { tagName: "", style: {} }, grow = () => { if (ta.tagName !== "TEXTAREA") return; ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; };
    ta.oninput = () => { grow(); setDec(it.id, base, { note: ta.value.trim() }); }; grow();
    $("rv-wz-back").onclick = () => { WZ.i = Math.max(0, WZ.i - 1); WZ.ex = 0; renderWizard(); };
    $("rv-wz-next").onclick = () => { WZ.i++; WZ.ex = 0; renderWizard(); };
    $("rv-wz-close").onclick = () => { WZ.open = false; render(); };
    WZ.pick = pick; WZ.nOpts = opts.length; WZ.nEx = it.list.length;
  }
  addEventListener("keydown", e => {
    if (!WZ.open || !document.body.classList.contains("sp-rev") || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.matches("textarea, input, select")) { if (e.key === "Escape") e.target.blur(); return; }
    const inCard = WZ.i < WZ.queue.length;
    if (e.key === "Escape") { e.preventDefault(); WZ.open = false; render(); return; }
    if (inCard && /^[1-9]$/.test(e.key) && +e.key <= WZ.nOpts) { e.preventDefault(); WZ.pick(CHOICES[(WZ.items.find(x => x.id === WZ.queue[WZ.i]) || {}).kind][+e.key - 1][0]); }
    else if (inCard && +e.key === WZ.nOpts + 1) { e.preventDefault(); WZ.i++; WZ.ex = 0; renderWizard(); }
    else if (e.key === "Enter") { e.preventDefault(); WZ.i = Math.min(WZ.queue.length, WZ.i + 1); WZ.ex = 0; renderWizard(); }
    else if (inCard && e.key === "ArrowRight") { e.preventDefault(); WZ.ex = Math.min(WZ.nEx - 1, (WZ.ex || 0) + 1); renderWizard(); }
    else if (inCard && e.key === "ArrowLeft") { e.preventDefault(); WZ.ex = Math.max(0, (WZ.ex || 0) - 1); renderWizard(); }
  });

  // By template case: sortable, small cases hidden, each row marked against the unedited goal.
  let CS = { k: "unp", dir: 1, min: 5, open: new Set() }, CASES = [], CGOAL = 75;
  function caseTable() {
    const host = $("rv-cases"); if (!host) return;
    const cols = [["name", "Template case"], ["posts", "Posts"], ["unp", "Sent unedited"], ["chg", "Share of draft changed"], ["ox", "Time editing"], [null, "Why edited (sample)"], [null, "vs goal"]];
    const val = (o, k) => k === "name" ? caseName(o.t, o.c) : o[k] == null ? -1 : o[k];
    const rows = CASES.filter(o => o.posts >= CS.min).sort((a, b) => { const x = val(a, CS.k), y = val(b, CS.k);
      return (typeof x === "string" ? x.localeCompare(y) : x - y) * CS.dir || b.posts - a.posts; });
    const hidden = CASES.length - rows.length, below = rows.filter(o => (o.unp || 0) < CGOAL).length;
    host.innerHTML = `<div class="rv-cases-ctl"><span class="rv-sub">${below} of ${rows.length} below the ${CGOAL}% unedited goal</span>
        <span class="seg-chips" role="group" aria-label="Minimum posts">${[[5, "5+ posts"], [10, "10+"], [1, "All"]].map(([v, t]) => `<button type="button" data-min="${v}" class="${CS.min === v ? "on" : ""}" aria-pressed="${CS.min === v}">${t}</button>`).join("")}</span></div>
      <table><thead><tr>${cols.map(([k, t]) => k ? `<th aria-sort="${CS.k === k ? (CS.dir > 0 ? "ascending" : "descending") : "none"}"><button type="button" class="rv-sort" data-k="${k}">${t}${CS.k === k ? (CS.dir > 0 ? " ▲" : " ▼") : ""}</button></th>` : `<th>${t}</th>`).join("")}</tr></thead>
      <tbody>${rows.map(o => { const ok = (o.unp || 0) >= CGOAL, key = o.t + "|" + o.c, open = CS.open.has(key);
        return `<tr class="rv-case-row${open ? " open" : ""}" data-case="${h(key)}" tabindex="0" aria-expanded="${open}"><td><span class="rv-caret" aria-hidden="true">${open ? "▾" : "▸"}</span>${h(caseName(o.t, o.c))}</td><td>${o.posts}</td>
        <td><span class="rv-meter${ok ? " ok" : ""}"><i style="width:${o.unp || 0}%"></i></span>${fp(o.unp)}</td><td>${fp(o.chg)}</td><td>${o.ox == null ? "–" : dur(o.ox)}</td>
        <td><span class="rv-mini">${o.reasons.map((v, i) => v ? `<i style="flex:${v};background:${REASONS[i][2]}" title="${REASONS[i][1]}: ${v}"></i>` : "").join("")}</span><span class="rv-sub">${o.reasons.reduce((a, b) => a + b, 0) || ""}</span></td>
        <td class="${ok ? "rv-ok" : (o.unp || 0) >= 50 ? "rv-close" : "rv-bad"}">${ok ? "OK" : (o.unp || 0) >= 50 ? "Close" : "Needs work"}</td></tr>
        ${open ? `<tr class="rv-case-ex"><td colspan="${cols.length}">${o.list.length ? posts(o.list, { showCase: false }, 5) : `<p class="rv-sub">No sampled posts for this case in the range.</p>`}</td></tr>` : ""}`; }).join("")}</tbody></table>
      ${hidden ? `<p class="rv-sub">${hidden} case${hidden === 1 ? "" : "s"} with fewer than ${CS.min} posts hidden.</p>` : ""}`;
    host.querySelectorAll("[data-min]").forEach(x => x.onclick = () => { CS.min = +x.dataset.min; caseTable(); });
    host.querySelectorAll("tr[data-case]").forEach(tr => { const t = () => { const k = tr.dataset.case; CS.open.has(k) ? CS.open.delete(k) : CS.open.add(k); caseTable(); };
      tr.onclick = t; tr.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); t(); } }; });
    host.querySelectorAll(".rv-sort").forEach(x => x.onclick = () => { const k = x.dataset.k;
      CS = { ...CS, k, dir: CS.k === k ? -CS.dir : (k === "name" || k === "unp" ? 1 : -1) }; caseTable(); });
  }

  // Who's editing: every post per editor (desk timeline), and why their template edits happened (judged sample).
  function editorTable(b, judged, key) {
    const E = (R.editors || []).filter(r => r[0] >= b.from && r[0] <= b.to);
    if (!E.length) return "";
    const by = {};
    E.forEach(([, who, ed]) => { const o = by[who] || (by[who] = { who, posts: 0, edited: 0, r: [0, 0, 0, 0] }); o.posts++; if (ed) o.edited++; });
    judged.forEach(p => { if (p.ed && by[p.ed]) by[p.ed].r[REASONS.findIndex(x => x[0] === p.reason)]++; });
    (R.races || []).filter(x => x[0] >= b.from && x[0] <= b.to && by[x[1]]).forEach(([, who, d]) => (by[who].g || (by[who].g = [])).push(d));
    const med = xs => { const a = [...xs].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
    const gap = o => { if (!o.g || !o.g.length) return "–"; const m = -med(o.g), s = Math.round(Math.abs(m)), t = s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
      return `${m > 0 ? t + " behind" : m < 0 ? t + " ahead" : "even"} <span class="rv-sub">(${o.g.length})</span>`; };
    const rows = Object.values(by).filter(o => o.posts >= 3).sort((a, b) => b.posts - a.posts);
    return `<div class="rv-cases-h"><h4 class="rv-h4">Who's editing them</h4>${key}</div>
      <div class="sm-card hl-tbl rv-cases"><table>
        <thead><tr><th>Editor</th><th>Edited</th><th>Posts to X</th><th>Gap to UD (races)</th><th class="rv-l">Why edited (sample)</th></tr></thead>
        <tbody>${rows.map(o => `<tr><td>${h(o.who)}</td><td>${fp(pct(o.edited, o.posts))}</td><td>${o.posts}</td><td>${gap(o)}</td>
            <td class="rv-l"><span class="rv-mini wide">${o.r.map((v, i) => v ? `<i style="flex:${v};background:${REASONS[i][2]}" title="${REASONS[i][1]}: ${v}"></i>` : "").join("")}</span></td></tr>`).join("")}</tbody></table>
        <p class="rv-sub">Posts and Edited count every post the editor sent to X, any template or none. Gap to UD is the typical time behind Underdog on stories both posted within 30 minutes. The reasons come from the judged sample.</p></div>`;
  }

  // ------------------------------------------------------------ render
  // By day of week (Eastern days, every Monitor post): the last 4 full weeks vs the 4 before, whatever range is picked.
  function weekTable(last) {
    const W = R.wk || []; if (!W.length) return "";
    const to = last, from = addD(to, -27), pto = addD(from, -1), pfrom = addD(pto, -27);
    const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], dow = d => (new Date(d + "T12:00:00Z").getUTCDay() + 6) % 7;
    const agg = (f, t) => { const o = names.map(() => ({ n: 0, un: 0, sp: [] }));
      W.forEach(([d, ed, s]) => { if (d < f || d > t) return; const a = o[dow(d)]; a.n++; if (!ed) a.un++; if (s != null) a.sp.push(s); }); return o; };
    const cur = agg(from, to), prev = agg(pfrom, pto), all = cur.reduce((a, o) => ({ n: a.n + o.n, un: a.un + o.un }), { n: 0, un: 0 });
    const avg = pct(all.un, all.n), hasPrev = prev.some(o => o.n);
    return `<div class="rv-cases-h"><h4 class="rv-h4">By day of week</h4><span class="rv-sub">${day(from)}–${day(to)}, Eastern time, every Monitor post</span></div>
      <div class="sm-card hl-tbl rv-cases"><table>
        <thead><tr><th>Day</th><th>Posts</th><th>Sent unedited</th>${hasPrev ? `<th>4 weeks before</th>` : ""}<th>Source to X (median)</th></tr></thead>
        <tbody>${cur.map((o, i) => { const u = pct(o.un, o.n), pu = pct(prev[i].un, prev[i].n), low = o.n >= 10 && u != null && avg != null && u <= avg - 10;
          return `<tr><td>${names[i]}</td><td>${o.n}</td><td class="${low ? "rv-bad" : ""}">${fp(u)}</td>${hasPrev ? `<td>${fp(pu)}${prev[i].n ? ` <span class="rv-sub">(${prev[i].n})</span>` : ""}</td>` : ""}<td>${dur(median(o.sp))}</td></tr>`; }).join("")}</tbody></table>
        <p class="rv-sub">All posts, template or freeform, so the unedited share runs below the template-only number above. Days 10+ points under the ${fp(avg)} average are marked red.</p></div>`;
  }

  function render() {
    const host = $("rev"); if (!host || !R) return;
    const b = bounds(), n = span(b.from, b.to), pfrom = addD(b.from, -n), pto = addD(b.from, -1);
    const cur = sum(b.from, b.to), prev = sum(pfrom, pto), G = R.goals || {};
    const all = R.posts.filter(p => inRange(p, b.from, b.to));
    const ff = all.filter(p => p.t === "freeform"), tpl = all.filter(p => p.t !== "freeform");
    const edited = tpl.filter(p => p.x > 0), judged = edited.filter(p => p.reason);
    const prevJudged = R.posts.filter(p => inRange(p, pfrom, pto) && p.t !== "freeform" && p.x > 0 && p.reason);
    const cnt = (xs, k) => xs.filter(p => p.reason === k).length;
    const ungrouped = judged.filter(p => p.reason === "style" && !p.pat).length;
    const C = R.catalog || {};
    const items = buildItems(judged, ff);
    if (!WZ.open) WZ.items = items; else WZ.items = items.concat(WZ.items.filter(x => !items.some(y => y.id === x.id)));
    const decided = items.filter(it => decidedBy(it));

    const chips = [7, 14, 30].map(d => `<button type="button" data-d="${d}" class="${range.days === d ? "on" : ""}" aria-pressed="${range.days === d}">${d} days</button>`).join("")
      + `<button type="button" data-d="0" class="${!range.days ? "on" : ""}" aria-pressed="${!range.days}">Pick dates</button>`;
    const minDay = R.cases.length ? R.cases[0][0] : b.from;
    const caseRows = Object.values(cur.cases).map(o => ({ ...o, ed: o.scored - o.un, unp: pct(o.un, o.scored), chg: o.scored ? 100 * o.dist / o.scored : null,
      reasons: REASONS.map(([k]) => judged.filter(p => p.t === o.t && p.c === o.c && p.reason === k).length),
      list: tpl.filter(p => p.t === o.t && p.c === o.c).sort((a, b) => a.at < b.at ? 1 : -1),
      ox: median(tpl.filter(p => p.t === o.t && p.c === o.c && p.ox != null).map(p => p.ox)) }))
      .sort((a, b) => b.ed - a.ed || b.posts - a.posts);
    const reasonKey = `<div class="hl-key rv-key">${REASONS.map(([, t, c]) => `<span><i style="background:${c}"></i>${t}</span>`).join("")}</div>`;

    host.innerHTML = `
    <div class="rv-top">
      <div><h2 class="rv-title">Template review</h2>
        <p class="rv-lede">NFL, ${day(b.from)}–${day(b.to)} (${n} day${n === 1 ? "" : "s"}), compared with ${day(pfrom)}–${day(pto)}. Counts use every post; the post lists are News Admin's sample of up to 20 drafts a day.</p></div>
      <div class="rv-ctl">
        <div class="seg-chips" role="group" aria-label="Date range">${chips}</div>
        ${!range.days ? `<label class="rv-date">From <input type="date" id="rv-from" value="${b.from}" min="${minDay}" max="${b.last}"></label><label class="rv-date">To <input type="date" id="rv-to" value="${b.to}" min="${minDay}" max="${b.last}"></label>` : ""}
        <button type="button" class="rv-btn" id="rv-lock">Lock</button>
      </div>
    </div>

    <section class="rv-step" aria-labelledby="rv-s3">
      <h3 class="rv-h" id="rv-s3">Takeaways</h3>
      <ul class="sm-card rv-take">${takeaways(cur, prev, caseRows, judged, items).map(t => `<li>${t}</li>`).join("")}</ul>
    </section>
    ${stillFixing(items)}

    <section class="rv-step" aria-labelledby="rv-s1">
      <h3 class="rv-h" id="rv-s1">Step 1 · Did a template write it?</h3>
      <div>
        <div class="sm-card"><div class="lbl">Posts a template wrote</div>
          <div class="rv-big">${fp(cur.share)}<span class="rv-goal">goal ${G.template_share || 90}%</span></div>
          <div class="rv-d">${cur.tp} of ${cur.tp + cur.fp} posts · ${delta(cur.share, prev.share)}</div>
          <svg class="hl-chart" id="rv-c1" role="img" aria-label="Share of posts a template wrote, each day"></svg>
          <div class="hl-key"><span><i style="background:var(--green)"></i>7-day</span><span><i style="background:#3a4654;height:6px;width:6px;border-radius:50%"></i>Each day</span><span><i class="dash"></i>Goal</span></div></div>
      </div>
    </section>

    <section class="rv-step" aria-labelledby="rv-s2">
      <h3 class="rv-h" id="rv-s2">Step 2 · Did the template post go out unedited?</h3>
      <div class="rv-g2">
        <div class="sm-card"><div class="lbl">Template posts sent unedited</div>
          <div class="rv-big">${fp(cur.unedited)}<span class="rv-goal">goal ${G.template_unedited || 75}%</span></div>
          <div class="rv-d">${cur.tu} of ${cur.ts} · ${delta(cur.unedited, prev.unedited)}</div>
          <svg class="hl-chart" id="rv-c2" role="img" aria-label="Share of template posts sent unedited, each day"></svg>
          <div class="hl-key"><span><i style="background:var(--green)"></i>7-day</span><span><i style="background:#3a4654;height:6px;width:6px;border-radius:50%"></i>Each day</span><span><i class="dash"></i>Goal</span></div></div>
        ${(() => { const ox = (f, t) => (R.otx || []).filter(x => x[0] >= f && x[0] <= t), cE = ox(b.from, b.to), pE = ox(pfrom, pto);
          const m = (xs, e) => median(xs.filter(x => x[1] === e).map(x => x[2])), ce = m(cE, true), cu = m(cE, false), pe = m(pE, true);
          const d = ce == null || pe == null ? "" : Math.round(ce - pe) ? `<span class="rv-delta ${ce < pe ? "good" : "bad"}">${ce < pe ? "▼" : "▲"} ${dur(Math.abs(ce - pe))}</span> <span class="rv-delta">vs ${dur(pe)} the ${n} days before</span>` : `<span class="rv-delta">same as the ${n} days before</span>`;
          return `<div class="sm-card"><div class="lbl">Time editing: opened to on X, edited posts</div>
          <div class="rv-big">${dur(ce)}<span class="rv-goal">sent as is: ${dur(cu)}</span></div>
          <div class="rv-d">median of ${cE.filter(x => x[1]).length} edited posts · ${d || "no earlier data"}</div>
          <svg class="hl-chart" id="rv-c3" role="img" aria-label="Median time from opened to on X, edited and sent as is"></svg>
          <div class="hl-key"><span><i style="background:var(--red)"></i>Edited, 7-day</span><span><i style="background:var(--green)"></i>Sent as is, 7-day</span></div></div>`; })()}
      </div>
      <div class="rv-g1">
        <div class="sm-card"><div class="lbl">Why the ${cur.ts - cur.tu} edited template posts changed</div>
          <div class="rv-reasons">${REASONS.map(([k, t, c, s]) => { const v = cnt(judged, k), pv = prevJudged.length ? pct(cnt(prevJudged, k), prevJudged.length) : null;
            return `<div class="rv-reason"><div class="rv-reason-t"><i style="background:${c}"></i>${t}</div><div class="rv-reason-n">${fp(pct(v, judged.length))}</div>
              <div class="rv-sub">${v} post${v === 1 ? "" : "s"}${pv != null ? ` · was ${fp(pv)}` : ""}</div><div class="rv-sub">${s}</div><div class="rv-owner${k === "style" ? " hot" : ""}">${REASONS.find(x => x[0] === k)[4]}</div></div>`; }).join("")}</div>
          <div class="rv-bar" role="img" aria-label="Edited template posts by reason">${REASONS.map(([k, , c]) => cnt(judged, k) ? `<i style="flex:${cnt(judged, k)};background:${c}"></i>` : "").join("")}</div>
          <p class="rv-sub">${judged.length} of ${cur.ts - cur.tu} edited posts are in the sample and judged${edited.length > judged.length ? ` (${edited.length - judged.length} more judged tonight)` : ""}. "Was" is the ${n} days before.</p></div>
      </div>

      <div class="rv-cases-h"><h4 class="rv-h4">By template case</h4>${reasonKey}</div>
      <div class="sm-card hl-tbl rv-cases" id="rv-cases"></div>
      ${editorTable(b, judged, reasonKey)}
      ${weekTable(b.last)}
    </section>


    <section class="rv-step" aria-labelledby="rv-s4">
      <h3 class="rv-h" id="rv-s4">Decide</h3>
      <div id="rv-wz"></div>
      ${ungrouped ? `<p class="rv-sub">${ungrouped} style edit${ungrouped === 1 ? "" : "s"} aren't grouped yet and stay out of the review until tonight's run labels them.</p>` : ""}
      ${decided.length ? `<details class="rv-fold sm-card"><summary>${decided.length} already decided, ${decided.reduce((a, it) => a + it.n, 0)} edits or posts in this range</summary>
        <ul class="rv-decided">${decided.map(it => { const d = decidedBy(it);
          return `<li><div><b>${h(it.title)}</b> <span class="rv-count">${it.n} this range · ${h(SEC[it.kind])}</span>
            <div class="rv-sub">${d.by === "KOB" ? "KOB" : "You"}${d.when ? `, ${day(d.when)}` : ""}: ${h(d.text)}${d.note ? `. ${h(d.note)}` : ""}</div></div>
            <button type="button" class="rv-btn quiet" data-reopen="${h(it.id)}">Reopen</button></li>`; }).join("")}</ul></details>` : ""}
    </section>

    <p class="rv-foot">Template rules: catalog ${h(C.version || "–")}, prompt ${h(C.prompt_version || "–")}. Data built ${h((R.generated || "").slice(0, 16).replace("T", " "))} UTC.</p>
    <div class="rv-tray" id="rv-tray" role="region" aria-label="Decisions">
      <span class="rv-tray-n"></span>
      <button type="button" class="rv-file" id="rv-file"></button>
      <button type="button" class="rv-btn" id="rv-show">Show all</button>
      <button type="button" class="rv-btn primary" id="rv-copy">Copy today's for Jira</button>
      <pre id="rv-md" hidden></pre>
    </div>`;
    CASES = caseRows; CGOAL = G.template_unedited || 75; caseTable();

    // charts
    const cfrom = b.from < addD(b.to, -29) ? b.from : addD(b.to, -29), rows = daily(cfrom, b.to), t100 = [0, 25, 50, 75, 100], pf = v => v + "%", vf = v => `${Math.round(v)}%`;
    if (typeof hlChart === "function") {
      hlChart($("rv-c1"), { rows, lo: 0, hi: 100, ticks: t100, tf: pf, vf, goal: G.template_share || 90, dots: r => r[1],
        dotTip: r => r[6] ? `That day: ${vf(r[1])} (${r[5]} of ${r[6]} posts)` : "No posts", series: [{ get: r => r[3], color: "var(--green)", name: "7-day" }] });
      hlChart($("rv-c2"), { rows, lo: 0, hi: 100, ticks: t100, tf: pf, vf, goal: G.template_unedited || 75, dots: r => r[2],
        dotTip: r => r[8] ? `That day: ${vf(r[2])} (${r[7]} of ${r[8]})` : "No template posts", series: [{ get: r => r[4], color: "var(--green)", name: "7-day" }] });
    }
    if (typeof hlChart === "function" && $("rv-c3") && (R.otx || []).length) {
      const days = []; for (let d = cfrom; d <= b.to; d = addD(d, 1)) days.push(d);
      const roll = (d, e) => median((R.otx || []).filter(x => x[1] === e && x[0] > addD(d, -7) && x[0] <= d).map(x => x[2]));
      const orows = days.map(d => [d, roll(d, true), roll(d, false)]);
      const top = Math.max(60, ...orows.flatMap(r => [r[1], r[2]]).filter(v => v != null)), step = top <= 120 ? 30 : top <= 300 ? 60 : 120;
      const hi = Math.ceil(top / step) * step, tk = []; for (let v = 0; v <= hi; v += step) tk.push(v);
      hlChart($("rv-c3"), { rows: orows, lo: 0, hi, ticks: tk, tf: v => v % 60 ? `${v}s` : v ? `${v / 60}m` : "0", vf: v => dur(v),
        series: [{ get: r => r[1], color: "var(--red)", name: "Edited" }, { get: r => r[2], color: "var(--green)", name: "Sent as is" }] });
    }
    renderWizard();

    // controls
    host.querySelectorAll(".rv-ctl .seg-chips button").forEach(x => x.onclick = () => {
      const d = +x.dataset.d; range = d ? { days: d } : { days: 0, from: b.from, to: b.to };
      localStorage.setItem(RANGE_KEY, JSON.stringify(range)); WZ.open = false; render();
    });
    ["rv-from", "rv-to"].forEach(id => { const el = $(id); if (el) el.onchange = () => {
      let f = $("rv-from").value, t = $("rv-to").value; if (f > t) [f, t] = [t, f];
      range = { days: 0, from: f, to: t }; localStorage.setItem(RANGE_KEY, JSON.stringify(range)); WZ.open = false; render(); }; });
    $("rv-lock").onclick = () => { localStorage.removeItem(PW_KEY); R = null; pw = null; gate(); };
    host.querySelectorAll("[data-reopen]").forEach(btn => btn.onclick = () => {
      WZ.items = items; WZ.queue = [btn.dataset.reopen]; WZ.i = 0; WZ.open = true; renderWizard(); $("rv-wz").scrollIntoView({ block: "start" }); });
    $("rv-file").onclick = () => { const a = $("rv-file").dataset.act; if (a === "link") linkFile(); else if (a === "reconnect") reconnectFile(); };
    $("rv-show").onclick = () => { const pre = $("rv-md"); pre.hidden = !pre.hidden; $("rv-show").textContent = pre.hidden ? "Show all" : "Hide"; tray(); };
    $("rv-copy").onclick = async () => { const btn = $("rv-copy");
      try { await navigator.clipboard.writeText(markdown(false)); btn.textContent = "Copied"; } catch (e) { btn.textContent = "Copy failed: use Show all"; }
      setTimeout(() => { btn.textContent = "Copy today's for Jira"; }, 1800); };
    tray();
  }

  // ------------------------------------------------------------ entry points (index.html calls these)
  // ?review in the URL shows the tab (the page rewrites the #hash to the sport, so it can't carry it).
  window.reviewRequested = () => /(^|[?&])review\b/.test(location.search);
  window.reviewTabAllowed = () => { try { return !!localStorage.getItem(PW_KEY) || window.reviewRequested(); } catch (e) { return window.reviewRequested(); } };
  window.renderReview = async () => {
    const host = $("rev"); if (!host) return;
    if (R) { render(); return; }
    let saved = null; try { saved = localStorage.getItem(PW_KEY); } catch (e) { /* private window */ }
    if (!saved) { gate(); return; }
    host.innerHTML = `<p class="rv-sub" style="padding:24px 0">Opening the review…</p>`;
    try { R = await load(saved); pw = saved; render(); }
    catch (e) { localStorage.removeItem(PW_KEY); gate(e.message === "missing" ? "The review data isn't published yet." : "The saved password no longer works. Type the current one."); }
  };
})();
