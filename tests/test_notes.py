from __future__ import annotations

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from src import notes

CT = ZoneInfo("America/Chicago")
END = datetime(2026, 12, 17, tzinfo=CT)  # midnight Central: windows run through 12/16


def _row(posted: datetime, note_after: int | None, **over) -> dict:
    r = {"tweet_id": posted.isoformat(), "posted_to_x_at": posted.astimezone(timezone.utc).isoformat()}
    if note_after is not None:
        r["sent_at"] = (posted + timedelta(seconds=note_after)).astimezone(timezone.utc).isoformat()
    r.update(over)
    return r


def test_windows_skip_add_line_and_count_posts_with_no_note():
    noon = lambda d: datetime(2026, 12, d, 12, tzinfo=CT)  # noqa: E731
    rows = [_row(noon(16), 600, note_same_editor=False), _row(noon(15), 300, note_same_editor=True),
            _row(noon(14), 2400, note_same_editor=False), _row(noon(14), None),
            _row(noon(13), 60, manual=True),            # Add Line: left out entirely
            _row(noon(8), 900)]                          # prior week
    out = notes.build(rows, END, CT)
    c = out["cur"]
    assert out["through"] == "2026-12-16"
    assert (c["n"], c["posted"], c["no_note"], c["median"], c["slow"]) == (3, 4, 1, 600, 1)
    assert c["handoff"] == {"other": 2, "known": 3}
    assert (out["prior"]["n"], out["prior"]["median"]) == (1, 900)


def test_daily_rows_run_from_first_note_to_last_full_day_with_thresholds():
    rows = [_row(datetime(2026, 12, 10, 9, tzinfo=CT) + timedelta(minutes=i), 120 + i) for i in range(25)]
    out = notes.build(rows, END, CT)
    assert out["daily"][0][0] == "2026-12-10" and out["daily"][-1][0] == "2026-12-16"
    day, med, roll, n = out["daily"][0]
    assert (n, med, roll) == (25, 132, 132)          # 25 notes: day median and 7-day median both shown
    assert out["daily"][-1][1:] == [None, 132, 0]    # 12/16: no notes that day, 12/10 still in its 7 days


def test_no_notes_returns_none():
    assert notes.build([_row(datetime(2026, 12, 16, 12, tzinfo=CT), None)], END, CT) is None
