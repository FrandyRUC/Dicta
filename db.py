import json
import re
import sqlite3
from collections import Counter
from datetime import date, datetime, timedelta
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
CREATE TABLE IF NOT EXISTS days_done (
    day TEXT PRIMARY KEY,
    done_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS achievements (
    key TEXT PRIMARY KEY,
    unlocked_at TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS word_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    word TEXT NOT NULL,
    created_at TEXT NOT NULL,
    day TEXT NOT NULL,
    score REAL NOT NULL,
    cleared INTEGER NOT NULL DEFAULT 0   -- passed twice in a row: off the problem list
);
CREATE TABLE IF NOT EXISTS pronunciations (
    word TEXT PRIMARY KEY,
    ipa TEXT NOT NULL,
    model TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS translations (
    text TEXT PRIMARY KEY,
    zh TEXT NOT NULL,
    model TEXT NOT NULL,
    created_at TEXT NOT NULL
);
-- heartbeats from the page while it is in use (see Store.usage); kept raw so
-- the idle threshold can be changed later and past days recomputed
CREATE TABLE IF NOT EXISTS activity (
    ts REAL NOT NULL,            -- unix seconds of the last activity the beat reports
    day TEXT NOT NULL,
    speech_ms INTEGER NOT NULL DEFAULT 0   -- time spent speaking since the previous beat
);
CREATE INDEX IF NOT EXISTS idx_activity_day ON activity(day);
-- monthly assessment answers (see assess.py); the audio is kept, so the
-- measures can be worked out again later
CREATE TABLE IF NOT EXISTS assessments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run TEXT NOT NULL,           -- one sitting
    question_set TEXT NOT NULL,
    question TEXT NOT NULL,
    created_at TEXT NOT NULL,
    day TEXT NOT NULL,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    answer_s REAL,               -- from pressing start to stopping
    speech_s REAL,               -- first to last sound of speech
    pauses INTEGER,              -- silences of 0.5 s or more inside that
    long_pauses INTEGER,         -- of those, 2 s or more
    longest_pause_s REAL,
    words INTEGER,
    transcript TEXT,
    listens INTEGER,             -- times the question was played
    text_shown INTEGER NOT NULL DEFAULT 0
);
-- recall tries (level 2, see docs/UNITS.md): said from memory, original hidden
CREATE TABLE IF NOT EXISTS recall_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    day TEXT NOT NULL,
    hint INTEGER NOT NULL,       -- highest rung of the hint ladder shown: 1 the Chinese only, 2 keywords, 3 first half (4 Chinese: early rows)
    try_no INTEGER NOT NULL,     -- 1, or 2 after seeing the original
    hits INTEGER NOT NULL,       -- phrases (or content words) said
    total INTEGER NOT NULL,
    matched INTEGER NOT NULL,    -- all phrases said (sentence mode: 70 % of the content words)
    passed INTEGER NOT NULL,     -- matched on the first try with at most keywords as a hint
    heard TEXT,
    pron REAL,                   -- Azure's unscripted pronunciation score, for reference only
    fluency REAL,
    card INTEGER,                -- which piece of the sentence (units.cards_of); NULL: the whole sentence
    meaning REAL,                -- the AI judge: how much of the meaning came across (0-100)
    expression REAL,             -- and how natural and correct the English was (for reference)
    corrected TEXT               -- the judge's corrected version of what was said
);
-- levels 3 and 4 (see docs/UNITS.md, part 3): talking about a slide card, a full answer
CREATE TABLE IF NOT EXISTS answer_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,          -- talk (level 3) | answer (level 4)
    ref TEXT NOT NULL,           -- the card's id, or the question's
    created_at TEXT NOT NULL,
    day TEXT NOT NULL,
    try_no INTEGER NOT NULL,     -- 1, or 2 for saying it again after the feedback
    hint INTEGER NOT NULL DEFAULT 0,   -- the key points (or a hint) were looked at first
    listens INTEGER,             -- level 4: times the question was played
    text_shown INTEGER,          -- level 4: the question's text was shown
    answer_s REAL,               -- from the start of the recording to its end
    speech_s REAL,               -- first to last sound of speech
    pauses INTEGER,
    long_pauses INTEGER,
    longest_pause_s REAL,
    words INTEGER,
    completed INTEGER NOT NULL DEFAULT 0,   -- spoke long enough, did not give up
    transcript TEXT,
    filename TEXT,
    mime TEXT,
    points TEXT,                 -- JSON [1, 0, 1]: each key point covered or not
    content_ok INTEGER,          -- the content passed (points, or the core of the question)
    verdict TEXT,                -- the judge's whole reply, JSON
    passed INTEGER,              -- NULL when it could not be judged
    judge_ms INTEGER,
    reaction_s REAL              -- Part 1: question end to first voice
);
CREATE INDEX IF NOT EXISTS idx_answer_ref ON answer_attempts(kind, ref);
CREATE TABLE IF NOT EXISTS recordings (
    item_id TEXT NOT NULL,
    kind TEXT NOT NULL,          -- first | latest
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    day TEXT NOT NULL,
    score REAL,
    PRIMARY KEY (item_id, kind)
);
-- Listen & Repeat (docs/LISTEN-AND-REPEAT.md): one sentence heard, then said back.
-- A session is the sentences offered together; attempts are only ever added, never
-- changed, so the first submission of a sentence in a session stays as it was.
CREATE TABLE IF NOT EXISTS listening_sessions (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    day TEXT NOT NULL,
    level INTEGER,               -- NULL: all levels
    topic TEXT,                  -- NULL: all topics
    items TEXT NOT NULL          -- JSON list of sentence ids, in order
);
CREATE TABLE IF NOT EXISTS listening_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session TEXT NOT NULL,
    item_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    day TEXT NOT NULL,
    attempt_no INTEGER NOT NULL, -- 1: the first submission, before the sentence was shown; 2+: retries after it
    level INTEGER,
    topic TEXT,
    reference TEXT NOT NULL,     -- the sentence as it was then (the content file can change)
    plays INTEGER,               -- times the sentence was played before this submission
    replays INTEGER,             -- of those, after the first listen (attempt 1); all of them on a retry
    first_play_at REAL,          -- unix seconds
    last_play_at REAL,
    to_record_s REAL,            -- first play to the start of the recording
    record_s REAL,               -- length of the recording
    transcript TEXT,             -- the recogniser's text (it was not told the sentence)
    stt TEXT,                    -- which recogniser
    word_accuracy REAL,          -- correct / words that could be judged (uncertain ones left out)
    coverage REAL,
    correct INTEGER,
    substitutions INTEGER,
    omissions INTEGER,
    insertions INTEGER,
    uncertain INTEGER,
    pron REAL,                   -- Azure's pronunciation score, NULL when not assessed
    result TEXT,                 -- JSON: words, insertions, metrics, pronunciation, focus
    pa TEXT,                     -- JSON: Azure's assessment as returned, to work things out again later
    filename TEXT,
    mime TEXT
);
CREATE INDEX IF NOT EXISTS idx_listening_session ON listening_attempts(session, item_id);
CREATE INDEX IF NOT EXISTS idx_listening_item ON listening_attempts(item_id);
"""

# Days to wait before a "said smoothly" sentence comes back, by number of good days.
REVIEW_INTERVALS = {2: 3, 3: 7, 4: 14}
REVIEW_INTERVAL_MAX = 30

STAGES = {0: "新句", 1: "会读", 2: "说顺", 3: "脱口而出", 4: "面试可用"}

# Left off the problem-word list (see Store.problem_words).
FUNCTION_WORDS = {
    "a", "an", "the", "and", "or", "but", "so", "if", "as", "at", "by", "for", "from", "in",
    "into", "of", "on", "to", "with", "is", "are", "was", "were", "be", "been", "am", "do",
    "does", "did", "not", "will", "would", "can", "could", "should", "have", "has", "had",
    "i", "we", "you", "they", "he", "she", "it", "its", "us", "me", "my", "our", "your",
    "their", "this", "that", "these", "those", "there", "then", "than",
    "i'd", "i'm", "i've", "i'll", "we're", "we've", "we'd", "we'll", "it's", "that's",
    "there's", "let's", "let", "don't", "doesn't", "didn't", "isn't", "aren't", "can't", "won't",
}

def is_technical(token):
    """An abbreviation or a name said letter by letter (MMoE, ESMM, SLO, DeepFM),
    or anything with digits: same rule as isTechnical in static/match.js."""
    return bool(re.search(r"[A-Z].*[A-Z]", token) or re.search(r"\d", token))


def drill_words(words, skip=()):
    """Of the words marked wrong in one try, those worth drilling on their own.
    Never small function words: in a sentence they are said in their weak form
    (a /ə/, the /ðə/), and on their own they come out as something else, the
    letter A for "a". Never the words in `skip` (abbreviations; see
    Store.not_drilled)."""
    out = []
    for w in words:
        w = (w or "").lower()
        if w and w not in out and w not in FUNCTION_WORDS and w not in skip:
            out.append(w)
    return out


ACHIEVEMENTS = {
    "first_pass": ("第一次达标", "第一句达标"),
    "first_100": ("满分", "第一次拿到 100 分"),
    "comeback": ("逆袭", "一句话从 40 分以下练到 90 分以上"),
    "smooth_10": ("渐入佳境", "10 句达到 ★★ 说顺"),
    "smooth_50": ("半个面试官", "50 句达到 ★★ 说顺"),
    "smooth_all": ("全部说顺", "所有句子都达到 ★★ 说顺"),
    "attempts_100": ("一百遍", "累计录音 100 次"),
    "streak_3": ("三天不断", "连续练习 3 天"),
    "streak_7": ("一周不断", "连续练习 7 天"),
    "streak_30": ("一个月不断", "连续练习 30 天"),
}
# section_clear:<n> is added per section: every sentence of that section said smoothly.


def _day(value):
    return value if isinstance(value, date) else date.fromisoformat(value)


class Store:
    def __init__(self, path, tz="America/Vancouver"):
        self.path = path
        self.tz = ZoneInfo(tz)
        path.parent.mkdir(parents=True, exist_ok=True)
        with self._conn() as conn:
            conn.executescript(SCHEMA)
            cols = {r["name"] for r in conn.execute("PRAGMA table_info(answer_attempts)")}
            if "reaction_s" not in cols:
                conn.execute("ALTER TABLE answer_attempts ADD COLUMN reaction_s REAL")
            # added later: CEFR scores given afterwards to an answer saved before scoring existed
            # (kept apart from the verdict, which drives the retest schedule)
            if "cefr" not in cols:
                conn.execute("ALTER TABLE answer_attempts ADD COLUMN cefr TEXT")
            cols = {r["name"] for r in conn.execute("PRAGMA table_info(assessments)")}
            if "cefr" not in cols:
                conn.execute("ALTER TABLE assessments ADD COLUMN cefr TEXT")
            # added later: the text the recogniser heard, for checking scores
            for table in ("attempts", "word_attempts"):
                cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
                if "heard" not in cols:
                    conn.execute(f"ALTER TABLE {table} ADD COLUMN heard TEXT")
            # added later: recall by card, and the AI judge's verdict
            cols = {r[1] for r in conn.execute("PRAGMA table_info(recall_attempts)")}
            for col, kind in (("card", "INTEGER"), ("meaning", "REAL"), ("expression", "REAL"), ("corrected", "TEXT")):
                if col not in cols:
                    conn.execute(f"ALTER TABLE recall_attempts ADD COLUMN {col} {kind}")

    def _conn(self):
        conn = sqlite3.connect(self.path)
        conn.row_factory = sqlite3.Row
        return conn

    def now(self):
        return datetime.now(self.tz)

    def today(self):
        return self.now().date()

    # ---------- recall (level 2) ----------

    def add_recall(self, item_id, hint, try_no, hits, total, matched, heard=None, pron=None, fluency=None,
                   card=0, meaning=None, expression=None, corrected=None):
        """One recall try; returns whether it passed (see recall_passed)."""
        now = self.now()
        passed = recall_passed(hint, try_no, matched)
        with self._conn() as conn:
            conn.execute(
                "INSERT INTO recall_attempts (item_id, created_at, day, hint, try_no, hits, total,"
                " matched, passed, heard, pron, fluency, card, meaning, expression, corrected)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (item_id, now.isoformat(timespec="seconds"), now.date().isoformat(), hint, try_no,
                 hits, total, int(bool(matched)), int(passed), heard, pron, fluency, card,
                 meaning, expression, corrected),
            )
        return passed

    def recall_stats(self):
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT item_id, day, passed, card FROM recall_attempts ORDER BY id").fetchall()
        return recall_from_rows(rows)

    # ---------- levels 3 and 4 ----------

    _ANSWER_FIELDS = ("kind", "ref", "try_no", "hint", "listens", "text_shown", "answer_s", "speech_s",
                      "pauses", "long_pauses", "longest_pause_s", "words", "completed", "transcript",
                      "filename", "mime", "points", "content_ok", "verdict", "passed", "judge_ms", "reaction_s")

    def add_answer(self, **fields):
        now = self.now()
        cols = [f for f in self._ANSWER_FIELDS if f in fields]
        with self._conn() as conn:
            cur = conn.execute(
                f"INSERT INTO answer_attempts (created_at, day, {', '.join(cols)}) "
                f"VALUES (?, ?, {', '.join('?' for _ in cols)})",
                (now.isoformat(timespec="seconds"), now.date().isoformat(), *[fields[c] for c in cols]))
            return cur.lastrowid

    def answer_rows(self, kind=None):
        with self._conn() as conn:
            q = "SELECT * FROM answer_attempts" + (" WHERE kind = ?" if kind else "") + " ORDER BY id"
            return [dict(r) for r in conn.execute(q, (kind,) if kind else ())]

    def answer_stats(self, kind):
        return answer_from_rows(self.answer_rows(kind))

    # ---------- attempts ----------

    def add_attempt(self, item_id, engine, score, accuracy=None, fluency=None,
                    completeness=None, prosody=None, problem_words=(), heard=None):
        now = self.now()
        words = sorted({w.lower() for w in problem_words if w})
        with self._conn() as conn:
            conn.execute(
                "INSERT INTO attempts (item_id, created_at, day, engine, score, accuracy,"
                " fluency, completeness, prosody, problem_words, heard)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (item_id, now.isoformat(timespec="seconds"), now.date().isoformat(), engine,
                 score, accuracy, fluency, completeness, prosody, json.dumps(words), heard),
            )

    def item_stats(self, pass_score):
        """Per item: attempts, scores, the days it passed, first and last attempt."""
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT item_id, created_at, day, score FROM attempts ORDER BY id"
            ).fetchall()
        return stats_from_rows(rows, pass_score)

    def attempt_count(self):
        with self._conn() as conn:
            (n,) = conn.execute("SELECT COUNT(*) FROM attempts").fetchone()
        return n

    # words never drilled on their own: the content's abbreviations (set by the app)
    not_drilled = frozenset()

    def problem_words(self, limit=30):
        """Words marked wrong in sentences since they were last drilled clean.

        Small function words are left out (see drill_words), and so are
        abbreviations, which are said letter by letter: nothing to drill.
        """
        with self._conn() as conn:
            cleared = dict(conn.execute(
                "SELECT word, MAX(created_at) FROM word_attempts WHERE cleared = 1 GROUP BY word"
            ).fetchall())
            counts = Counter()
            for created_at, words in conn.execute("SELECT created_at, problem_words FROM attempts"):
                for w in json.loads(words):
                    if w in FUNCTION_WORDS or w in self.not_drilled:
                        continue
                    if w in cleared and created_at <= cleared[w]:
                        continue
                    counts[w] += 1
        return counts.most_common(limit)

    def word_states(self, today, limit=60, cleared_days=14):
        """Problem words split for the progress page:
        due      - to practise now (never drilled, or its rest is over)
        resting  - drilled without passing; back after 1, 2, 4, then 7 days
        cleared  - passed in a drill in the last `cleared_days` days and not
                   missed in a sentence since
        """
        today = _day(today)
        counts = dict(self.problem_words(limit))
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT word, created_at, day, cleared FROM word_attempts ORDER BY id"
            ).fetchall()
        last_clear, tries = {}, {}
        for word, created_at, day, cleared in rows:
            if cleared:
                last_clear[word] = (created_at, day)
                tries.pop(word, None)            # tries before a clear no longer count
            else:
                tries.setdefault(word, set()).add(day)
        due, resting = [], []
        for word, count in counts.items():
            days = tries.get(word)
            if not days:
                due.append({"word": word, "count": count})
                continue
            nxt = max(_day(d) for d in days) + timedelta(days=weak_wait(len(days)))
            if today >= nxt:
                due.append({"word": word, "count": count})
            else:
                resting.append({"word": word, "count": count, "next_day": nxt.isoformat()})
        since = (today - timedelta(days=cleared_days)).isoformat()
        cleared = [{"word": w, "day": d} for w, (_, d) in last_clear.items()
                   if w not in counts and d >= since]
        cleared.sort(key=lambda x: x["day"], reverse=True)
        return {"due": due, "resting": resting, "cleared": cleared}

    def add_word_attempt(self, word, score, cleared, heard=None):
        now = self.now()
        with self._conn() as conn:
            conn.execute(
                "INSERT INTO word_attempts (word, created_at, day, score, cleared, heard)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (word, now.isoformat(timespec="seconds"), now.date().isoformat(), score,
                 int(cleared), heard),
            )

    def daily_scores(self, since):
        """day (iso) → (attempts, average score) from `since` on."""
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT day, COUNT(*), AVG(score) FROM attempts WHERE day >= ? GROUP BY day",
                (since,),
            ).fetchall()
        return {d: (n, avg) for d, n, avg in rows}

    def today_count(self):
        with self._conn() as conn:
            (n,) = conn.execute(
                "SELECT COUNT(*) FROM attempts WHERE day = ?", (self.today().isoformat(),)
            ).fetchone()
        return n

    # ---------- monthly assessment ----------

    _ASSESS_FIELDS = ("run", "question_set", "question", "filename", "mime", "answer_s", "speech_s",
                      "pauses", "long_pauses", "longest_pause_s", "words", "transcript", "listens", "text_shown", "cefr")

    def add_assessment(self, **fields):
        now = self.now()
        cols = [f for f in self._ASSESS_FIELDS if f in fields]
        with self._conn() as conn:
            cur = conn.execute(
                f"INSERT INTO assessments (created_at, day, {', '.join(cols)}) "
                f"VALUES (?, ?, {', '.join('?' for _ in cols)})",
                (now.isoformat(timespec="seconds"), now.date().isoformat(), *[fields[c] for c in cols]))
            return cur.lastrowid

    def set_cefr(self, source, row_id, cefr):
        """Store CEFR scores given afterwards: source is "answer" or "assessment"."""
        table = {"answer": "answer_attempts", "assessment": "assessments"}[source]
        with self._conn() as conn:
            conn.execute(f"UPDATE {table} SET cefr = ? WHERE id = ?", (json.dumps(cefr), row_id))

    def reading_scores(self, n=30):
        """The last Azure pronunciation scores of read-aloud sentences, newest first."""
        with self._conn() as conn:
            return [dict(r) for r in conn.execute(
                "SELECT day, score, accuracy, fluency, prosody FROM attempts WHERE engine = 'azure' "
                "AND accuracy IS NOT NULL ORDER BY id DESC LIMIT ?", (n,))]

    def assessments(self):
        """Every answer, oldest first."""
        with self._conn() as conn:
            conn.row_factory = sqlite3.Row
            return [dict(r) for r in conn.execute("SELECT * FROM assessments ORDER BY id")]

    # ---------- time in use ----------

    def add_heartbeat(self, ago_s=0.0, speech_ms=0):
        """The page was in use `ago_s` seconds ago; `speech_ms` spoken since its last beat."""
        when = self.now() - timedelta(seconds=ago_s)
        with self._conn() as conn:
            conn.execute("INSERT INTO activity (ts, day, speech_ms) VALUES (?, ?, ?)",
                         (when.timestamp(), when.date().isoformat(), int(speech_ms)))

    def usage(self, since, idle_s):
        """Per day from `since` (iso): seconds in use and seconds spoken.

        Time in use is the sum of the gaps between consecutive heartbeats of a
        day, counting only gaps of at most `idle_s`: a longer gap means nobody
        was there, and none of it counts. Several tabs or devices only add
        heartbeats, so time is not counted twice."""
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT day, ts, speech_ms FROM activity WHERE day >= ? ORDER BY ts", (since,)
            ).fetchall()
        out, last = {}, {}
        for day, ts, speech in rows:
            u = out.setdefault(day, {"active_s": 0.0, "speech_s": 0.0})
            if day in last and 0 < ts - last[day] <= idle_s:
                u["active_s"] += ts - last[day]
            last[day] = ts
            u["speech_s"] += speech / 1000
        # speaking is always time in use, even where a beat was lost
        return {d: {"active_s": round(max(u["active_s"], u["speech_s"])), "speech_s": round(u["speech_s"])}
                for d, u in out.items()}

    def usage_today(self, idle_s):
        day = self.today().isoformat()
        return self.usage(day, idle_s).get(day, {"active_s": 0, "speech_s": 0})

    # ---------- days & streak ----------

    def mark_day_done(self):
        now = self.now()
        with self._conn() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO days_done (day, done_at) VALUES (?, ?)",
                (now.date().isoformat(), now.isoformat(timespec="seconds")),
            )

    def done_days(self):
        with self._conn() as conn:
            return {_day(r[0]) for r in conn.execute("SELECT day FROM days_done")}

    # ---------- achievements ----------

    def achievements(self):
        with self._conn() as conn:
            return {r["key"]: dict(r) for r in conn.execute("SELECT * FROM achievements")}

    def unlock(self, keys):
        """Record achievements; return the keys that were newly unlocked."""
        if not keys:
            return []
        have = self.achievements()
        new = [k for k in keys if k not in have]
        now = self.now().isoformat(timespec="seconds")
        with self._conn() as conn:
            conn.executemany(
                "INSERT OR IGNORE INTO achievements (key, unlocked_at) VALUES (?, ?)",
                [(k, now) for k in new],
            )
        return new

    # ---------- Listen & Repeat ----------

    _LISTEN_FIELDS = ("session", "item_id", "attempt_no", "level", "topic", "reference", "plays", "replays",
                      "first_play_at", "last_play_at", "to_record_s", "record_s", "transcript", "stt",
                      "word_accuracy", "coverage", "correct", "substitutions", "omissions", "insertions",
                      "uncertain", "pron", "result", "pa", "filename", "mime")

    def add_listening_session(self, sid, level, topic, items):
        now = self.now()
        with self._conn() as conn:
            conn.execute(
                "INSERT INTO listening_sessions (id, created_at, day, level, topic, items) VALUES (?, ?, ?, ?, ?, ?)",
                (sid, now.isoformat(timespec="seconds"), now.date().isoformat(), level, topic, json.dumps(items)))

    def listening_session(self, sid):
        with self._conn() as conn:
            r = conn.execute("SELECT * FROM listening_sessions WHERE id = ?", (sid,)).fetchone()
        if not r:
            return None
        out = dict(r)
        out["items"] = json.loads(out["items"])
        return out

    def add_listening_attempt(self, **fields):
        """Insert one attempt; its number is worked out here (1 for the first in the session)."""
        now = self.now()
        with self._conn() as conn:
            n = conn.execute("SELECT COUNT(*) FROM listening_attempts WHERE session = ? AND item_id = ?",
                             (fields["session"], fields["item_id"])).fetchone()[0]
            fields = {**fields, "attempt_no": n + 1}
            cols = [f for f in self._LISTEN_FIELDS if f in fields]
            cur = conn.execute(
                f"INSERT INTO listening_attempts (created_at, day, {', '.join(cols)}) "
                f"VALUES (?, ?, {', '.join('?' for _ in cols)})",
                (now.isoformat(timespec="seconds"), now.date().isoformat(), *[fields[c] for c in cols]))
            return cur.lastrowid, n + 1

    def listening_attempts(self, session=None, item_id=None):
        q, args = "SELECT * FROM listening_attempts", []
        where = []
        if session:
            where.append("session = ?"); args.append(session)
        if item_id:
            where.append("item_id = ?"); args.append(item_id)
        if where:
            q += " WHERE " + " AND ".join(where)
        with self._conn() as conn:
            rows = [dict(r) for r in conn.execute(q + " ORDER BY id", args)]
        for r in rows:
            r["result"] = json.loads(r["result"]) if r["result"] else None
        return rows

    def listening_attempt(self, attempt_id):
        with self._conn() as conn:
            r = conn.execute("SELECT * FROM listening_attempts WHERE id = ?", (attempt_id,)).fetchone()
        return dict(r) if r else None

    def listening_sessions(self, limit=10):
        """The latest sessions that have at least one attempt, newest first."""
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT s.* FROM listening_sessions s WHERE EXISTS "
                "(SELECT 1 FROM listening_attempts a WHERE a.session = s.id) "
                "ORDER BY s.created_at DESC, s.rowid DESC LIMIT ?", (limit,)).fetchall()
        return [dict(r) for r in rows]

    def listening_history(self):
        """Per sentence: the day and first-submission accuracy of its latest session."""
        out = {}
        with self._conn() as conn:
            for r in conn.execute("SELECT item_id, day, word_accuracy FROM listening_attempts "
                                  "WHERE attempt_no = 1 ORDER BY id"):
                out[r["item_id"]] = {"last_day": r["day"], "last_accuracy": r["word_accuracy"]}
        return out

    # ---------- translations ----------

    def translation(self, text):
        with self._conn() as conn:
            row = conn.execute("SELECT zh FROM translations WHERE text = ?", (text,)).fetchone()
        return row[0] if row else None

    def save_translation(self, text, zh, model):
        with self._conn() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO translations (text, zh, model, created_at) VALUES (?, ?, ?, ?)",
                (text, zh, model, self.now().isoformat(timespec="seconds")),
            )

    # ---------- pronunciations (words the dictionary does not have) ----------

    def pronunciation(self, word):
        with self._conn() as conn:
            row = conn.execute("SELECT ipa FROM pronunciations WHERE word = ?", (word,)).fetchone()
        return row[0] if row else None

    def save_pronunciation(self, word, ipa, model):
        with self._conn() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO pronunciations (word, ipa, model, created_at) VALUES (?, ?, ?, ?)",
                (word, ipa, model, self.now().isoformat(timespec="seconds")),
            )

    # ---------- recordings ----------

    def recordings(self):
        with self._conn() as conn:
            out = {}
            for r in conn.execute("SELECT * FROM recordings"):
                out.setdefault(r["item_id"], {})[r["kind"]] = dict(r)
            return out

    def recording(self, item_id, kind):
        with self._conn() as conn:
            r = conn.execute("SELECT * FROM recordings WHERE item_id = ? AND kind = ?",
                             (item_id, kind)).fetchone()
        return dict(r) if r else None

    def save_recording(self, item_id, kind, filename, mime, score):
        with self._conn() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO recordings (item_id, kind, filename, mime, day, score)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (item_id, kind, filename, mime, self.today().isoformat(), score),
            )


def stats_from_rows(rows, pass_score):
    stats = {}
    for r in rows:
        s = stats.setdefault(r["item_id"], {
            "attempts": 0, "best": 0.0, "last": None, "last_at": None,
            "first_day": r["day"], "first_score": r["score"],
            "days": set(), "good_days": set(), "low": 100.0, "comeback": False,
        })
        s["attempts"] += 1
        s["best"] = max(s["best"], r["score"])
        s["last"] = r["score"]
        s["last_at"] = r["created_at"]
        s["days"].add(r["day"])
        if r["score"] >= pass_score:
            s["good_days"].add(r["day"])
        if r["score"] >= 90 and s["low"] <= 40:
            s["comeback"] = True
        s["low"] = min(s["low"], r["score"])
    return stats


# ---------- stages & scheduling (pure functions) ----------

def item_stage(stat):
    """0 new, 1 read once (passed on one day), 2 said smoothly (passed on two days)."""
    if not stat or not stat["good_days"]:
        return 0
    return 1 if len(stat["good_days"]) == 1 else 2


def review_interval(good_days):
    return REVIEW_INTERVALS.get(good_days, REVIEW_INTERVAL_MAX)


def item_schedule(stat, today):
    """Stage plus what happens next for one item."""
    today = _day(today)
    stage = item_stage(stat)
    out = {
        "stage": stage,
        "good_days": len(stat["good_days"]) if stat else 0,
        "attempted_today": bool(stat) and today.isoformat() in stat["days"],
        "passed_today": bool(stat) and today.isoformat() in stat["good_days"],
        "next_due": None,
        "due": False,
    }
    if stage == 0:
        return out
    last_good = max(_day(d) for d in stat["good_days"])
    wait = 1 if stage == 1 else review_interval(out["good_days"])
    nxt = last_good + timedelta(days=wait)
    out["next_due"] = nxt.isoformat()
    out["due"] = today >= nxt
    return out


def extra_round(items, stats, today, size=10):
    """A round to practise more once today's work is done, picked for the user.

    First sentences read once on an earlier day and not yet passed today: a pass
    now makes them "said smoothly". Then sentences tried but never passed. Then
    the rest of what has been learnt, lowest last score first. Within each,
    sentences not yet tried today come first, so pressing it again moves on
    through the list instead of repeating the same ones."""
    today = _day(today)
    iso = today.isoformat()
    picked = []
    for item in items:
        s = stats.get(item["id"])
        if not s:
            continue                          # new sentences come through today's rounds
        sched = item_schedule(s, today)
        if sched["stage"] == 1 and iso not in s["good_days"]:
            tier, kind = 0, "upgrade"
        elif sched["stage"] == 0:
            tier, kind = 1, "weak"
        else:
            tier, kind = 2, "polish"
        picked.append(((tier, iso in s["days"], s["last"] if s["last"] is not None else 0), item, kind))
    picked.sort(key=lambda p: p[0])
    queue = [{"id": item["id"], "kind": kind} for _, item, kind in picked[:size]]
    counts = {k: sum(1 for q in queue if q["kind"] == k) for k in ("upgrade", "weak", "polish")}
    return {"queue": queue, "counts": counts}


def new_order(items):
    """Order new sentences are introduced: top 25, then high priority, then the rest."""
    def rank(pair):
        idx, item = pair
        tier = 0 if item.get("top25") else (1 if item.get("priority") == "high" else 2)
        return (tier, idx)
    return [item for _, item in sorted(enumerate(items), key=rank)]


# Days to wait before a never-passed sentence comes back, by days it was missed.
WEAK_WAITS = {1: 1, 2: 2, 3: 4}
WEAK_WAIT_MAX = 7
STUCK_DAYS = 3      # missed on this many days: listed as stuck


def weak_wait(fail_days):
    return WEAK_WAITS.get(fail_days, WEAK_WAIT_MAX)


def weak_next_day(stat):
    """When a sentence tried but never passed comes back: the more days it
    was missed, the longer it rests, so a sentence that keeps failing does
    not come up every day."""
    last = max(_day(d) for d in stat["days"])
    return last + timedelta(days=weak_wait(len(stat["days"])))


def weak_due(stat, today):
    return _day(today) >= weak_next_day(stat)


def stuck_items(items, stats):
    """Sentences never passed after trying on STUCK_DAYS or more days."""
    out = []
    for item in items:
        s = stats.get(item["id"])
        if s and not s["good_days"] and len(s["days"]) >= STUCK_DAYS:
            out.append({"id": item["id"], "section": item["section"], "expression": item.get("expression", ""),
                        "example": item.get("example", ""), "fail_days": len(s["days"]),
                        "best": round(s["best"]), "next_day": weak_next_day(s).isoformat()})
    out.sort(key=lambda x: (-x["fail_days"], x["best"]))
    return out


def _interleave(a, b):
    """Alternate a and b, starting with a; whatever is left over goes last."""
    out = []
    for i in range(max(len(a), len(b))):
        out += a[i:i + 1] + b[i:i + 1]
    return out


def build_session(items, stats, today, new_per_day=8, size=10, extra_new=0, max_weak=2):
    """One short round of today's practice.

    About half the round is new sentences when there are any (more when few
    reviews are due), the rest due reviews; sentences tried before but not
    passed take at most `max_weak` places, more only to fill a round that
    would otherwise be short. New sentences and reviews alternate.
    Second-day checks (stage 1) come before older reviews.

    Anything already tried today is left out, so the next round picks up
    where this one ended.
    """
    today = _day(today)
    iso = today.isoformat()
    reviews, weak, fresh = [], [], []
    introduced_today = 0
    for item in items:
        s = stats.get(item["id"])
        if s and s["first_day"] == iso:
            introduced_today += 1
        if s and iso in s["days"]:
            continue
        sched = item_schedule(s, today)
        if not s:
            fresh.append(item)
        elif sched["stage"] == 0:
            if weak_due(s, today):
                weak.append((s["last_at"], item))
        elif sched["due"]:
            reviews.append(((sched["stage"], max(s["good_days"])), item))
    reviews.sort(key=lambda p: p[0])
    weak.sort(key=lambda p: p[0])
    new_items = new_order(fresh)[:max(0, new_per_day + extra_new - introduced_today)]

    n_weak = min(len(weak), max_weak, size)
    room = size - n_weak
    n_new = min(len(new_items), max((room + 1) // 2, room - len(reviews)))
    n_rev = min(len(reviews), room - n_new)
    n_weak = min(len(weak), size - n_new - n_rev)          # fill a short round
    rev_q = [{"id": i["id"], "kind": "review"} for _, i in reviews[:n_rev]]
    new_q = [{"id": i["id"], "kind": "new"} for i in new_items[:n_new]]
    mixed = _interleave(new_q, rev_q) if n_new >= n_rev else _interleave(rev_q, new_q)
    queue = mixed + [{"id": i["id"], "kind": "weak"} for _, i in weak[:n_weak]]
    return {
        "queue": queue,
        "counts": {"review": n_rev, "new": n_new, "weak": n_weak},
        "new_left": len(fresh) - n_new,
        "new_today_left": len(new_items) - n_new,
        "reviews_left": len(reviews) - n_rev,
        "weak_left": len(weak) - n_weak,
    }


# ---------- units and recall (see docs/UNITS.md) ----------
#
# A sentence is recalled in cards (units.cards_of): one per phrase for a long
# sentence. A card is keyed (item_id, k). Tries saved before sentences were split
# have no card number and stand for the whole sentence.

def recall_passed(hint, try_no, matched):
    """A pass: the meaning came across (or, without the AI judge, every phrase was said),
    on the first try, without looking at the answer."""
    return bool(matched) and try_no == 1 and hint <= 2


def recall_from_rows(rows):
    """{(item_id, card): {"passed", "days", "last_day"}}; card None for old whole-sentence tries."""
    out = {}
    for r in rows:
        card = r["card"] if "card" in r.keys() else None
        s = out.setdefault((r["item_id"], card), {"passed": False, "days": set(), "last_day": None})
        s["days"].add(r["day"])
        s["last_day"] = r["day"]
        if r["passed"]:
            s["passed"] = True
    return out


class Recall:
    """Recall state by card, with the sentence-level view on top."""

    def __init__(self, rows_or_map, ncards):
        self.by = rows_or_map if isinstance(rows_or_map, dict) else recall_from_rows(rows_or_map)
        self.ncards = ncards

    def cards(self, item_id):
        return [(item_id, k) for k in range(self.ncards.get(item_id, 1))]

    def card_passed(self, key):
        whole = self.by.get((key[0], None))
        return bool((self.by.get(key) or {}).get("passed") or (whole and whole["passed"]))

    def days(self, key):
        return (self.by.get(key) or {}).get("days", set()) | (self.by.get((key[0], None)) or {}).get("days", set())

    def last_day(self, key):
        return max(filter(None, [(self.by.get(key) or {}).get("last_day"),
                                 (self.by.get((key[0], None)) or {}).get("last_day")]), default=None)

    def item_passed(self, item_id):
        return all(self.card_passed(c) for c in self.cards(item_id))


def unit_progress(unit, stats, recall):
    """Where a unit stands: level 1 while a sentence has never been read to the pass mark,
    level 2 while one has not been recalled (every card), then 3 (the next delivery's level)."""
    ids = unit["items"]
    unread = sum(1 for i in ids if item_stage(stats.get(i)) == 0)
    passed = sum(1 for i in ids if recall.item_passed(i))
    level = 1 if unread else 2 if passed < len(ids) else 3
    return {"id": unit["id"], "number": unit["number"], "title": unit["title"], "kind": unit["kind"],
            "level": level, "recalled": passed, "unread": unread, "total": len(ids)}


def _recall_ready(stat, today_iso):
    """Read to the pass mark on an earlier day: recalling it right after reading would prove nothing."""
    return item_stage(stat) >= 1 and today_iso not in stat["days"]


def plan_next(units, stats, recall, today, review_max=5, interaction_n=3, unit_n=8):
    """What one press of "继续" holds, in order (counts are cards):

    1. cards tried from memory on an earlier day and not passed yet (待复习)
    2. a few interaction expressions: those ready to recall, else new ones to read
    3. the current unit: its next cards not passed and not tried today, in order;
       a sentence never read to the pass mark is read first (kind "new", whole sentence)
    """
    today = _day(today)
    iso = today.isoformat()
    queue, used = [], set()

    def add(key, kind, part):
        queue.append({"id": key[0], "card": key[1], "kind": kind, "part": part})
        used.add(key)

    def open_cards(i):
        return [c for c in recall.cards(i) if c not in used and not recall.card_passed(c)
                and iso not in recall.days(c)]

    # 1. review: oldest try first
    review = [c for u in units for i in u["items"] for c in recall.cards(i)
              if not recall.card_passed(c) and iso not in recall.days(c)
              and any(d < iso for d in recall.days(c))]
    review.sort(key=recall.last_day)
    for c in review[:review_max]:
        add(c, "recall", "review")

    # 2. interaction expressions
    inter = next((u for u in units if u["kind"] == "interaction"), None)
    if inter:
        n = 0
        for i in inter["items"]:
            if _recall_ready(stats.get(i), iso):
                for c in open_cards(i):
                    if n < interaction_n:
                        add(c, "recall", "interaction"); n += 1
        for i in inter["items"]:
            s = stats.get(i)
            if n < interaction_n and item_stage(s) == 0 and not (s and iso in s["days"]):
                add((i, None), "new", "interaction"); n += 1

    # 3. the current unit: the first one with a card still to do today
    current = None
    for u in units:
        if u["kind"] == "interaction":
            continue
        todo = []
        for i in u["items"]:
            s = stats.get(i)
            if item_stage(s) == 0:
                if not (s and iso in s["days"]) and (i, None) not in used:
                    todo.append(((i, None), "new"))
            elif _recall_ready(s, iso):
                todo.extend((c, "recall") for c in open_cards(i))
        if todo:
            current = u
            for c, kind in todo[:unit_n]:
                add(c, kind, "unit")
            break

    counts = {p: sum(1 for q in queue if q["part"] == p) for p in ("review", "interaction", "unit")}
    return {
        "queue": queue,
        "counts": counts,
        "unit": unit_progress(current, stats, recall) if current else None,
        "units": [unit_progress(u, stats, recall) for u in units],
    }


def streak(done, today, grace_every=7):
    """Consecutive done days ending today (or yesterday, if today is not done yet).

    One missed day in any 7 is forgiven; two misses in a row end the streak.
    """
    today = _day(today)
    d = today if today in done else today - timedelta(days=1)
    count, last_forgiven = 0, None
    while True:
        if d in done:
            count += 1
        elif (d - timedelta(days=1)) in done and \
                (last_forgiven is None or (last_forgiven - d).days >= grace_every):
            last_forgiven = d
        else:
            break
        d -= timedelta(days=1)
    return count


def check_achievements(items, stats, attempt_count, streak_days):
    """Every achievement key whose condition currently holds."""
    keys = set()
    if any(s["good_days"] for s in stats.values()):
        keys.add("first_pass")
    if any(s["best"] >= 100 for s in stats.values()):
        keys.add("first_100")
    if any(s["comeback"] for s in stats.values()):
        keys.add("comeback")
    smooth = sum(1 for i in items if item_stage(stats.get(i["id"])) >= 2)
    if smooth >= 10:
        keys.add("smooth_10")
    if smooth >= 50:
        keys.add("smooth_50")
    if items and smooth == len(items):
        keys.add("smooth_all")
    if attempt_count >= 100:
        keys.add("attempts_100")
    for n in (3, 7, 30):
        if streak_days >= n:
            keys.add(f"streak_{n}")
    sections = {}
    for i in items:
        sections.setdefault(i["section"], []).append(item_stage(stats.get(i["id"])) >= 2)
    for number, flags in sections.items():
        if all(flags):
            keys.add(f"section_clear:{number}")
    return keys


def achievement_info(key, sections=()):
    if key.startswith("section_clear:"):
        n = int(key.split(":")[1])
        title = next((s["title"].split(" — ")[0] for s in sections if s["number"] == n), "")
        return {"key": key, "title": f"第 {n} 节通关",
                "desc": f"「{title}」全部说顺" if title else "这一节全部说顺"}
    title, desc = ACHIEVEMENTS.get(key, (key, ""))
    return {"key": key, "title": title, "desc": desc}


def trend(stats, daily, today, days=30, usage=None):
    """Last `days` days: sentences said smoothly so far (stage 2 reached on or
    before that day), the day's attempts and average score, and time in use.
    `daily` maps day (iso) → (attempts, average score); `usage` day → Store.usage()."""
    today = _day(today)
    reached = sorted(sorted(s["good_days"])[1] for s in stats.values() if len(s["good_days"]) >= 2)
    out, k = [], 0
    first = today - timedelta(days=days - 1)
    k = sum(1 for d in reached if _day(d) < first)
    for i in range(days):
        d = first + timedelta(days=i)
        iso = d.isoformat()
        while k < len(reached) and reached[k] <= iso:
            k += 1
        n, avg = daily.get(iso, (0, None))
        u = (usage or {}).get(iso, {})
        out.append({"day": iso, "smooth": k, "attempts": n, "avg": round(avg) if avg is not None else None,
                    "active_s": u.get("active_s", 0), "speech_s": u.get("speech_s", 0)})
    return out


# ---------- levels 3 and 4 (see docs/UNITS.md, part 3) ----------

def answer_from_rows(rows):
    """{ref: {"passed", "days", "last_day", "tries"}} of one kind. A try that could not
    be judged (passed NULL) counts as practice: it is not a fail, so it does not make
    the card due for review on its own."""
    out = {}
    for r in rows:
        s = out.setdefault(r["ref"], {"passed": False, "days": set(), "judged_days": set(), "last_day": None, "tries": 0})
        s["days"].add(r["day"])
        s["tries"] += 1
        s["last_day"] = r["day"]
        if r["passed"] is not None:
            s["judged_days"].add(r["day"])
        if r["passed"]:
            s["passed"] = True
    return out


def answer_passed(try_no, hint, judged_ok, speech_s, min_speech_s):
    """A pass: the first try, nothing looked at, long enough, and the content judged good."""
    return bool(judged_ok) and try_no == 1 and not hint and (speech_s or 0) >= min_speech_s


def plan_talk(cards, stats, today, n=2):
    """The slide cards for one press of "继续": not passed and not tried today; those
    tried and judged on an earlier day first (oldest first), then new ones in deck order."""
    iso = _day(today).isoformat()
    open_ = [c for c in cards if not (stats.get(c["id"]) or {}).get("passed")
             and iso not in (stats.get(c["id"]) or {}).get("days", set())]
    review = [c for c in open_ if any(d < iso for d in (stats.get(c["id"]) or {}).get("judged_days", set()))]
    review.sort(key=lambda c: stats[c["id"]]["last_day"])
    rest = [c for c in open_ if c not in review]
    picked = [(c, "review") for c in review[:n]]
    picked += [(c, "new") for c in rest[: n - len(picked)]]
    return picked


def talk_progress(cards, stats):
    ids = {c["id"] for c in cards}
    return {"passed": sum(1 for i in ids if (stats.get(i) or {}).get("passed")),
            "tried": sum(1 for i in ids if i in stats), "total": len(ids)}


# ---------- level 4 as a single-question loop (docs/UNITS.md, part 4) ----------

RETEST_DAYS = (3, 14)      # the first retest 3 days after practising, the second 2 weeks after that


def _verdict(row):
    try:
        return json.loads(row["verdict"]) if row.get("verdict") else None
    except (TypeError, ValueError):
        return None


def answer_schedule(rows, today):
    """{ref: {...}} for level 4 (section 35). The first judged answer of a day counts:
    the first one ever starts the question (stage 1, retest in 3 days); a later one is a
    retest, good when the content is right and the marks from before are now right
    (stage 2, retest in 2 weeks; then learned). A retest that is not good starts over
    at stage 1. A try that could not be judged is practice and moves nothing."""
    iso = _day(today).isoformat()
    out = {}
    for r in rows:
        s = out.setdefault(r["ref"], {"stage": 0, "due": None, "learned": False, "days": set(), "last_ok": None,
                                      "marks": [], "marks_day": None, "speech_s": None, "tries": 0})
        s["days"].add(r["day"])
        s["tries"] += 1
        v = _verdict(r)
        if r["try_no"] != 1 or v is None or r["day"] == s["marks_day"]:
            continue
        if s["stage"] == 0:
            ok = None
            s["stage"] = 1
        else:
            ok = bool(v.get("content_ok")) and all(v.get("fixed") or [])
            s["stage"] = s["stage"] + 1 if ok else 1
        s["last_ok"] = ok
        s["learned"] = s["stage"] > len(RETEST_DAYS)
        s["due"] = None if s["learned"] else (
            _day(r["day"]) + timedelta(days=RETEST_DAYS[s["stage"] - 1])).isoformat()
        s["marks"] = [{"said": m.get("said", ""), "better": m["better"]} for m in v.get("suggestions") or [] if m.get("better")]
        s["marks_day"] = r["day"]
        s["speech_s"] = r.get("speech_s")
    for s in out.values():
        s["tried_today"] = iso in s["days"]
    return out


def plan_answers(questions, sched, today, n=3):
    """The level 4 questions offered by one press of "继续" (section 32): retests that
    are due first (those not good last time before the rest, oldest first), then new
    questions, system design and behavioural taking turns. The page answers the first
    and moves to the next only when one is skipped."""
    iso = _day(today).isoformat()
    due = [q for q in questions if (s := sched.get(q["id"])) and s["stage"] and not s["learned"]
           and not s["tried_today"] and s["due"] <= iso]
    due.sort(key=lambda q: (sched[q["id"]]["last_ok"] is not False, sched[q["id"]]["due"]))
    fresh = [q for q in questions if not (sched.get(q["id"]) or {}).get("stage")
             and not (sched.get(q["id"]) or {}).get("tried_today")]
    kinds = {}
    for q in fresh:
        kinds.setdefault(q["kind"], []).append(q)
    started = {k: sum(1 for q in questions if q["kind"] == k and (sched.get(q["id"]) or {}).get("stage"))
               for k in kinds}
    order = sorted(kinds, key=lambda k: (started[k], k))
    new = []
    while any(kinds.values()):
        for k in order:
            if kinds[k]:
                new.append(kinds[k].pop(0))
    picked = [(q, "retest") for q in due[:n]]
    picked += [(q, "new") for q in new[: n - len(picked)]]
    return picked


def answer_progress(questions, sched):
    ids = {q["id"] for q in questions}
    started = [i for i in ids if (sched.get(i) or {}).get("stage")]
    return {"learned": sum(1 for i in started if sched[i]["learned"]), "started": len(started), "total": len(ids)}


def answer_marks(rows, ref, today, redo):
    """The marks to check in a new answer to `ref`: for the second answer right after the
    feedback, those of today's first answer; for a first answer on a later day (a retest),
    those of the last first answer before today. [] when there are none."""
    iso = _day(today).isoformat()
    for r in reversed(rows):
        if r["ref"] != ref or r["try_no"] != 1:
            continue
        if (r["day"] == iso) != redo:
            continue
        v = _verdict(r)
        if v is None:
            continue
        return ([{"said": m.get("said", ""), "better": m["better"]} for m in v.get("suggestions") or [] if m.get("better")],
                r.get("speech_s"))
    return [], None


def plan_quick_groups(groups, rows, today):
    """Pick one four-question Part 1 topic; retests are scheduled for the whole group."""
    iso = _day(today).isoformat()
    states = quick_states(groups, rows, today)
    due = [g for g in groups if (s := states[g["id"]])["stage"] and not s["learned"]
           and not s["tried_today"] and s["due"] and s["due"] <= iso]
    due.sort(key=lambda g: (not states[g["id"]]["failed"], states[g["id"]]["due"]))
    fresh = [g for g in groups if not states[g["id"]]["stage"] and not states[g["id"]]["tried_today"]]
    chosen = (due or fresh)
    if not chosen:
        return []
    g = chosen[0]
    part = "retest" if states[g["id"]]["stage"] else "new"
    return [{**q, "part": part, "stage": states[g["id"]]["stage"]} for q in g["questions"]]


def quick_states(groups, rows, today):
    """{group id: {"stage", "due", "tried_today", "learned", "failed"}} for Part 1."""
    iso = _day(today).isoformat()
    attempts = {}
    for r in rows:
        attempts.setdefault(r["ref"], []).append(r)
    states = {}
    for group in groups:
        ids = {q["id"] for q in group["questions"]}
        dates = sorted({r["day"] for qid in ids for r in attempts.get(qid, [])
                        if r["try_no"] == 1 and r.get("verdict")})
        state = {"stage": 0, "due": None, "tried_today": False, "learned": False, "failed": False}
        for index, day in enumerate(dates):
            by_id = {}
            for qid in ids:
                for r in attempts.get(qid, []):
                    if r["day"] == day and r["try_no"] == 1 and r.get("verdict"):
                        by_id[qid] = r
            if len(by_id) != len(ids):
                continue
            verdicts = [_verdict(r) or {} for r in by_id.values()]
            success = all(v.get("content_ok") and all(v.get("fixed", [])) for v in verdicts)
            if state["stage"] == 0:
                state["stage"] = 1
                state["failed"] = not success
            else:
                state["stage"] = state["stage"] + 1 if success else 1
                state["failed"] = not success
            state["learned"] = state["stage"] > 2
            state["due"] = None if state["learned"] else (
                _day(day) + timedelta(days=3 if state["stage"] == 1 else 14)).isoformat()
        state["tried_today"] = any(r["day"] == iso for qid in ids for r in attempts.get(qid, []))
        states[group["id"]] = state
    return states


def quick_progress(groups, rows, today):
    states = quick_states(groups, rows, today)
    return {"learned": sum(1 for s in states.values() if s["learned"]),
            "started": sum(1 for s in states.values() if s["stage"]), "total": len(groups)}


def answer_overview(questions, sched, today):
    """Part 2 per kind of question (docs/UNITS.md, section 46): learned, practised,
    due for a retest, and how many there are."""
    iso = _day(today).isoformat()
    out = {}
    for q in questions:
        k = out.setdefault(q["kind"], {"learned": 0, "started": 0, "due": 0, "total": 0})
        k["total"] += 1
        s = sched.get(q["id"]) or {}
        if s.get("stage"):
            k["started"] += 1
            if s["learned"]:
                k["learned"] += 1
            elif s["due"] and s["due"] <= iso:
                k["due"] += 1
    return out


def recent_retests(rows, n=5):
    """The last retests, newest first (section 33): a first answer on a later day that
    was checked against the marks from before, and how many of them came out right."""
    out = []
    for r in reversed(rows):
        if r["try_no"] != 1:
            continue
        v = _verdict(r)
        fixed = (v or {}).get("fixed") or []
        if fixed:
            out.append({"ref": r["ref"], "day": r["day"], "fixed": sum(1 for f in fixed if f), "of": len(fixed),
                        "content_ok": bool(v.get("content_ok"))})
        if len(out) >= n:
            break
    return out
