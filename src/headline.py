"""The Summary tab's numbers: the race with Underdog, and the chain that moves it.

The backbone (Nick, 2026-11-13): the headline is two numbers, the median gap behind
Underdog and the share of stories we post first. Below them, the chain that closes the
gap: templates write more posts -> template posts go out unedited -> step 3 (opened to
posted) gets faster -> we post sooner -> the gap shrinks. Then the three steps, so step 1
(arrival, mostly fixed by turbo) and step 2 (in Monitor to opened, the next operational
target) stay in view, plus the share added by hand (goal: none).

Every number is built for the last 7 and the last 30 days, each against the window of
the same length before it, so the page can switch between the two.

Template data comes from News Admin's x_post_edits rows (template field since RD-8168,
10/28). Step 3 and the gap by template are a sample: only the draft-vs-posted examples
(up to 20 a day) carry both a template and a post time to join on, until the desk
timeline rows carry the template themselves.
"""
from __future__ import annotations

import statistics
from datetime import datetime, timedelta
from pathlib import Path

from . import desk_summary as ds
from .store import load_jsonl, parse_dt

WINDOWS = (7, 30)
ROLL_DAYS = 90         # how far back the race trend goes
MIN_ROLL_N = 20        # stories needed before a rolling race point is drawn
JOIN_S = 2
DEFAULT_GOALS = {"template_share": 90, "template_unedited": 75, "automated": 67}


def _med(xs):
    xs = [x for x in xs if x is not None]
    return round(statistics.median(xs)) if xs else None


def _pct(a, b):
    return round(100 * a / b, 1) if b else None


def _race_points(stories: list[dict]) -> list[tuple[datetime, float]]:
    m = [s for s in stories if s.get("status") == "matched" and s.get("rotowire") and s.get("underdog")
         and s.get("review_status") not in ("rejected", "merged")]
    return sorted((ds._at(s), ds._gap(s)) for s in m)


def _race(g: list[float]) -> dict:
    n, T = len(g), ds.TIE_SECONDS
    return {"n": n, "median": _med(g),
            "rw_first_pct": _pct(sum(x < -T for x in g), n),
            "tie_pct": _pct(sum(abs(x) <= T for x in g), n),
            "ud_first_pct": _pct(sum(x > T for x in g), n)}


def race(stories: list[dict], now: datetime) -> dict:
    pts = _race_points(stories)
    win = lambda a, b: [x for t, x in pts if a <= t < b]  # noqa: E731
    out = {f"d{d}": {"cur": _race(win(now - timedelta(days=d), now)),
                     "prior": _race(win(now - timedelta(days=2 * d), now - timedelta(days=d)))}
           for d in WINDOWS}
    # Daily rolling points, days midnight to midnight Central like the rest of the page:
    # [day, gap 7d, gap 30d, first% 7d, first% 30d, gap that day, first% that day, stories that day].
    rows, last = [], (now - timedelta(seconds=1)).astimezone(ds.TZ).date()  # now is midnight: the last full day
    d = last - timedelta(days=ROLL_DAYS)
    while d <= last:
        end = datetime(d.year, d.month, d.day, tzinfo=ds.TZ) + timedelta(days=1)
        pt = []
        for w in WINDOWS:
            r = _race(win(end - timedelta(days=w), end))
            pt.append(r if r["n"] >= MIN_ROLL_N else None)
        one = _race(win(end - timedelta(days=1), end))
        rows.append([d.isoformat(), *[r and r["median"] for r in pt], *[r and r["rw_first_pct"] for r in pt],
                     one["median"], one["rw_first_pct"], one["n"]])
        d += timedelta(days=1)
    out["rolling"] = rows
    return out


def _tpl_sum(rows: list[dict]) -> dict:
    t = [r for r in rows if r["template"] != "freeform"]
    f = [r for r in rows if r["template"] == "freeform"]
    S = lambda rs, k: sum(r.get(k) or 0 for r in rs)  # noqa: E731
    tp, fp = S(t, "posts"), S(f, "posts")
    tu, fu = _pct(S(t, "unchanged"), S(t, "scored")), _pct(S(f, "unchanged"), S(f, "scored"))
    share = _pct(tp, tp + fp)
    return {"template_posts": tp, "freeform_posts": fp, "share": share,
            "template_unedited": tu, "freeform_unedited": fu,
            # template wrote it AND it went out unedited, as a share of every post
            "automated": _pct(S(t, "unchanged"), tp + fp) if tp + fp else None}


def templates(data_dir: Path, now: datetime) -> dict | None:
    rows = [r for r in load_jsonl(data_dir / "x_post_edits.jsonl") if r.get("template")]
    if not rows:
        return None
    # Whole UTC post days only: the nightly run lands just after midnight, so today holds
    # an hour of posts at most. Windows end at today, exclusive.
    today = now.date()
    in_days = lambda a, b: [r for r in rows if a.isoformat() <= r["day"] < b.isoformat()]  # noqa: E731
    out = {"since": min(r["day"] for r in rows)}
    for w in WINDOWS:
        end = today
        out[f"d{w}"] = {"cur": _tpl_sum(in_days(end - timedelta(days=w), end)),
                        "prior": _tpl_sum(in_days(end - timedelta(days=2 * w), end - timedelta(days=w)))}
    # Per day since the template field exists: [day, template posts, freeform posts,
    # share 7d, template unedited 7d, freeform unedited 7d, same three over 30d,
    # template posts scored that day, of those unedited, freeform scored that day, of those unedited].
    series, d = [], parse_dt(out["since"] + "T00:00:00Z").date()
    while d <= today:
        day = [r for r in rows if r["day"] == d.isoformat()]
        if day or series:
            s = _tpl_sum(day)
            pt = [d.isoformat(), s["template_posts"], s["freeform_posts"]]
            for w in WINDOWS:
                r = _tpl_sum(in_days(d - timedelta(days=w - 1), d + timedelta(days=1)))
                pt += [r["share"], r["template_unedited"], r["freeform_unedited"]]
            tday = [r for r in day if r["template"] != "freeform"]
            fday = [r for r in day if r["template"] == "freeform"]
            pt += [sum(r.get("scored") or 0 for r in tday), sum(r.get("unchanged") or 0 for r in tday),
                   sum(r.get("scored") or 0 for r in fday), sum(r.get("unchanged") or 0 for r in fday)]
            series.append(pt)
        d += timedelta(days=1)
    # Today is partial until the nightly run; leave it off the trend.
    out["daily"] = [p for p in series if p[0] < today.isoformat()]
    return out


def steps(rows: list[dict], manual_pct, now: datetime) -> dict:
    from .desk_speed import _steps  # local: desk_speed imports this module

    def win(a, b):
        r = [x for x in rows if a <= parse_dt(x["posted_to_x_at"]) < b]
        st = _steps(r)
        mon = [x for x in r if not x.get("manual")]
        dr, wt = _split2(mon)
        return {"s1": st["sent_to_monitor"]["median"], "s2": st["monitor_to_open"]["median"],
                "s2a": _med(dr), "s2b": _med(wt),
                "s3": st["open_to_x"]["median"], "total": _med([x.get("tweet_to_x_seconds") for x in mon]),
                "n": st["open_to_x"]["n"], "hand_pct": manual_pct(a, b)["value"]}
    out = {f"d{w}": {"cur": win(now - timedelta(days=w), now),
                     "prior": win(now - timedelta(days=2 * w), now - timedelta(days=w))} for w in WINDOWS}
    # Per Central day, last 90 days: [day, s1, 2a drafting, 2b waiting, s3, total over the 7 days
    # ending that day, then the same five for that day alone, then Monitor posts that day]. Steps 2 and 3 need
    # open times (tracked since 2026-10-13); a window with fewer than 20 posts is left blank.
    by_day: dict[str, list[dict]] = {}
    for x in rows:
        by_day.setdefault(parse_dt(x["posted_to_x_at"]).astimezone(ds.TZ).date().isoformat(), []).append(x)

    def meds(r, floor):
        st, mon = _steps(r), [x for x in r if not x.get("manual")]
        ok = lambda k: st[k]["median"] if st[k]["n"] >= floor else None  # noqa: E731
        tot = [x.get("tweet_to_x_seconds") for x in mon if x.get("tweet_to_x_seconds") is not None]
        dr, wt = _split2(mon)
        part = lambda v: _med(v) if len(v) >= floor else None  # noqa: E731
        return [ok("sent_to_monitor"), part(dr), part(wt), ok("open_to_x"), part(tot)]
    daily, last = [], now.date()
    for i in range(90, 0, -1):
        d = last - timedelta(days=i)
        wk = [x for k in range(7) for x in by_day.get((d - timedelta(days=k)).isoformat(), [])]
        day = by_day.get(d.isoformat(), [])
        if wk:
            daily.append([d.isoformat(), *meds(wk, 20), *meds(day, 3), sum(not x.get("manual") for x in day)])
    out["daily"] = daily
    return out


def _split2(mon: list[dict]) -> tuple[list, list]:
    """Step 2 in two parts, on Monitor posts that were opened: 2a drafting (in Monitor -> draft
    ready) and 2b waiting (draft ready -> first opened). Same rows as step 2 itself."""
    op = [x for x in mon if x.get("draft_to_open_seconds") is not None and x.get("open_to_x_seconds") is not None]
    return ([x.get("ingest_to_draft_seconds") or 0 for x in op], [x["draft_to_open_seconds"] for x in op])


def edit_time(data_dir: Path, rows: list[dict], now: datetime) -> dict:
    """Step 3 (opened -> posted) by template and case, ranked by total time spent: where editing
    time goes. Sampled: News Admin returns up to 20 drafts a day, so `posts` (all Monitor posts
    opened in the window) says how much of the step the ranking covers."""
    ex = [e for e in load_jsonl(data_dir / "x_post_examples.jsonl") if e.get("template") and e.get("posted_at")]
    op = [r for r in rows if not r.get("manual") and r.get("open_to_x_seconds") is not None]
    tl = {int(parse_dt(r["posted_to_x_at"]).timestamp()): r for r in op}
    near = lambda t: next((tl[t + d] for d in sorted(range(-JOIN_S, JOIN_S + 1), key=abs) if t + d in tl), None)  # noqa: E731
    out = {}
    for w in WINDOWS:
        a = now - timedelta(days=w)
        g: dict[tuple[str, str], list[tuple[int, bool]]] = {}
        for e in ex:
            t = parse_dt(e["posted_at"])
            if not a <= t < now:
                continue
            r = near(int(t.timestamp()))
            if not r:
                continue
            case = e.get("template_case") or (e.get("note_category") if e["template"] == "freeform" else None) or "other"
            g.setdefault((e["template"], case), []).append((r["open_to_x_seconds"], (e.get("distance") or 0) > 0))
        tot = sum(v for xs in g.values() for v, _ in xs)
        items = [{"template": k[0], "case": k[1], "n": len(xs), "median": _med([v for v, _ in xs]),
                  "total": sum(v for v, _ in xs), "share": round(100 * sum(v for v, _ in xs) / tot, 1) if tot else None,
                  "edited_pct": round(100 * sum(1 for _, e in xs if e) / len(xs))} for k, xs in g.items()]
        items.sort(key=lambda i: -i["total"])
        out[f"d{w}"] = {"sampled": sum(i["n"] for i in items), "total": tot,
                        "posts": sum(1 for r in op if a <= parse_dt(r["posted_to_x_at"]) < now), "items": items}
    return out


def source_race(data_dir: Path, stories: list[dict], now: datetime) -> dict:
    """Source tweet -> post, RotoWire vs Underdog, on the same stories: matched stories where the
    source Underdog credits was found (sources.jsonl, src/credits.py). Pairs where the source comes
    after either post or more than 2 hours before it are dropped as bad lookups.
    daily: per Central day, last 90 days, [day, RW 7-day median, UD 7-day median, RW that day,
    UD that day, stories that day]; 7-day needs 20 stories, a single day 3."""
    src = {x["story_id"]: x for x in load_jsonl(data_dir / "sources.jsonl") if x.get("source_at")}
    pairs = []
    for st in stories:
        if st.get("status") != "matched" or not st.get("rotowire") or not st.get("underdog") \
                or st.get("review_status") in ("rejected", "merged") or st.get("story_id") not in src:
            continue
        a = parse_dt(src[st["story_id"]]["source_at"])
        r, u = parse_dt(st["rotowire"]["created_at"]), parse_dt(st["underdog"]["created_at"])
        rs, us = (r - a).total_seconds(), (u - a).total_seconds()
        if 0 <= rs <= 7200 and 0 <= us <= 7200:
            pairs.append((r.astimezone(ds.TZ).date().isoformat(), rs, us, r))
    by_day: dict[str, list] = {}
    for p in pairs:
        by_day.setdefault(p[0], []).append(p)

    def meds(ps, floor):
        return [_med([p[1] for p in ps]), _med([p[2] for p in ps])] if len(ps) >= floor else [None, None]
    daily, last = [], now.date()
    for i in range(90, 0, -1):
        d = last - timedelta(days=i)
        wk = [p for k in range(7) for p in by_day.get((d - timedelta(days=k)).isoformat(), [])]
        day = by_day.get(d.isoformat(), [])
        if wk:
            daily.append([d.isoformat(), *meds(wk, 20), *meds(day, 3), len(day)])
    out = {"daily": daily}
    for w in WINDOWS:
        ps = [p for p in pairs if now - timedelta(days=w) <= p[3] < now]
        out[f"d{w}"] = {"n": len(ps), "rw": _med([p[1] for p in ps]), "ud": _med([p[2] for p in ps])}
    return out


def by_template(data_dir: Path, rows: list[dict], stories: list[dict], now: datetime) -> dict:
    """Step 3 and the gap behind Underdog, template vs freeform, on the sampled posts."""
    ex = [e for e in load_jsonl(data_dir / "x_post_examples.jsonl") if e.get("template") and e.get("posted_at")]
    tl = {int(parse_dt(r["posted_to_x_at"]).timestamp()): r for r in rows}
    sm = {int(parse_dt(s["rotowire"]["created_at"]).timestamp()): s
          for s in stories if s.get("status") == "matched" and s.get("rotowire") and s.get("underdog")
          and s.get("review_status") not in ("rejected", "merged")}
    near = lambda m, t: next((m[t + d] for d in sorted(range(-JOIN_S, JOIN_S + 1), key=abs) if t + d in m), None)  # noqa: E731
    out = {}
    for w in WINDOWS:
        g = {"template": {"s3": [], "gap": []}, "freeform": {"s3": [], "gap": []}}
        for e in ex:
            t = parse_dt(e["posted_at"])
            if not now - timedelta(days=w) <= t < now:
                continue
            k = "freeform" if e["template"] == "freeform" else "template"
            r, s = near(tl, int(t.timestamp())), near(sm, int(t.timestamp()))
            if r and not r.get("manual") and r.get("open_to_x_seconds") is not None:
                g[k]["s3"].append(r["open_to_x_seconds"])
            if s:
                g[k]["gap"].append(ds._gap(s))
        out[f"d{w}"] = {k: {"s3": _med(v["s3"]), "s3_n": len(v["s3"]), "gap": _med(v["gap"]), "gap_n": len(v["gap"])}
                        for k, v in g.items()}
    return out


from . import template_edits  # noqa: E402


def _midnight(now: datetime) -> datetime:
    """Start of today, Central: the windows end here so the numbers hold all day, whenever the pipeline runs."""
    d = now.astimezone(ds.TZ).date()
    return datetime(d.year, d.month, d.day, tzinfo=ds.TZ)


def build(cfg: dict, data_dir: Path, rows: list[dict], stories: list[dict], manual_pct, now: datetime) -> dict:
    end = _midnight(now)
    return {
        "through": (end - timedelta(days=1)).date().isoformat(),
        "windows": list(WINDOWS),
        "goals": {**DEFAULT_GOALS, **(cfg.get("goals") or {})},
        "race": race(stories, end),
        "templates": templates(data_dir, now),
        "steps": steps(rows, manual_pct, end),
        "by_template": by_template(data_dir, rows, stories, end),
        "edit_time": edit_time(data_dir, rows, end),
        "source_race": source_race(data_dir, stories, end),
        "edit_reasons": template_edits.build(data_dir, now, since=cfg.get("edit_reasons_since")),
        # False for a sport whose drafts don't come from code templates (NBA): the Summary
        # then drops the template funnel and tracks plain unedited posts instead.
        "uses_templates": cfg.get("templates", True),
        # One-line status under each step card (Summary), hand-written per sport.
        "step_notes": cfg.get("step_notes") or {},
    }
