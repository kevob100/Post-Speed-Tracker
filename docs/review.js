// Review tab (NFL, private): the weekly template review with KOB.
// Data: ./data/nfl/review.enc.json, AES-GCM encrypted by src/template_review.py; decrypted here with
// the password (PBKDF2-SHA256). The tab only shows on this device once unlocked, or with ?review in the URL.
// Decisions and notes stay in this browser (localStorage) and are copied out as one list for Jira.
(function () {
  const PW_KEY = "pst-rev-pw", DEC_KEY = "pst-rev-decisions", RANGE_KEY = "pst-rev-range";
  const REASONS = [
    ["style", "Style only", "#d29922", "Same facts, reworded to taste"],
    ["template", "Template wording", "#4493f8", "Right template, wording off or a detail missing"],
    ["wrong_match", "Wrong template", "var(--red)", "The news called for another template or case"],
    ["other", "Other", "#6b7888", "Typos, facts the template couldn't know"],
  ];
  const RC = Object.fromEntries(REASONS.map(r => [r[0], r]));
  const CHOICES = {
    style: [["either", "Either is fine: send as is"], ["template", "Template switches to the edited wording"], ["vary", "Template varies between both"]],
    fix: [["change", "Change the rule"], ["desk", "Draft was fine: send as is"], ["skip", "No change"]],
    existing: [["match", "Fix the matching rule"], ["leave", "Fine as freeform"]],
    new: [["new", "Add a template"], ["leave", "Fine as freeform"]],
  };
  let R = null, pw = null, range = { days: 7, from: null, to: null }, dec = {};
  const $ = s => document.getElementById(s);
  const h = v => v == null ? "" : String(v).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const pct = (a, b) => b ? 100 * a / b : null;
  const fp = v => v == null ? "–" : `${Math.round(v)}%`;
  const day = s => { const [y, m, d] = s.slice(0, 10).split("-"); return `${+m}/${+d}`; };
  const addD = (s, n) => { const x = new Date(s + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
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
    return decrypt(blob, pass);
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
  function save() { try { localStorage.setItem(DEC_KEY, JSON.stringify(dec)); } catch (e) { /* private window */ } tray(); }
  function decide(id, kind, title, n, ex) {
    const d = dec[id] || {}, opts = CHOICES[kind];
    return `<div class="rv-dec" data-id="${h(id)}" data-kind="${kind}" data-title="${h(title)}" data-n="${n}" data-ex="${h(JSON.stringify(ex || null))}">
      <div class="rv-chips" role="group" aria-label="Decision for ${h(title)}">${opts.map(([v, t]) => `<button type="button" data-v="${v}" class="${d.choice === v ? "on" : ""}" aria-pressed="${d.choice === v}">${h(t)}</button>`).join("")}</div>
      <textarea rows="1" placeholder="Note for the ticket (what to change, exact wording)" aria-label="Note for ${h(title)}">${h(d.note || "")}</textarea></div>`;
  }
  function wireDecisions(host) {
    host.querySelectorAll(".rv-dec").forEach(el => {
      const id = el.dataset.id, base = () => ({ kind: el.dataset.kind, title: el.dataset.title, n: +el.dataset.n, ex: JSON.parse(el.dataset.ex || "null"), range: bounds() });
      el.querySelectorAll(".rv-chips button").forEach(b => b.onclick = () => {
        const cur = dec[id] || {}, choice = cur.choice === b.dataset.v ? null : b.dataset.v;
        if (!choice && !cur.note) delete dec[id]; else dec[id] = { ...cur, ...base(), choice };
        el.querySelectorAll(".rv-chips button").forEach(x => { const on = x.dataset.v === choice; x.classList.toggle("on", on); x.setAttribute("aria-pressed", on); });
        save();
      });
      const ta = el.querySelector("textarea");
      const grow = () => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; };
      ta.oninput = () => { grow(); const cur = dec[id] || {}; const note = ta.value.trim();
        if (!note && !cur.choice) delete dec[id]; else dec[id] = { ...cur, ...base(), note }; save(); };
      grow();
    });
  }
  function label(kind, v) { const o = (CHOICES[kind] || []).find(x => x[0] === v); return o ? o[1] : ""; }
  function markdown() {
    const b = bounds(), items = Object.values(dec);
    const sec = { style: "Style edits", fix: "Template wording and matching", existing: "Posts a template should have written", new: "New templates" };
    let md = `Template review, NFL, ${day(b.from)}–${day(b.to)}\n`;
    for (const k of Object.keys(sec)) {
      const xs = items.filter(x => x.kind === k);
      if (!xs.length) continue;
      md += `\n${sec[k]}\n`;
      xs.forEach(x => {
        md += `- ${x.title} (${x.n} post${x.n === 1 ? "" : "s"})${x.choice ? `: ${label(k, x.choice)}` : ""}${x.note ? `. ${x.note}` : ""}\n`;
        if (x.ex && x.ex.p) md += `  e.g. ${x.ex.d ? `Draft: ${x.ex.d.replace(/\n+/g, " ")} | ` : ""}Posted: ${x.ex.p.replace(/\n+/g, " ")}\n`;
      });
    }
    return md;
  }
  function tray() {
    const el = $("rv-tray"); if (!el) return;
    const n = Object.values(dec).filter(x => x.choice || x.note).length;
    el.querySelector(".rv-tray-n").textContent = n ? `${n} decision${n === 1 ? "" : "s"} noted` : "No decisions yet";
    el.querySelectorAll("button").forEach(b => b.disabled = !n);
    const pre = $("rv-md"); if (pre && !pre.hidden) pre.textContent = markdown();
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
    const meta = [day(p.at), opts.showCase !== false && p.t !== "freeform" ? caseName(p.t, p.c) : "", p.m ? "Add Line" : "", edited ? `${Math.round(p.x * 100)}% changed` : "sent as is"].filter(Boolean).join(" · ");
    const body = opts.freeform ? `<div class="rv-txt">${h(p.p)}</div>${p.d && p.d !== p.p ? `<div class="rv-sub">AI draft: ${h(p.d)}</div>` : ""}`
      : `<div class="rv-txt rv-diff">${edited ? diff(p.d, p.p) : h(p.p)}</div>`;
    const why = opts.why ? `<div class="rv-sub">${h(opts.why)}</div>` : "";
    return `<li class="rv-post"><div class="rv-meta">${h(meta)}</div>${body}${why}</li>`;
  }
  function posts(list, opts, show = 3) {
    if (!list.length) return "";
    const head = list.slice(0, show).map(p => post(p, opts)).join(""), rest = list.slice(show);
    return `<ul class="rv-posts">${head}</ul>${rest.length ? `<details class="rv-more"><summary>${rest.length} more</summary><ul class="rv-posts">${rest.map(p => post(p, opts)).join("")}</ul></details>` : ""}`;
  }
  function ruleBox(t, c) {
    const r = rule(t, c);
    if (!r) return `<p class="rv-sub">No rule on file for ${h(caseName(t, c))}.</p>`;
    return `<details class="rv-rule"><summary>Template rule: ${h(r.title)}${r.section ? ` <span>${h(r.section)}</span>` : ""}</summary>
      <div class="rv-rule-body">${r.lines.map(l => `<p>${h(l)}</p>`).join("")}</div></details>`;
  }
  function standing(pattern) {
    const p = (pattern || "").toLowerCase();
    const s = (R.standing || []).find(x => (x.match || []).some(m => p.includes(String(m).toLowerCase())));
    return s ? `<p class="rv-standing">Already decided ${s.when ? day(s.when) : ""}: ${h(s.call)}</p>` : "";
  }
  const group = (xs, key) => { const m = new Map(); xs.forEach(x => { const k = key(x) || "Not grouped yet (labels come with the nightly run)"; (m.get(k) || m.set(k, []).get(k)).push(x); }); return [...m.entries()].sort((a, b) => b[1].length - a[1].length); };

  // ------------------------------------------------------------ render
  function render() {
    const host = $("rev"); if (!host || !R) return;
    const b = bounds(), n = span(b.from, b.to), pfrom = addD(b.from, -n), pto = addD(b.from, -1);
    const cur = sum(b.from, b.to), prev = sum(pfrom, pto), G = R.goals || {};
    const all = R.posts.filter(p => inRange(p, b.from, b.to));
    const ff = all.filter(p => p.t === "freeform"), tpl = all.filter(p => p.t !== "freeform");
    const edited = tpl.filter(p => p.x > 0), judged = edited.filter(p => p.reason);
    const prevJudged = R.posts.filter(p => inRange(p, pfrom, pto) && p.t !== "freeform" && p.x > 0 && p.reason);
    const cnt = (xs, k) => xs.filter(p => p.reason === k).length;
    const fits = { existing: ff.filter(p => p.fit === "existing"), new: ff.filter(p => p.fit === "new"), one_off: ff.filter(p => p.fit === "one_off") };
    const unjudgedFF = ff.filter(p => !p.fit).length;
    const C = R.catalog || {};

    const chips = [7, 14, 30].map(d => `<button type="button" data-d="${d}" class="${range.days === d ? "on" : ""}" aria-pressed="${range.days === d}">${d} days</button>`).join("")
      + `<button type="button" data-d="0" class="${!range.days ? "on" : ""}" aria-pressed="${!range.days}">Pick dates</button>`;
    const minDay = R.cases.length ? R.cases[0][0] : b.from;

    // Step 1 groups
    const exGroups = group(fits.existing, p => p.ftype);
    const newGroups = group(fits.new, p => p.fpat || p.ftype);
    // Step 2: per case table (every post), with the sample's reasons
    const caseRows = Object.values(cur.cases).map(o => ({ ...o, ed: o.scored - o.un, unp: pct(o.un, o.scored), chg: o.scored ? 100 * o.dist / o.scored : null,
      reasons: REASONS.map(([k]) => judged.filter(p => p.t === o.t && p.c === o.c && p.reason === k).length) }))
      .sort((a, b) => b.ed - a.ed || b.posts - a.posts);
    const styleGroups = group(judged.filter(p => p.reason === "style"), p => p.pat);
    const fixGroups = group(judged.filter(p => p.reason === "template" || p.reason === "wrong_match"), p => p.t + "|" + p.c);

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

    <section class="rv-step" aria-labelledby="rv-s1">
      <h3 class="rv-h" id="rv-s1">Step 1 · Did a template write it?</h3>
      <div class="rv-g2">
        <div class="sm-card"><div class="lbl">Posts a template wrote</div>
          <div class="rv-big">${fp(cur.share)}<span class="rv-goal">goal ${G.template_share || 90}%</span></div>
          <div class="rv-d">${cur.tp} of ${cur.tp + cur.fp} posts · ${delta(cur.share, prev.share)}</div>
          <svg class="hl-chart" id="rv-c1" role="img" aria-label="Share of posts a template wrote, each day"></svg>
          <div class="hl-key"><span><i style="background:var(--green)"></i>7-day</span><span><i style="background:#3a4654;height:6px;width:6px;border-radius:50%"></i>Each day</span><span><i class="dash"></i>Goal</span></div></div>
        <div class="sm-card"><div class="lbl">The ${cur.fp} posts a template didn't write</div>
          <div class="rv-split">
            ${[["existing", "A template fits", "the matching rules missed it", "var(--red)"], ["new", "Worth a new template", "repeatable news with no template", "#4493f8"], ["one_off", "One-offs", "fine as freeform", "#6b7888"]].map(([k, t, s, c]) =>
              `<div><div class="rv-split-n"><i style="background:${c}"></i>${fits[k].length}</div><div class="rv-split-t">${t}</div><div class="rv-sub">${s}</div></div>`).join("")}
          </div>
          <div class="rv-bar" role="img" aria-label="Freeform posts by verdict">${[["existing", "var(--red)"], ["new", "#4493f8"], ["one_off", "#6b7888"]].map(([k, c]) => fits[k].length ? `<i style="flex:${fits[k].length};background:${c}"></i>` : "").join("")}</div>
          <p class="rv-sub">${ff.length} of ${cur.fp} freeform posts are in the sample${unjudgedFF ? `; ${unjudgedFF} not judged yet (judged nightly)` : ""}.</p></div>
      </div>

      ${exGroups.length ? `<h4 class="rv-h4">A template should have written these</h4>
      <p class="rv-hint">Each group is a template that fits the news. Decide whether its matching rule should catch posts like these.</p>
      ${exGroups.map(([type, xs]) => `<article class="rv-item sm-card">
        <header><h5>${h(type)}</h5><span class="rv-count">${xs.length} post${xs.length === 1 ? "" : "s"}</span></header>
        ${ruleBox("catalog", type)}
        ${posts(xs, { freeform: true, showCase: false })}
        ${xs[0].fwhy ? `<p class="rv-sub">Why it fits: ${h(xs[0].fwhy)}</p>` : ""}
        ${decide("ff-existing:" + type, "existing", type, xs.length, xs[0])}</article>`).join("")}` : ""}

      ${newGroups.length ? `<h4 class="rv-h4">No template yet, but it keeps coming up</h4>
      <p class="rv-hint">Repeatable news with no template. Decide whether it earns one.</p>
      ${newGroups.map(([pat, xs]) => `<article class="rv-item sm-card">
        <header><h5>${h(pat)}</h5><span class="rv-count">${xs.length} post${xs.length === 1 ? "" : "s"}</span>${xs[0].ftype ? `<span class="rv-tag">proposed: ${h(xs[0].ftype)}</span>` : ""}</header>
        ${posts(xs, { freeform: true, showCase: false })}
        ${decide("ff-new:" + pat, "new", pat, xs.length, xs[0])}</article>`).join("")}` : ""}

      ${unjudgedFF ? `<details class="rv-fold sm-card"><summary>${unjudgedFF} freeform post${unjudgedFF === 1 ? "" : "s"} not judged yet</summary>${posts(ff.filter(p => !p.fit), { freeform: true }, 99)}</details>` : ""}
      ${fits.one_off.length ? `<details class="rv-fold sm-card"><summary>${fits.one_off.length} one-off${fits.one_off.length === 1 ? "" : "s"}, fine as freeform</summary>${posts(fits.one_off, { freeform: true }, 99)}</details>` : ""}
    </section>

    <section class="rv-step" aria-labelledby="rv-s2">
      <h3 class="rv-h" id="rv-s2">Step 2 · Did the template post go out unedited?</h3>
      <div class="rv-g2">
        <div class="sm-card"><div class="lbl">Template posts sent unedited</div>
          <div class="rv-big">${fp(cur.unedited)}<span class="rv-goal">goal ${G.template_unedited || 75}%</span></div>
          <div class="rv-d">${cur.tu} of ${cur.ts} · ${delta(cur.unedited, prev.unedited)}</div>
          <svg class="hl-chart" id="rv-c2" role="img" aria-label="Share of template posts sent unedited, each day"></svg>
          <div class="hl-key"><span><i style="background:var(--green)"></i>7-day</span><span><i style="background:#3a4654;height:6px;width:6px;border-radius:50%"></i>Each day</span><span><i class="dash"></i>Goal</span></div></div>
        <div class="sm-card"><div class="lbl">Why the ${cur.ts - cur.tu} edited template posts changed</div>
          <div class="rv-reasons">${REASONS.map(([k, t, c, s]) => { const v = cnt(judged, k), pv = prevJudged.length ? pct(cnt(prevJudged, k), prevJudged.length) : null;
            return `<div class="rv-reason"><div class="rv-reason-t"><i style="background:${c}"></i>${t}</div><div class="rv-reason-n">${fp(pct(v, judged.length))}</div>
              <div class="rv-sub">${v} post${v === 1 ? "" : "s"}${pv != null ? ` · was ${fp(pv)}` : ""}</div><div class="rv-sub">${s}</div></div>`; }).join("")}</div>
          <div class="rv-bar" role="img" aria-label="Edited template posts by reason">${REASONS.map(([k, , c]) => cnt(judged, k) ? `<i style="flex:${cnt(judged, k)};background:${c}"></i>` : "").join("")}</div>
          <p class="rv-sub">${judged.length} of ${cur.ts - cur.tu} edited posts are in the sample and judged${edited.length > judged.length ? ` (${edited.length - judged.length} more judged tonight)` : ""}. "Was" is the ${n} days before.</p></div>
      </div>

      <h4 class="rv-h4">By template case</h4>
      <div class="sm-card hl-tbl rv-cases"><table>
        <thead><tr><th>Template case</th><th>Posts</th><th>Sent unedited</th><th>Share of draft changed</th><th>Why edited (sample)</th></tr></thead>
        <tbody>${caseRows.slice(0, 40).map(o => `<tr><td>${h(caseName(o.t, o.c))}</td><td>${o.posts}</td>
          <td><span class="rv-meter"><i style="width:${o.unp || 0}%"></i></span>${fp(o.unp)}</td><td>${fp(o.chg)}</td>
          <td><span class="rv-mini">${o.reasons.map((v, i) => v ? `<i style="flex:${v};background:${REASONS[i][2]}" title="${REASONS[i][1]}: ${v}"></i>` : "").join("")}</span><span class="rv-sub">${o.reasons.reduce((a, b) => a + b, 0) || ""}</span></td></tr>`).join("")}</tbody></table>
        ${caseRows.length > 40 ? `<p class="rv-sub">${caseRows.length - 40} smaller cases not shown.</p>` : ""}</div>

      ${styleGroups.length ? `<h4 class="rv-h4">Style edits: decide once</h4>
      <p class="rv-hint">Same facts, different words. Pick one: the template switches to the wording the desk keeps typing, or either is fine and the desk sends the draft.</p>
      ${styleGroups.map(([pat, xs]) => `<article class="rv-item sm-card">
        <header><h5>${h(pat)}</h5><span class="rv-count">${xs.length} edit${xs.length === 1 ? "" : "s"}</span><span class="rv-tag">${h([...new Set(xs.map(p => caseName(p.t, p.c)))].slice(0, 3).join(", "))}</span></header>
        ${standing(pat)}
        ${posts(xs, { showCase: false })}
        ${xs[0].sug ? `<p class="rv-sug">${h(xs[0].sug)}</p>` : ""}
        ${decide("style:" + pat, "style", pat, xs.length, xs[0])}</article>`).join("")}` : ""}

      ${fixGroups.length ? `<h4 class="rv-h4">Wording and matching fixes</h4>
      <p class="rv-hint">The edit changed what the post says. Open the template rule, then note what has to change so the draft goes out as is.</p>
      ${fixGroups.map(([k, xs]) => { const [t, c] = k.split("|"), pats = group(xs, p => p.pat);
        return `<article class="rv-item sm-card">
        <header><h5>${h(caseName(t, c))}</h5><span class="rv-count">${xs.length} edit${xs.length === 1 ? "" : "s"}</span>
          ${["template", "wrong_match"].map(r => { const v = xs.filter(p => p.reason === r).length; return v ? `<span class="rv-tag" style="border-color:${RC[r][2]};color:${RC[r][2]}">${RC[r][1]} ${v}</span>` : ""; }).join("")}</header>
        ${ruleBox(t, c)}
        ${pats.map(([pat, ys]) => `<div class="rv-pat"><div class="rv-pat-h">${h(pat)} <span class="rv-count">${ys.length}</span></div>
          ${posts(ys, { showCase: false }, 2)}${ys[0].sug ? `<p class="rv-sug">${h(ys[0].sug)}</p>` : ""}</div>`).join("")}
        ${decide("fix:" + k, "fix", caseName(t, c), xs.length, xs[0])}</article>`; }).join("")}` : ""}

      ${cnt(judged, "other") ? `<details class="rv-fold sm-card"><summary>${cnt(judged, "other")} other edit${cnt(judged, "other") === 1 ? "" : "s"} (typos, facts the template couldn't know)</summary>${posts(judged.filter(p => p.reason === "other"), {}, 99)}</details>` : ""}
    </section>

    <p class="rv-foot">Template rules: catalog ${h(C.version || "–")}, prompt ${h(C.prompt_version || "–")}. Data built ${h((R.generated || "").slice(0, 16).replace("T", " "))} UTC.</p>
    <div class="rv-tray" id="rv-tray" role="region" aria-label="Decisions">
      <span class="rv-tray-n"></span>
      <button type="button" class="rv-btn" id="rv-show">Show list</button>
      <button type="button" class="rv-btn primary" id="rv-copy">Copy for Jira</button>
      <button type="button" class="rv-btn quiet" id="rv-clear">Clear</button>
      <pre id="rv-md" hidden></pre>
    </div>`;

    // charts
    const rows = daily(b.from, b.to), t100 = [0, 25, 50, 75, 100], pf = v => v + "%", vf = v => `${Math.round(v)}%`;
    if (typeof hlChart === "function") {
      hlChart($("rv-c1"), { rows, lo: 0, hi: 100, ticks: t100, tf: pf, vf, goal: G.template_share || 90, dots: r => r[1],
        dotTip: r => r[6] ? `That day: ${vf(r[1])} (${r[5]} of ${r[6]} posts)` : "No posts", series: [{ get: r => r[3], color: "var(--green)", name: "7-day" }] });
      hlChart($("rv-c2"), { rows, lo: 0, hi: 100, ticks: t100, tf: pf, vf, goal: G.template_unedited || 75, dots: r => r[2],
        dotTip: r => r[8] ? `That day: ${vf(r[2])} (${r[7]} of ${r[8]})` : "No template posts", series: [{ get: r => r[4], color: "var(--green)", name: "7-day" }] });
    }

    // controls
    host.querySelectorAll(".rv-ctl .seg-chips button").forEach(x => x.onclick = () => {
      const d = +x.dataset.d; range = d ? { days: d } : { days: 0, from: b.from, to: b.to };
      localStorage.setItem(RANGE_KEY, JSON.stringify(range)); render();
    });
    ["rv-from", "rv-to"].forEach(id => { const el = $(id); if (el) el.onchange = () => {
      let f = $("rv-from").value, t = $("rv-to").value; if (f > t) [f, t] = [t, f];
      range = { days: 0, from: f, to: t }; localStorage.setItem(RANGE_KEY, JSON.stringify(range)); render(); }; });
    $("rv-lock").onclick = () => { localStorage.removeItem(PW_KEY); R = null; pw = null; gate(); };
    wireDecisions(host);
    $("rv-show").onclick = () => { const pre = $("rv-md"); pre.hidden = !pre.hidden; $("rv-show").textContent = pre.hidden ? "Show list" : "Hide list"; tray(); };
    $("rv-copy").onclick = async () => { const btn = $("rv-copy");
      try { await navigator.clipboard.writeText(markdown()); btn.textContent = "Copied"; } catch (e) { btn.textContent = "Copy failed: use Show list"; }
      setTimeout(() => { btn.textContent = "Copy for Jira"; }, 1800); };
    $("rv-clear").onclick = () => { if (!confirm("Clear every decision and note? Copy them first if you need them.")) return; dec = {}; save(); render(); };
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
