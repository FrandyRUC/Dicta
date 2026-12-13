import json
import sqlite3
from collections import Counter
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

SCHEMA = """
CREATE TABLE IF NOT EXISTS attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    day TEXT NOT NULL,
    engine TEXT NOT NULL,
    score REAL NOT NULL,
    accuracy REAL,
    fluency REAL,
    completeness REAL,
    prosody REAL,
    problem_words TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_attempts_item ON attempts(item_id);
"""


class Store:
    def __init__(self, path, tz="America/Vancouver"):
        self.path = path
        self.tz = ZoneInfo(tz)
        path.parent.mkdir(parents=True, exist_ok=True)
        with self._conn() as conn:
            conn.executescript(SCHEMA)

    def _conn(self):
        conn = sqlite3.connect(self.path)
        conn.row_factory = sqlite3.Row
        return conn

    def now(self):
        return datetime.now(self.tz)

    def add_attempt(self, item_id, engine, score, accuracy=None, fluency=None,
                    completeness=None, prosody=None, problem_words=()):
        now = self.now()
        words = sorted({w.lower() for w in problem_words if w})
        with self._conn() as conn:
            conn.execute(
                "INSERT INTO attempts (item_id, created_at, day, engine, score, accuracy,"
                " fluency, completeness, prosody, problem_words)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (item_id, now.isoformat(timespec="seconds"), now.date().isoformat(), engine,
                 score, accuracy, fluency, completeness, prosody, json.dumps(words)),
            )

    def item_stats(self, mastery_score):
        """Per item: attempts, best, last score, last time, days at mastery level."""
        stats = {}
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT item_id, created_at, day, score FROM attempts ORDER BY id"
            ).fetchall()
        for r in rows:
            s = stats.setdefault(r["item_id"], {
                "attempts": 0, "best": 0.0, "last": None, "last_at": None, "good_days": set(),
            })
            s["attempts"] += 1
            s["best"] = max(s["best"], r["score"])
            s["last"] = r["score"]
            s["last_at"] = r["created_at"]
            if r["score"] >= mastery_score:
                s["good_days"].add(r["day"])
        for s in stats.values():
            s["good_days"] = len(s["good_days"])
        return stats

    def problem_words(self, limit=30):
        counts = Counter()
        with self._conn() as conn:
            for (words,) in conn.execute("SELECT problem_words FROM attempts"):
                counts.update(json.loads(words))
        return counts.most_common(limit)

    def today_count(self):
        with self._conn() as conn:
            (n,) = conn.execute(
                "SELECT COUNT(*) FROM attempts WHERE day = ?", (self.now().date().isoformat(),)
            ).fetchone()
        return n


def item_status(stat, mastery_days, review_after_days, now):
    """new / learning / mastered / review"""
    if not stat:
        return "new"
    if stat["good_days"] >= mastery_days:
        last = datetime.fromisoformat(stat["last_at"])
        if now - last > timedelta(days=review_after_days):
            return "review"
        return "mastered"
    return "learning"
