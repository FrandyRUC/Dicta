from datetime import date

from db import (Store, build_session, check_achievements, item_schedule, item_stage, stats_from_rows,
                stuck_items, streak, trend, weak_due)

D = date(2026, 12, 13)


def rows(*attempts):
    """attempts: (item_id, day, score)"""
    return [{"item_id": i, "day": d, "created_at": d + "T10:00:00", "score": s}
            for i, d, s in attempts]


def items(n, top=(), high=()):
    return [{"id": f"i{k}", "section": 1 + k // 5, "top25": k in top,
             "priority": "high" if k in high else "medium"} for k in range(n)]


def test_stage_needs_two_different_days():
    st = stats_from_rows(rows(("a", "2026-12-12", 100), ("a", "2026-12-12", 95)), 85)
    assert item_stage(st["a"]) == 1
    st = stats_from_rows(rows(("a", "2026-12-11", 90), ("a", "2026-12-12", 88)), 85)
    assert item_stage(st["a"]) == 2
    st = stats_from_rows(rows(("a", "2026-12-12", 60)), 85)
    assert item_stage(st["a"]) == 0


def test_schedule_intervals():
    st = stats_from_rows(rows(("a", "2026-12-12", 90)), 85)["a"]
    s = item_schedule(st, D)
    assert s["stage"] == 1 and s["due"] and s["next_due"] == "2026-12-13"
    st = stats_from_rows(rows(("a", "2026-12-10", 90), ("a", "2026-12-11", 90)), 85)["a"]
    s = item_schedule(st, D)
    assert s["stage"] == 2 and not s["due"] and s["next_due"] == "2026-12-14"


def test_session_order_and_quota():
    its = items(30, top=(20, 21), high=(5,))
    st = stats_from_rows(rows(
        ("i0", "2026-12-12", 90),            # stage 1, due today
        ("i1", "2026-12-12", 50),            # weak
        ("i2", "2026-12-13", 40),            # tried today: skipped, counts as introduced today
    ), 85)
    s = build_session(its, st, D, new_per_day=4, size=25)
    kinds = [q["kind"] for q in s["queue"]]
    assert kinds == ["new", "review", "new", "new", "weak"]
    new_ids = [q["id"] for q in s["queue"] if q["kind"] == "new"]
    assert new_ids == ["i20", "i21", "i5"]           # top 25, then high priority
    assert "i2" not in [q["id"] for q in s["queue"]]


def test_session_size_cap():
    its = items(40)
    s = build_session(its, {}, D, new_per_day=50, size=25)
    assert len(s["queue"]) == 25 and s["new_left"] == 15


def test_streak_with_grace():
    d = lambda day: date(2026, 12, day)
    assert streak({d(13), d(12), d(11)}, D) == 3
    assert streak({d(12), d(11)}, D) == 2                 # today not done yet
    assert streak({d(13), d(11), d(10)}, D) == 3          # one missed day forgiven
    assert streak({d(13), d(10)}, D) == 1                 # two in a row end it
    assert streak({d(13), d(11), d(9), d(8)}, D) == 2     # second miss within 7 days ends it
    assert streak(set(), D) == 0


def test_achievements():
    its = items(2)
    st = stats_from_rows(rows(("i0", "2026-12-11", 30), ("i0", "2026-12-12", 100),
                              ("i1", "2026-12-11", 90), ("i1", "2026-12-12", 90),
                              ("i0", "2026-12-13", 90)), 85)
    keys = check_achievements(its, st, attempt_count=5, streak_days=3)
    assert {"first_pass", "first_100", "comeback", "smooth_all", "streak_3",
            "section_clear:1"} <= keys
    assert "streak_7" not in keys


def test_short_rounds_half_new_and_carry_over():
    its = items(40)
    # 20 sentences passed once yesterday: all due for their second-day check today
    st = stats_from_rows(rows(*[(f"i{k}", "2026-12-12", 90) for k in range(20)]), 85)
    s = build_session(its, st, D, new_per_day=8, size=10)
    kinds = [q["kind"] for q in s["queue"]]
    assert s["counts"] == {"review": 5, "new": 5, "weak": 0}
    assert s["reviews_left"] == 15 and s["new_today_left"] == 3
    assert kinds[:2] == ["new", "review"]
    # few reviews due: new sentences fill the round, within today's quota
    st = stats_from_rows(rows(("i0", "2026-12-12", 90), ("i1", "2026-12-12", 90)), 85)
    s = build_session(its, st, D, new_per_day=8, size=10)
    assert s["counts"] == {"review": 2, "new": 8, "weak": 0}
    # nothing new left: the whole round is reviews
    st_all = stats_from_rows(rows(*[(f"i{k}", "2026-12-12", 90) for k in range(40)]), 85)
    s = build_session(its, st_all, D, new_per_day=8, size=10)
    assert s["counts"]["review"] == 10


def test_weak_sentences_take_at_most_two_places():
    its = items(40)
    st = stats_from_rows(rows(*[(f"i{k}", "2026-12-12", 40) for k in range(6)]), 85)
    s = build_session(its, st, D, new_per_day=8, size=10)
    assert s["counts"] == {"review": 0, "new": 8, "weak": 2}
    s = build_session(its, st, D, new_per_day=2, size=10)          # short round: filled
    assert s["counts"] == {"review": 0, "new": 2, "weak": 6}


def test_second_day_checks_come_before_older_reviews():
    its = items(3)
    st = stats_from_rows(rows(("i0", "2026-12-01", 90), ("i0", "2026-12-02", 90),   # stage 2, overdue
                              ("i1", "2026-12-12", 90)), 85)                          # stage 1
    s = build_session(its, st, D, new_per_day=0, size=10)
    assert [q["id"] for q in s["queue"]] == ["i1", "i0"]   # stage 1 first


def test_sentences_that_keep_failing_rest_longer():
    one = stats_from_rows(rows(("a", "2026-12-12", 40)), 85)["a"]
    assert weak_due(one, D)                                   # missed once: back next day
    three = stats_from_rows(rows(("a", "2026-12-08", 40), ("a", "2026-12-10", 50), ("a", "2026-12-12", 60)), 85)["a"]
    assert not weak_due(three, D)                              # missed on 3 days: waits 4
    assert weak_due(three, date(2026, 12, 16))
    its = items(3)
    st = stats_from_rows(rows(("i0", "2026-12-08", 40), ("i0", "2026-12-10", 50), ("i0", "2026-12-12", 60),
                              ("i1", "2026-12-12", 40)), 85)
    s = build_session(its, st, D, new_per_day=0, size=10)
    assert [q["id"] for q in s["queue"]] == ["i1"]
    stuck = stuck_items(its, st)
    assert [x["id"] for x in stuck] == ["i0"] and stuck[0]["fail_days"] == 3 and stuck[0]["next_day"] == "2026-12-16"


def test_trend_counts_smooth_sentences_by_day():
    st = stats_from_rows(rows(("a", "2026-12-01", 90), ("a", "2026-12-03", 90),     # smooth from 12-03
                              ("b", "2026-12-10", 90), ("b", "2026-12-12", 95),     # smooth from 12-12
                              ("c", "2026-12-12", 90)), 85)                        # stage 1 only
    out = trend(st, {"2026-12-12": (3, 91.7)}, D, days=14)
    assert len(out) == 14 and out[0]["day"] == "2026-11-30" and out[-1]["day"] == "2026-12-13"
    by = {x["day"]: x for x in out}
    assert by["2026-12-02"]["smooth"] == 0 and by["2026-12-03"]["smooth"] == 1
    assert by["2026-12-12"]["smooth"] == 2 and by["2026-12-13"]["smooth"] == 2
    assert by["2026-12-12"]["attempts"] == 3 and by["2026-12-12"]["avg"] == 92
    assert by["2026-12-11"]["avg"] is None
    # sentences smooth before the window are counted from its first day
    short = trend(st, {}, D, days=3)                       # 12-11 .. 12-13
    assert [x["smooth"] for x in short] == [1, 2, 2]


def test_usage_counts_gaps_up_to_the_idle_limit(tmp_path):
    from datetime import datetime
    from zoneinfo import ZoneInfo
    s = Store(tmp_path / "u.db")
    tz = ZoneInfo("America/Vancouver")
    base = datetime(2026, 12, 14, 20, 0, tzinfo=tz).timestamp()
    # beats at 0, 15, 30, 45 s (in use), then away 5 min, then 300, 310 s
    beats = [(0, 0), (15, 4000), (30, 0), (45, 2500), (345, 0), (355, 1000)]
    with s._conn() as conn:
        conn.executemany("INSERT INTO activity (ts, day, speech_ms) VALUES (?, ?, ?)",
                         [(base + t, "2026-12-14", ms) for t, ms in beats])
        # another tab beating in between adds nothing twice
        conn.execute("INSERT INTO activity (ts, day, speech_ms) VALUES (?, ?, 0)", (base + 20, "2026-12-14"))
    u = s.usage("2026-12-14", idle_s=60)["2026-12-14"]
    assert u == {"active_s": 55, "speech_s": 8}     # 45 + 10; the 300 s gap is away
    assert s.usage("2026-12-14", idle_s=400)["2026-12-14"]["active_s"] == 355
    assert s.usage("2026-12-15", idle_s=60) == {}


def test_heartbeat_records_the_activity_time(tmp_path):
    s = Store(tmp_path / "h.db")
    s.add_heartbeat(ago_s=0)
    s.add_heartbeat(ago_s=0, speech_ms=3000)
    u = s.usage_today(60)
    assert u == {"active_s": 3, "speech_s": 3}   # two beats a moment apart; speaking counts as in use


def test_speaking_time_is_never_more_than_time_in_use(tmp_path):
    s = Store(tmp_path / "v.db")
    s.add_heartbeat(ago_s=0, speech_ms=40000)      # one lone beat after a long answer
    u = s.usage_today(60)
    assert u == {"active_s": 40, "speech_s": 40}


def test_extra_round_picks_what_is_most_worth_practising():
    from db import extra_round
    items = [{"id": f"s{i}"} for i in range(7)]
    today, yday = "2026-12-15", "2026-12-14"

    def st(days, good, last, first=yday):
        return {"days": set(days), "good_days": set(good), "last": last, "first_day": first,
                "attempts": len(days), "best": last, "last_at": max(days)}
    stats = {
        "s0": st([yday], [yday], 90),                          # read once yesterday: passing today upgrades it
        "s1": st([yday, today], [yday], 70),                   # same, but already tried today
        "s2": st([today], [today], 88, first=today),           # read once today: today cannot upgrade it
        "s3": st([yday], [], 50),                              # never passed
        "s4": st(["2026-12-10", "2026-12-12"], ["2026-12-10", "2026-12-12"], 81),   # said smoothly, low score
        "s5": st(["2026-12-10", "2026-12-12"], ["2026-12-10", "2026-12-12"], 97),   # said smoothly, high score
    }                                                          # s6: new, left to today's rounds
    r = extra_round(items, stats, today, size=10)
    # within each kind, not tried today first: s2 (tried today) goes last
    assert [q["id"] for q in r["queue"]] == ["s0", "s1", "s3", "s4", "s5", "s2"]
    assert r["counts"] == {"upgrade": 2, "weak": 1, "polish": 3}
    assert len(extra_round(items, stats, today, size=3)["queue"]) == 3
