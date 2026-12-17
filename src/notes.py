"""Step 4: from our tweet on X to the player note sent to RotoWire (the Notes tab).

Our own speed, nothing to race: Underdog doesn't post player notes, so this lives on its
own tab and the Speed tab stays about the race. Each Monitor post's note time runs from
posted_to_x_at to sent_at, both from the Desk Speed timeline, so it is when News Admin
sent the note, not when it showed on the site. Add Line posts are left out like they are
in steps 1-3 (they carry no sent_at anyway), and so are notes written outside News Admin.
A Monitor post on X with no sent_at counts as "no note sent".

Who sent a note stays out of the public files: desk_speed.sync keeps only whether the
note came from the editor who posted the tweet (note_same_editor), from the last 30 days.
"""
from __future__ import annotations

import statistics
from datetime import datetime, timedelta

from .store import parse_dt

DAY_MIN = 10      # notes in a day before that day's own median is shown
ROLL_MIN = 20     # notes in a 7-day window before the line is drawn (and the tab is offered)
SLOW_S = 30 * 60  # "took more than 30 min"


def _secs(r: dict) -> float | None:
    if r.get("manual") or not r.get("posted_to_x_at") or not r.get("sent_at"):
        return None
    g = (parse_dt(r["sent_at"]) - parse_dt(r["posted_to_x_at"])).total_seconds()
    return g if g >= 0 else None


def _q(xs: list[float], p: float) -> int:
    s = sorted(xs)
    return round(s[int(p * (len(s) - 1))])


def _window(rows: list[dict], a: datetime, b: datetime, full: bool) -> dict:
    mon = [r for r in rows if not r.get("manual") and a <= parse_dt(r["posted_to_x_at"]) < b]
    gaps = [g for g in map(_secs, mon) if g is not None]
    out = {"median": round(statistics.median(gaps)) if gaps else None, "n": len(gaps),
           "posted": len(mon), "no_note": sum(not r.get("sent_at") for r in mon)}
    if full and gaps:
        known = [r["note_same_editor"] for r in mon if _secs(r) is not None and r.get("note_same_editor") is not None]
        out.update(p25=_q(gaps, .25), p75=_q(gaps, .75), p95=_q(gaps, .95),
                   slow=sum(g > SLOW_S for g in gaps),
                   handoff={"other": sum(not k for k in known), "known": len(known)})
    return out


def build(rows: list[dict], end: datetime, tz) -> dict | None:
    """end is midnight today (the page's day boundary): the 7 days before it against the 7 before that,
    and one row per day since the first note we hold: [day, day median, 7-day median, notes that day]."""
    rows = [r for r in rows if r.get("posted_to_x_at")]
    by_day: dict[str, list[float]] = {}
    for r in rows:
        g = _secs(r)
        if g is not None:
            by_day.setdefault(parse_dt(r["posted_to_x_at"]).astimezone(tz).date().isoformat(), []).append(g)
    if not by_day:
        return None
    last = (end - timedelta(seconds=1)).astimezone(tz).date()
    daily, d = [], datetime.fromisoformat(min(by_day)).date()
    while d <= last:
        day = by_day.get(d.isoformat(), [])
        wk = [g for k in range(7) for g in by_day.get((d - timedelta(days=k)).isoformat(), [])]
        daily.append([d.isoformat(), round(statistics.median(day)) if len(day) >= DAY_MIN else None,
                      round(statistics.median(wk)) if len(wk) >= ROLL_MIN else None, len(day)])
        d += timedelta(days=1)
    return {
        "through": last.isoformat(),
        "cur": _window(rows, end - timedelta(days=7), end, True),
        "prior": _window(rows, end - timedelta(days=14), end - timedelta(days=7), False),
        "slow_minutes": SLOW_S // 60,
        "day_min": DAY_MIN,
        "roll_min": ROLL_MIN,
        "daily": daily,
    }
