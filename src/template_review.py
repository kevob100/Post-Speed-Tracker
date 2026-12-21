"""Data for the private Review tab (NFL): the weekly template review with KOB.

Two questions, each answered from News Admin's x_post_edits rows (every post) and its
draft-vs-posted examples (a sample, up to 20 a day):

  1. What share of posts did a template write, and of the posts it didn't, should one have?
     Each freeform example is judged once: `existing` (a catalog type already fits: the
     matching rules missed it), `new` (a repeatable pattern worth a new type) or `one_off`.
  2. Of template posts, what share went out unedited, and why were the rest edited? The
     reason comes from template_edits.py; this adds a short reusable `pattern` label (for
     style edits, the phrase swap, e.g. 'injury report' -> 'practice report') and the rule
     change that would have let the draft go out as is.

Judgments are cached by article id. The tab's data is written encrypted
(docs/data/nfl/review.enc.json, see review_crypto.py) because the site is public.
"""
from __future__ import annotations

import json
import re
from collections import Counter
from datetime import datetime, timedelta
from pathlib import Path

from . import catalog as catalog_mod
from . import review_crypto
from .config import env, load_config
from .store import load_jsonl, parse_dt, write_jsonl

DAYS = 90
FIT_CACHE = "freeform_fit.jsonl"
DETAIL_CACHE = "edit_details.jsonl"
OUT = "review.enc.json"

FIT_SYSTEM = (
    "You review NFL news posts for RotoWire. Each post went out freeform: no template wrote the draft. "
    "Templates are listed below as TYPE: wording. Decide whether a template should have written this post:\n\n"
    "existing: one of the listed types carries this news (unknown slots may be left out). The matching rules missed it. "
    "Give that type.\n"
    "new: no listed type carries it, but it is a repeatable kind of NFL news the desk posts every week, worth a new type. "
    "Give a short proposed type name in the same style (e.g. practice/walkthrough).\n"
    "one_off: unusual news that is fine as freeform (off-field incidents, contract disputes, long multi-fact stories).\n\n"
    "pattern: a short reusable label for the kind of news (3-6 words, lower case, e.g. 'coach quote on return timeline'). "
    "Reuse one of the existing labels when it fits.\n"
    "Never use double quotes inside text values; use single quotes. Respond with JSON ONLY: "
    '{"fit": "existing|new|one_off", "type": "<type or proposed name, empty for one_off>", '
    '"pattern": "<label>", "why": "<under 15 words>"}'
)

DETAIL_SYSTEM = (
    "You review NFL news posts for RotoWire. A template wrote a draft, an editor changed it before posting, and the "
    "change was already sorted into a reason (template wording, wrong template, style only, other). You get the "
    "template's rule, the draft, the posted text and the reason. Return:\n\n"
    "pattern: a short reusable label for the change, reused across posts so the same change groups together. For "
    "style edits write the phrase swap as 'from' -> 'to' using the shortest words that changed, e.g. "
    "'injury report' -> 'practice report', 'game against' -> 'matchup with', 'rest' -> 'remainder', "
    "'Sunday's game against the X' -> 'Week N'. For other reasons a 3-7 word label, e.g. 'missing quarter he left in', "
    "'outlook picked for an official ruling'. Reuse one of the existing labels when it fits.\n"
    "suggestion: one sentence under 25 words. For style: say what the template could standardize on, or 'Send as is' "
    "when the draft was already fine. Otherwise: the change to the template wording or the matching rule that would "
    "have produced the posted text.\n"
    "Never use double quotes inside text values; use single quotes. Respond with JSON ONLY: "
    '{"pattern": "<label>", "suggestion": "<sentence>"}'
)


def _client(client):
    if client is not None:
        return client
    from anthropic import Anthropic
    return Anthropic(api_key=env("ANTHROPIC_API_KEY"), max_retries=6)


def _json(raw: str) -> dict | None:
    text = (raw or "").strip().strip("`")
    try:
        return json.loads(text[text.index("{"): text.rindex("}") + 1])
    except Exception:
        out = {}
        for k in ("fit", "type", "pattern", "why", "suggestion"):
            m = re.search(rf'"{k}"\s*:\s*"(.*?)"\s*[,}}]', text, re.DOTALL)
            if m:
                out[k] = m.group(1)
        return out or None


def _labels(rows: list[dict], key: str = "pattern", n: int = 60) -> str:
    c = Counter(r.get(key) for r in rows if r.get(key))
    return "\n".join(f"- {k}" for k, _ in c.most_common(n)) or "(none yet)"


def _recent(rows: list[dict], now: datetime) -> list[dict]:
    start = now - timedelta(days=DAYS)
    return [r for r in rows if r.get("posted_at") and parse_dt(r["posted_at"]) >= start]


def _freeform(e: dict) -> bool:
    return e.get("template") in (None, "freeform") and bool(e.get("posted"))


def judge(data_dir: Path, now: datetime, client=None, limit: int = 200) -> str:
    """Judge new freeform examples (fit) and new edited template posts (pattern + suggestion)."""
    cat = catalog_mod.load(data_dir)
    if not cat:
        return "review: no template catalog (run python -m src.catalog, set REVIEW_PASSWORD)"
    model = load_config()["llm"]["model"]
    msgs = []

    fit_path = data_dir / FIT_CACHE
    fits = {r["article_id"]: r for r in load_jsonl(fit_path) if r.get("fit")}
    todo = [e for e in _recent(load_jsonl(data_dir / "x_post_examples.jsonl"), now)
            if _freeform(e) and e["article_id"] not in fits][:limit]
    if todo:
        client = _client(client)
        system = FIT_SYSTEM + "\n\nTemplates:\n" + catalog_mod.type_list(cat)
        for e in todo:
            prompt = (f"Existing labels:\n{_labels(list(fits.values()))}\n\n"
                      f"Posted:\n{e.get('posted')}\n\nAI draft (freeform):\n{e.get('draft') or '(none)'}")
            resp = client.messages.create(model=model, max_tokens=200, system=system,
                                          messages=[{"role": "user", "content": prompt}])
            v = _json(resp.content[0].text) or {}
            fit = v.get("fit") if v.get("fit") in ("existing", "new", "one_off") else None
            if not fit:
                continue
            fits[e["article_id"]] = {"article_id": e["article_id"], "posted_at": e["posted_at"], "fit": fit,
                                     "type": (v.get("type") or "").strip()[:60], "pattern": (v.get("pattern") or "").strip()[:80],
                                     "why": (v.get("why") or "").strip()[:160]}
        write_jsonl(fit_path, sorted(fits.values(), key=lambda r: r["posted_at"]))
    msgs.append(f"{len(todo)} freeform judged ({len(fits)} total)")

    det_path = data_dir / DETAIL_CACHE
    dets = {r["article_id"]: r for r in load_jsonl(det_path) if r.get("pattern")}
    reasons = _recent(load_jsonl(data_dir / "template_edit_reasons.jsonl"), now)
    # Re-detail when the reason was relabeled since (template_edits.PROMPT_V).
    todo = [r for r in reasons if not r.get("parse_error")
            and (r["article_id"] not in dets or dets[r["article_id"]].get("reason", r.get("reason")) != r.get("reason"))][:limit]
    if todo:
        client = _client(client)
        for r in todo:
            prompt = (f"Existing labels:\n{_labels(list(dets.values()))}\n\n"
                      f"Template: {r.get('template')} / case: {r.get('template_case')}\n"
                      f"Rule:\n{catalog_mod.rule_for(cat, r.get('template'), r.get('template_case')) or '(not on file)'}\n\n"
                      f"Reason: {r.get('reason')} ({r.get('why')})\n\nDraft:\n{r.get('draft')}\n\nPosted:\n{r.get('posted')}")
            resp = client.messages.create(model=model, max_tokens=200, system=DETAIL_SYSTEM,
                                          messages=[{"role": "user", "content": prompt}])
            v = _json(resp.content[0].text) or {}
            if not v.get("pattern"):
                continue
            dets[r["article_id"]] = {"article_id": r["article_id"], "posted_at": r["posted_at"], "reason": r.get("reason"),
                                     "pattern": v["pattern"].strip()[:90], "suggestion": (v.get("suggestion") or "").strip()[:220]}
        write_jsonl(det_path, sorted(dets.values(), key=lambda r: r["posted_at"]))
    msgs.append(f"{len(todo)} edits detailed ({len(dets)} total)")
    return "review: " + ", ".join(msgs)


def _strip_via(t: str | None) -> str:
    return re.sub(r"\s*\n\s*\nVia @\S+\s*$", "", (t or "").strip())


def build(data_dir: Path, docs_dir: Path, now: datetime, cfg: dict | None = None) -> str:
    pw = review_crypto.password()
    if not pw:
        return "review: skipped (no REVIEW_PASSWORD)"
    start = (now - timedelta(days=DAYS)).date().isoformat()
    rows = [r for r in load_jsonl(data_dir / "x_post_edits.jsonl") if r.get("template") and r["day"] >= start]

    # Every post, per day and per template case: [day, template, case, posts, scored, unchanged, distance sum].
    agg: dict[tuple, list] = {}
    for r in rows:
        k = (r["day"], r["template"], r.get("template_case") or "")
        a = agg.setdefault(k, [0, 0, 0, 0.0])
        a[0] += r.get("posts") or 0
        a[1] += r.get("scored") or 0
        a[2] += r.get("unchanged") or 0
        a[3] += (r.get("mean_distance") or 0) * (r.get("scored") or 0)
    cases = [[d, t, c, a[0], a[1], a[2], round(a[3], 3)] for (d, t, c), a in sorted(agg.items())]

    reasons = {r["article_id"]: r for r in load_jsonl(data_dir / "template_edit_reasons.jsonl")}
    dets = {r["article_id"]: r for r in load_jsonl(data_dir / DETAIL_CACHE)}
    fits = {r["article_id"]: r for r in load_jsonl(data_dir / FIT_CACHE)}
    posts = []
    for e in _recent(load_jsonl(data_dir / "x_post_examples.jsonl"), now):
        if not e.get("posted"):
            continue
        aid, rs, dt, ft = e["article_id"], reasons.get(e["article_id"]), dets.get(e["article_id"]), fits.get(e["article_id"])
        p = {"id": aid, "at": e["posted_at"], "t": e.get("template") or "freeform", "c": e.get("template_case") or "",
             "m": bool(e.get("manual")), "d": _strip_via(e.get("draft")), "p": _strip_via(e.get("posted")),
             "x": round(e.get("distance") or 0, 3), "chk": e.get("template_check"),
             "via": (re.findall(r"Via (@\S+)\s*$", (e.get("posted") or "").strip()) or [None])[0],
             "dvia": (re.findall(r"Via (@\S+)\s*$", (e.get("draft") or "").strip()) or [None])[0]}
        if rs:
            p.update(reason=rs.get("reason"), why=rs.get("why"))
        if dt:
            p.update(pat=dt.get("pattern"), sug=dt.get("suggestion"))
        if ft:
            p.update(fit=ft.get("fit"), ftype=ft.get("type"), fpat=ft.get("pattern"), fwhy=ft.get("why"))
        posts.append(p)
    posts.sort(key=lambda p: p["at"], reverse=True)

    # Who posted it: the desk timeline's X post time matched to the example's post time (within 2s, one match only).
    eds, races = [], []
    ep = data_dir / "desk_editors.enc.json"
    if ep.exists():
        rows_e = sorted(({**v, "src": re.sub(r"^split_(\d+)_.*$", r"\1", k)} for k, v in
                         review_crypto.decrypt(json.loads(ep.read_text()), pw).items()), key=lambda r: r["at"])
        times = [parse_dt(r["at"]) for r in rows_e]
        import bisect
        for p in posts:
            t = parse_dt(p["at"])
            i = bisect.bisect_left(times, t - timedelta(seconds=2))
            hits = [rows_e[j] for j in range(i, len(times)) if times[j] <= t + timedelta(seconds=2)]
            if len({x["by"] for x in hits}) == 1:
                p["ed"] = hits[0]["by"]
                if len(hits) == 1 and hits[0]["src"].isdigit():
                    p["src"] = hits[0]["src"]  # the source tweet the desk posted from
        # Every post (not just the sample): [UTC day, editor, edited yes/no, Add Line].
        eds = [[r["at"][:10], r["by"], r.get("edited") == "yes", r.get("manual")] for r in rows_e if r["at"][:10] >= start]
        # Races with Underdog (both posted, within the score window): [UTC day, editor, seconds RW ahead (+) or behind (-)].
        for st in load_jsonl(data_dir / "stories.jsonl"):
            rw, ud, dlt = st.get("rotowire"), st.get("underdog"), st.get("time_delta_seconds")
            if not (rw and ud) or dlt is None or st.get("other_side_later") or rw["created_at"][:10] < start:
                continue
            t = parse_dt(rw["created_at"])
            i = bisect.bisect_left(times, t - timedelta(seconds=5))
            hits = {rows_e[j]["by"] for j in range(i, len(times)) if times[j] <= t + timedelta(seconds=5)}
            if len(hits) == 1:
                races.append([rw["created_at"][:10], hits.pop(), dlt])

    # Time editing: opened -> on X from the desk timeline. Every Monitor post (not Add Line) as
    # [UTC day, edited yes/no, seconds], and per sampled post ("ox") matched on the X post time (within 2s, one match).
    otx, tl = [], [r for r in load_jsonl(data_dir / "desk_timeline.jsonl")
                   if r.get("posted_to_x_at") and r.get("open_to_x_seconds") is not None and not r.get("manual")]
    for r in tl:
        if r["posted_to_x_at"][:10] >= start and r.get("tweet_edited") in ("yes", "no"):
            otx.append([r["posted_to_x_at"][:10], r["tweet_edited"] == "yes", r["open_to_x_seconds"]])
    # By day of week: every Monitor post as [Eastern day, edited yes/no, source tweet -> on X seconds].
    from zoneinfo import ZoneInfo
    et = ZoneInfo("America/New_York")
    wk = [[parse_dt(r["posted_to_x_at"]).astimezone(et).date().isoformat(), r["tweet_edited"] == "yes", r.get("tweet_to_x_seconds")]
          for r in tl if r["posted_to_x_at"][:10] >= start and r.get("tweet_edited") in ("yes", "no")]
    if tl:
        import bisect
        tl.sort(key=lambda r: r["posted_to_x_at"])
        tts = [parse_dt(r["posted_to_x_at"]) for r in tl]
        for p in posts:
            t = parse_dt(p["at"])
            i = bisect.bisect_left(tts, t - timedelta(seconds=2))
            hits = [tl[j] for j in range(i, len(tts)) if tts[j] <= t + timedelta(seconds=2)]
            if len(hits) == 1:
                p["ox"] = hits[0]["open_to_x_seconds"]

    payload = {"generated": now.isoformat(), "otx": otx, "wk": wk, "days": DAYS, "cases": cases, "posts": posts, "editors": eds, "races": races,
               "catalog": catalog_mod.load(data_dir),
               "standing": (cfg or {}).get("review_standing_calls") or [],
               "goals": (cfg or {}).get("goals") or {}}
    (docs_dir / OUT).write_text(json.dumps(review_crypto.encrypt(payload, pw)) + "\n")
    return f"review: {len(cases)} case-days, {len(posts)} sampled posts written (encrypted)"
