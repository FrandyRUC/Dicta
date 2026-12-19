import functools
from pathlib import Path
import logging
import hmac
import hashlib
import re
import time
import urllib.error
import urllib.request

from flask import Flask, jsonify, redirect, render_template, request, send_file, session, url_for

from config import Config
from db import (ACHIEVEMENTS, STAGES, stuck_items, trend, Store, achievement_info, build_session, check_achievements,
                plan_next, plan_talk, talk_progress, answer_passed,
                plan_answers, answer_schedule, answer_progress, answer_marks, plan_quick_groups,
                quick_progress, quick_states, answer_overview, recent_retests,
                extra_round,
                drill_words, is_technical,
                item_schedule, streak)
import assess
from parser import parse_file, tokens
from pronounce import PhoneCompare, Pronouncer
from stt import AZURE_PA_MAX_BYTES, STTError, Transcriber, azure_pronunciation
from translate import TranslationError, Translator
from tts import Speaker, TTSError
from judge import Judge, JudgeError, spoken_cue
import units as units_mod
import cards as cards_mod
import questions as questions_mod
import level as level_mod
import listening as listening_mod
import json
import uuid
from concurrent.futures import ThreadPoolExecutor

app = Flask(__name__)
app.config.from_object(Config)
store = Store(Config.DATABASE, Config.TIMEZONE)
translator = Translator(Config, store)
pronouncer = Pronouncer(Config, store)
phone_compare = PhoneCompare(pronouncer.dictionary)
transcriber = Transcriber(Config)
judge = Judge(Config)
deck = cards_mod.Deck(Config.CARDS_DIR)
bank = questions_mod.Bank(Config.BEHAVIOURAL_FILE, Config.QUESTIONS_FILE, deck)
quick_bank = questions_mod.QuickBank(Config.QUICK_FILE)
app.logger.setLevel(logging.INFO)
speaker = Speaker(Config, app.logger)

_content_cache = {"mtime": None, "sections": [], "items": [], "speakable": set(), "units": []}
# the judge's corrected sentences: read out once on the next try (kept for this process only)
_spoken_corrections = set()


def can_speak(text):
    """Only the content (and what the judge just wrote) is ever sent to the voice."""
    sp = _content_cache["speakable"]
    return text in sp or text.lower() in sp or text in _spoken_corrections or text in bank.texts() or text in quick_bank.texts()


def _interaction():
    """The interaction expressions, as section 0 ([] when the file is missing)."""
    path = Config.INTERACTION_FILE
    if not path.exists():
        return [], []
    _, items = parse_file(path)
    for i in items:
        i["section"], i["section_title"] = units_mod.INTERACTION_SECTION, units_mod.INTERACTION_TITLE
    section = {"number": units_mod.INTERACTION_SECTION, "title": units_mod.INTERACTION_TITLE}
    return ([section] if items else []), items


def load_content():
    """Parse the content file, re-reading it whenever it changes on disk."""
    path = Config.CONTENT_FILE
    extra = Config.INTERACTION_FILE
    mtime = (path.stat().st_mtime, extra.stat().st_mtime if extra.exists() else None)
    if _content_cache["mtime"] != mtime:
        sections, items = parse_file(path)
        inter_sections, inter_items = _interaction()
        sections, items = sections + inter_sections, items + inter_items
        for i in items:
            i.update(units_mod.recall_view(i))
        speakable = set()
        for i in items:
            speakable.add(i["example"].strip())
            speakable.add(i["expression"].strip())
            if i.get("interviewer"):
                speakable.add(i["interviewer"])           # read before the sentence, in recall
            speakable.update(c["text"] for c in i.get("cards", []))   # recall pieces
            speakable.update(w.lower() for w in tokens(i["example"]))
            speakable.update(w.lower() for w in tokens(i["expression"]))
        speakable.update(q["text"] for q in assess.QUESTIONS)      # the assessment's questions are read aloud
        _content_cache.update(mtime=mtime, sections=sections, items=items, speakable=speakable,
                              units=units_mod.build_units(sections, items))
        # abbreviations in the content: shown red when wrong, never drilled on their own
        store.not_drilled = frozenset(
            t.lower() for i in items for text in (i["example"], i["expression"])
            for t in tokens(text) if is_technical(t))
    return _content_cache["sections"], _content_cache["items"]


def login_required(view):
    @functools.wraps(view)
    def wrapped(*args, **kwargs):
        if Config.DICTA_PASSWORD and not session.get("ok"):
            if request.path.startswith("/api/"):
                return jsonify(error="login required"), 401
            return redirect(url_for("login"))
        return view(*args, **kwargs)
    return wrapped


def azure_enabled():
    return bool(Config.AZURE_SPEECH_KEY and Config.AZURE_SPEECH_REGION)


@app.route("/login", methods=["GET", "POST"])
def login():
    if not Config.DICTA_PASSWORD:
        return redirect(url_for("index"))
    error = None
    if request.method == "POST":
        given = request.form.get("password", "")
        if hmac.compare_digest(given.encode(), Config.DICTA_PASSWORD.encode()):
            session["ok"] = True
            session.permanent = True
            return redirect(url_for("index"))
        error = "密码不对"
    return render_template("login.html", error=error)


@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("login"))


@app.route("/")
@login_required
def index():
    return render_template("index.html")


def item_view(item, stat, today):
    return {
        **item,
        **item_schedule(stat, today),
        "attempts": stat["attempts"] if stat else 0,
        "best": round(stat["best"]) if stat else None,
        "last": round(stat["last"]) if stat else None,
    }


def current_streak():
    return streak(store.done_days(), store.today())


@app.context_processor
def static_with_version():
    """static_url('app.js') → /static/app.js?v=<file time>, so a browser never
    keeps running old scripts after an update."""
    def static_url(filename):
        path = Path(app.static_folder) / filename
        v = int(path.stat().st_mtime) if path.exists() else 0
        return url_for("static", filename=filename, v=v)
    return {"static_url": static_url, "app_version": app_version()}


_VERSION_FILES = ("static/*", "templates/*", "*.py")


def app_version():
    """Changes whenever the page's files or the server code change: lets an open
    page notice it is out of date (see /api/version)."""
    root = Path(app.root_path)
    stamps = sorted((str(p.relative_to(root)), p.stat().st_mtime_ns)
                    for pattern in _VERSION_FILES for p in root.glob(pattern) if p.is_file())
    return hashlib.sha1(repr(stamps).encode()).hexdigest()[:12]


@app.after_request
def _page_not_cached(resp):
    # the page itself is always fetched again, so a plain reload shows the
    # latest version; its scripts and styles carry their own version (static_url)
    if resp.mimetype == "text/html":
        resp.headers["Cache-Control"] = "no-store"
    return resp


@app.route("/api/version")
def api_version():
    resp = jsonify(version=app_version())
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.route("/api/items")
@login_required
def api_items():
    sections, items = load_content()
    stats = store.item_stats(Config.PASS_SCORE)
    today = store.today()
    return jsonify(
        sections=sections,
        items=[item_view(i, stats.get(i["id"]), today) for i in items],
        engine="azure" if azure_enabled() else "browser",
        tts=speaker.provider,
        tts_version=speaker.version,
        translation=translator.enabled,
        stt=transcriber.provider or "browser",
        pass_score=Config.PASS_SCORE,
        stages=STAGES,
    )


@app.route("/api/today")
@login_required
def api_today():
    """Today's practice queue, streak and how today went so far."""
    _, items = load_content()
    stats = store.item_stats(Config.PASS_SCORE)
    today = store.today()
    def arg(name, default, high):
        try:
            return max(0, min(int(request.args.get(name, default)), high))
        except ValueError:
            return default

    extra = arg("extra", 0, 100)
    new_per_day = arg("new", Config.NEW_PER_DAY, 30)
    size = max(1, arg("size", Config.SESSION_SIZE, 40))
    session_ = build_session(items, stats, today, new_per_day, size, extra)
    # nothing left for today: a round picked to practise more, one press away
    more = extra_round(items, stats, today, size) if not session_["queue"] else {"queue": [], "counts": {}}
    return jsonify(
        **session_,
        extra_round=more,
        new_per_day=new_per_day,
        size=size,
        day=today.isoformat(),
        done=today in store.done_days(),
        streak=current_streak(),
        attempts_today=store.today_count(),
        usage=store.usage_today(Config.USAGE_IDLE_SECONDS),
    )


@app.route("/api/next")
@login_required
def api_next():
    """What today's practice holds (docs/UNITS.md, section 43): one Part 1 group (with
    up to two other groups to switch to) and the Part 2 questions offered, the first one
    answered. Slide cards are Part 2 questions (section 45)."""
    if bank.problems:
        app.logger.warning("Part 2 questions skipped: %s", "; ".join(bank.problems))
    today = store.today()
    qs, sched = bank.questions(), answer_schedule(store.answer_rows("answer"), today)
    answer = [_answer_offer(q, part, sched) for q, part in plan_answers(qs, sched, today)]
    quick_groups = quick_bank.groups()
    quick_rows = store.answer_rows("quick")
    quick_options, remaining = [], list(quick_groups)
    for _ in range(3):
        picked = plan_quick_groups(remaining, quick_rows, today)
        if not picked:
            break
        quick_options.append({"id": picked[0]["group"], "title": picked[0]["group_title"],
                              "part": picked[0]["part"], "questions": picked})
        remaining = [g for g in remaining if g["id"] != picked[0]["group"]]
    quick = ({**quick_options[0], "options": quick_options} if quick_options else None)
    return jsonify(answer=answer, answer_progress=answer_progress(qs, sched),
                   quick=quick, quick_progress=quick_progress(quick_groups, quick_rows, today),
                   day=today.isoformat(), done=today in store.done_days())


def _answer_offer(q, part, sched):
    out = {**q, "part": part, "hint": questions_mod.hint(q), "stage": (sched.get(q["id"]) or {}).get("stage", 0)}
    if q["kind"] == "card":
        out["slide_url"] = url_for("api_card_slide", card_id=q["card"])
    return out


@app.route("/api/practice-bank")
@login_required
def api_practice_bank():
    """Browse the personal question bank by the agreed Topic × Practice Type dimensions."""
    topic = (request.args.get("topic") or "").strip()
    practice_type = (request.args.get("practice_type") or "").strip()
    if topic and topic not in questions_mod.TOPICS:
        return jsonify(error="unknown topic"), 400
    if practice_type and practice_type not in questions_mod.PRACTICE_TYPES:
        return jsonify(error="unknown practice type"), 400

    quick_groups = quick_bank.groups()
    quick_rows = store.answer_rows("quick")
    today = store.today()
    quick_statuses = quick_states(quick_groups, quick_rows, today)
    groups = []
    if not practice_type or practice_type == questions_mod.PRACTICE_TYPES[0]:
        for group in quick_groups:
            if topic and group["topic"] != topic:
                continue
            groups.append({
                "id": group["id"], "title": group["title"], "topic": group["topic"],
                "practice_type": questions_mod.PRACTICE_TYPES[0],
                "state": quick_statuses.get(group["id"], {}),
                "part": "retest" if quick_statuses.get(group["id"], {}).get("due") and quick_statuses[group["id"]]["due"] <= today.isoformat() else "new",
                "questions": group["questions"],
            })

    questions = []
    if not practice_type or practice_type == questions_mod.PRACTICE_TYPES[1]:
        qs = bank.questions()
        rows = store.answer_rows("answer")
        sched = answer_schedule(rows, today)
        for q in qs:
            if topic and q.get("topic") != topic:
                continue
            offer = _answer_offer(q, "retest" if (sched.get(q["id"]) or {}).get("due") and sched[q["id"]]["due"] <= today.isoformat() else "new", sched)
            offer["learned"] = (sched.get(q["id"]) or {}).get("learned", False)
            questions.append(offer)

    return jsonify(
        topics=list(questions_mod.TOPICS),
        practice_types=list(questions_mod.PRACTICE_TYPES),
        selected={"topic": topic or None, "practice_type": practice_type or None},
        quick_groups=groups,
        full_questions=questions,
    )


@app.route("/api/answer-progress")
@login_required
def api_answer_progress():
    """The progress page (docs/UNITS.md, section 46): how the questions are going."""
    today = store.today()
    qs, rows = bank.questions(), store.answer_rows("answer")
    sched = answer_schedule(rows, today)
    by_id = {q["id"]: q for q in qs}
    retests = [{**r, "kind": (by_id.get(r["ref"]) or {}).get("kind", "")} for r in recent_retests(rows)]
    return jsonify(quick=quick_progress(quick_bank.groups(), store.answer_rows("quick"), today),
                   answer=answer_overview(qs, sched, today), retests=retests,
                   streak=current_streak(), usage=store.usage_today(Config.USAGE_IDLE_SECONDS))


@app.route("/api/level/unscored")
@login_required
def api_level_unscored():
    """Earlier answers that have a transcript but no CEFR scores yet (docs/UNITS.md, section 62)."""
    items = level_mod.unscored(store.answer_rows("answer") + store.answer_rows("quick"), store.assessments())
    return jsonify(items=[{"source": src, "id": i} for src, i in items], judge=judge.enabled)


@app.route("/api/level/score", methods=["POST"])
@login_required
def api_level_score():
    """Score one earlier answer on CEFR; the verdict and the retest schedule are left as they were."""
    body = request.get_json(silent=True) or {}
    source, row_id = body.get("source"), body.get("id")
    if source not in ("answer", "assessment") or not isinstance(row_id, int):
        return jsonify(error="bad request"), 400
    if not judge.enabled:
        return jsonify(error="no judging model configured"), 404
    if source == "answer":
        row = next((r for r in store.answer_rows() if r["id"] == row_id), None)
        item = None
        if row and row["kind"] == "answer":
            item = bank.get(row["ref"])
        elif row and row["kind"] == "quick":
            item = quick_bank.get(row["ref"])
        text = (item or {}).get("text") or ""
    else:
        row = next((r for r in store.assessments() if r["id"] == row_id), None)
        text = next((q["text"] for q in assess.QUESTIONS if row and q["id"] == row["question"]), "")
    if not row or not row.get("transcript"):
        return jsonify(error="no such answer with a transcript"), 404
    try:
        cefr = judge.judge_cefr(text, row["transcript"], {k: row.get(k) for k in ("speech_s", "long_pauses", "reaction_s")})
    except JudgeError as exc:
        app.logger.warning("scoring an earlier answer failed: %s", exc)
        return jsonify(error="判断失败"), 502
    store.set_cefr(source, row_id, cefr)
    return jsonify(cefr=cefr)


def _quick_group(ref):
    q = quick_bank.get(ref or "")
    return q.get("group") if q else None


@app.route("/api/home")
@login_required
def api_home():
    """Everything the Today page shows (docs/UNITS.md, section 59), from saved records only:
    the CEFR estimate, how much of the question bank is learned, what to practise next,
    what the retests show, and each topic's counts."""
    today = store.today()
    iso = today.isoformat()
    qs, rows = bank.questions(), store.answer_rows("answer")
    sched = answer_schedule(rows, today)
    groups, quick_rows = quick_bank.groups(), store.answer_rows("quick")
    qstates = quick_states(groups, quick_rows, today)

    topics = []
    for t in questions_mod.TOPICS:
        tq = [q for q in qs if q.get("topic") == t]
        tg = [g for g in groups if g.get("topic") == t]
        st = [sched.get(q["id"]) or {} for q in tq] + [qstates.get(g["id"]) or {} for g in tg]
        topics.append({"topic": t, "full": len(tq), "quick": len(tg), "total": len(st),
                       "started": sum(1 for s in st if s.get("stage")),
                       "learned": sum(1 for s in st if s.get("learned")),
                       "due": sum(1 for s in st if s.get("stage") and not s.get("learned") and s.get("due") and s["due"] <= iso)})
    total = sum(t["total"] for t in topics)
    learned = sum(t["learned"] for t in topics)

    offers = plan_answers(qs, sched, today)
    rec = None
    if offers:
        q, part = offers[0]
        rec = {"kind": q["kind"], "topic": q.get("topic"), "part": part, "practice_type": q.get("practice_type"), "minutes": 8}
    picked = plan_quick_groups(groups, quick_rows, today)
    quick = ({"title": picked[0]["group_title"], "topic": picked[0].get("topic"), "part": picked[0]["part"], "minutes": 4}
             if picked else None)

    retests = recent_retests(rows)
    improvement = ({"fixed": sum(r["fixed"] for r in retests), "of": sum(r["of"] for r in retests), "retests": len(retests)}
                   if retests else None)
    last = max([r["created_at"] for r in rows + quick_rows if r.get("created_at")], default=None)
    tests = store.assessments()
    level = level_mod.estimate(rows, quick_rows, _quick_group, tests)
    level["unscored"] = len(level_mod.unscored(rows + quick_rows, tests))
    level["pronunciation"] = level_mod.pronunciation(store.reading_scores())
    return jsonify(day=iso, streak=current_streak(), level=level,
                   bank={"learned": learned, "total": total, "pct": round(100 * learned / total) if total else 0},
                   recommendation=rec, quick=quick, improvement=improvement, topics=topics,
                   last_practice=last, done=today in store.done_days())


@app.route("/api/recall-next")
@login_required
def api_recall_next():
    """The sentence library's recall round (section 46): reviews, interaction
    expressions and the current unit, each sentence with its place in its unit and
    the sentence before it."""
    _, items = load_content()
    units = _content_cache["units"]
    stats = store.item_stats(Config.PASS_SCORE)
    plan = plan_next(units, stats, recall_state(items), store.today())
    where = {i: (u, k) for u in units for k, i in enumerate(u["items"])}
    by_id = {i["id"]: i for i in items}
    for q in plan["queue"]:
        u, k = where[q["id"]]
        q.update(unit=u["id"], unit_title=u["title"], pos=k + 1, of=len(u["items"]),
                 prev=u["items"][k - 1] if k and u["kind"] != "interaction" else None)
        cards = by_id[q["id"]]["cards"]
        if q["card"] is not None:
            q.update(text=cards[q["card"]]["text"], phrases=cards[q["card"]]["phrases"], cards=len(cards))
    return jsonify(**plan, day=store.today().isoformat(), done=store.today() in store.done_days())


# ---------- the repair step of a Part 2 answer (docs/UNITS.md, section 44) ----------

@app.route("/api/repair/chinese", methods=["POST"])
@login_required
def api_repair_chinese():
    """The Chinese of a corrected sentence the judge just gave, to say it from."""
    text = ((request.get_json(silent=True) or {}).get("text") or "").strip()
    if text not in _spoken_corrections:
        return jsonify(error="unknown sentence"), 400
    cached = store.translation(text)
    if cached:
        return jsonify(zh=cached)
    if not translator.enabled:
        return jsonify(error="no translation provider configured"), 404
    try:
        return jsonify(zh=translator.translate(text))
    except TranslationError as exc:
        app.logger.warning("repair translation failed: %s", exc)
        return jsonify(error=f"translation failed: {exc}"), 502


@app.route("/api/repair/judge", methods=["POST"])
@login_required
def api_repair_judge():
    """Was the corrected sentence said from its Chinese? Judged on meaning, like recall;
    nothing is saved: the repair step has no schedule of its own."""
    body = request.get_json(silent=True) or {}
    target = (body.get("target") or "").strip()
    said = (body.get("said") or "").strip()[:2000]
    chinese = (body.get("chinese") or "").strip()[:2000]
    if target not in _spoken_corrections:
        return jsonify(error="unknown sentence"), 400
    if not said:
        return jsonify(error="nothing said"), 400
    if not judge.enabled:
        return jsonify(error="没有配置判断模型（ANTHROPIC_API_KEY 或 OPENAI_API_KEY），没法判断"), 404
    try:
        out = judge.judge(target, chinese, [], said)
    except JudgeError as exc:
        app.logger.warning("repair judge failed: %s", exc)
        return jsonify(error="判断失败"), 502
    if out.get("corrected"):
        _spoken_corrections.add(out["corrected"])
    return jsonify(out)


def recall_state(items):
    from db import Recall
    return Recall(store.recall_stats(), {i["id"]: len(i["cards"]) for i in items})


def quick_marks(qid, redo):
    """The Part 1 language focus is at most two marks across the whole topic group."""
    question = quick_bank.get(qid)
    if not question:
        return []
    group = next(g for g in quick_bank.groups() if g["id"] == question["group"])
    ids = [q["id"] for q in group["questions"]]
    today = store.today().isoformat()
    rows = store.answer_rows("quick")
    dates = sorted({r["day"] for r in rows if r["ref"] in ids and r["try_no"] == 1 and r.get("verdict")})
    complete_dates = [d for d in dates if all(any(r["ref"] == ref and r["day"] == d and r["try_no"] == 1 and r.get("verdict") for r in rows)
                                               for ref in ids)]
    day = today if redo else next((d for d in reversed(complete_dates) if d < today), None)
    if day is None:
        return []
    marks = []
    for ref in ids:
        row = next((r for r in rows if r["ref"] == ref and r["day"] == day and r["try_no"] == 1 and r.get("verdict")), None)
        try:
            verdict = json.loads(row["verdict"]) if row else {}
        except (TypeError, ValueError):
            verdict = {}
        marks.extend({"qid": ref, "said": m.get("said", ""), "better": m["better"]}
                     for m in verdict.get("suggestions", []) if m.get("better"))
        if len(marks) >= 2:
            break
    return [{"said": m["said"], "better": m["better"]} for m in marks[:2] if m["qid"] == qid]


@app.route("/api/recall-attempts", methods=["POST"])
@login_required
def api_recall_attempt():
    """One try at saying a piece of a sentence from memory. With OpenAI set up, the
    judge decides on the meaning and writes the corrections; without it, the page's
    own phrase check (`matched`) decides."""
    data = request.get_json(silent=True) or {}
    _, items = load_content()
    item = {i["id"]: i for i in items}.get(data.get("item_id"))
    if item is None:
        return jsonify(error="unknown item"), 400
    try:
        hint, try_no = int(data.get("hint", 1)), int(data.get("try_no", 1))
        hits, total = int(data.get("hits", 0)), int(data.get("total", 0))
        card = int(data.get("card") or 0)
        if not (1 <= hint <= 3 and try_no in (1, 2) and 0 <= hits <= total <= 200
                and 0 <= card < len(item["cards"])):
            raise ValueError
        pron, fluency = _number(data.get("pron")), _number(data.get("fluency"))
    except (TypeError, ValueError):
        return jsonify(error="bad recall attempt"), 400
    heard = str(data["heard"])[:500] if data.get("heard") is not None else None
    piece = item["cards"][card]
    matched, verdict, error = bool(data.get("matched")), None, None
    if heard and judge.enabled:
        started = time.monotonic()
        try:
            try:
                chinese = translator.translate(piece["text"])
            except TranslationError:
                chinese = item["meaning"]
            verdict = judge.judge(piece["text"], chinese, piece["phrases"], heard)
            matched = verdict["passed_meaning"]
            verdict["ms"] = round((time.monotonic() - started) * 1000)
            _spoken_corrections.add(verdict["corrected"])
        except Exception as exc:          # never lose the try: fall back to the phrase check
            app.logger.warning("recall judge failed: %s", exc)
            error = str(exc) or exc.__class__.__name__
    passed = store.add_recall(item["id"], hint, try_no, hits, total, matched, heard=heard, pron=pron,
                              fluency=fluency, card=card,
                              meaning=verdict["meaning"] if verdict else None,
                              expression=verdict["expression"] if verdict else None,
                              corrected=verdict["corrected"] if verdict else None)
    return jsonify(ok=True, passed=passed, matched=matched, judge=verdict, judge_error=error)


def _number(value, low=0.0, high=100.0):
    if value is None:
        return None
    value = float(value)
    if not low <= value <= high:
        raise ValueError(value)
    return value


def _unlock_new():
    """Check achievements and return the ones unlocked just now, with titles."""
    sections, items = load_content()
    stats = store.item_stats(Config.PASS_SCORE)
    keys = check_achievements(items, stats, store.attempt_count(), current_streak())
    return [achievement_info(k, sections) for k in sorted(store.unlock(keys))]


@app.route("/api/attempts", methods=["POST"])
@login_required
def api_attempt():
    data = request.get_json(silent=True) or {}
    _, items = load_content()
    by_id = {i["id"]: i for i in items}
    item = by_id.get(data.get("item_id"))
    if item is None:
        return jsonify(error="unknown item"), 400
    if data.get("engine") not in ("azure", "browser", "openai"):
        return jsonify(error="unknown engine"), 400
    try:
        fields = {k: _number(data.get(k)) for k in
                  ("score", "accuracy", "fluency", "completeness", "prosody")}
    except (TypeError, ValueError):
        return jsonify(error="scores must be 0-100"), 400
    if fields["score"] is None:
        return jsonify(error="score required"), 400
    words = [str(w)[:40] for w in (data.get("problem_words") or [])][:50]
    heard = str(data["heard"])[:300] if data.get("heard") is not None else None
    today = store.today()
    before = item_schedule(store.item_stats(Config.PASS_SCORE).get(item["id"]), today)["stage"]
    store.add_attempt(item["id"], data["engine"], problem_words=words, heard=heard, **fields)
    stat = store.item_stats(Config.PASS_SCORE).get(item["id"])
    return jsonify(
        ok=True,
        item=item_view(item, stat, today),
        stage_before=before,
        drill_words=drill_words(words, store.not_drilled),
        achievements=_unlock_new(),
    )


@app.route("/api/word-attempts", methods=["POST"])
@login_required
def api_word_attempt():
    """One try at a single problem word."""
    data = request.get_json(silent=True) or {}
    word = str(data.get("word") or "").strip().lower()
    if not word or len(word) > 40 or not re.fullmatch(r"[a-z0-9'\-]+", word):
        return jsonify(error="bad word"), 400
    try:
        score = _number(data.get("score"))
    except (TypeError, ValueError):
        return jsonify(error="score must be 0-100"), 400
    if score is None:
        return jsonify(error="score required"), 400
    heard = str(data["heard"])[:300] if data.get("heard") is not None else None
    store.add_word_attempt(word, score, bool(data.get("cleared")), heard)
    return jsonify(ok=True)


@app.route("/api/day-done", methods=["POST"])
@login_required
def api_day_done():
    """The round of today's practice was finished."""
    store.mark_day_done()
    return jsonify(streak=current_streak(), achievements=_unlock_new())


_AUDIO_TYPES = {"audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a",
                "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav"}
_MAX_RECORDING = 3 * 1024 * 1024


@app.route("/api/recordings", methods=["POST"])
@login_required
def api_save_recording():
    """Keep the first and the latest recording of a sentence."""
    _, items = load_content()
    word = (request.form.get("word") or "").strip().lower()
    if word:
        # word drill: the latest try only, under word-<word>
        if not re.fullmatch(r"[a-z0-9][a-z0-9'\-]{0,39}", word):
            return jsonify(error="bad word"), 400
        item_id = "word-" + word.replace("'", "_")
    else:
        item_id = request.form.get("item_id", "")
        if item_id not in {i["id"] for i in items} or not re.fullmatch(r"[0-9a-f]{10}(-\d+)?", item_id):
            return jsonify(error="unknown item"), 400
    f = request.files.get("audio")
    if f is None:
        return jsonify(error="audio required"), 400
    mime = (f.mimetype or "").split(";")[0].strip().lower()
    ext = _AUDIO_TYPES.get(mime)
    if not ext:
        return jsonify(error="unsupported audio type"), 400
    blob = f.read(_MAX_RECORDING + 1)
    if not blob or len(blob) > _MAX_RECORDING:
        return jsonify(error="recording empty or too large"), 400
    try:
        score = _number(request.form.get("score"))
    except (TypeError, ValueError):
        return jsonify(error="score must be 0-100"), 400
    folder = Config.RECORDINGS_DIR / item_id
    folder.mkdir(parents=True, exist_ok=True)
    if word:
        kinds = ["latest"]
    else:
        kinds = ["latest"] if store.recording(item_id, "first") else ["first", "latest"]
    for kind in kinds:
        name = f"{kind}.{ext}"
        for old in folder.glob(f"{kind}.*"):
            old.unlink()
        (folder / name).write_bytes(blob)
        store.save_recording(item_id, kind, name, mime, score)
    return jsonify(ok=True, saved=kinds)


@app.route("/api/transcribe", methods=["POST"])
@login_required
def api_transcribe():
    """Text of a recording, for scoring. `reference` is the sentence or word
    being practised; only its technical terms are passed on as hints."""
    if not transcriber.enabled:
        return jsonify(error="no speech-to-text provider configured"), 404
    f = request.files.get("audio")
    if f is None:
        return jsonify(error="audio required"), 400
    mime = (f.mimetype or "").split(";")[0].strip().lower()
    ext = _AUDIO_TYPES.get(mime)
    if not ext:
        return jsonify(error="unsupported audio type"), 400
    blob = f.read(_MAX_RECORDING + 1)
    if not blob or len(blob) > _MAX_RECORDING:
        return jsonify(error="recording empty or too large"), 400
    reference = (request.form.get("reference") or "")[:500]
    try:
        text = transcriber.transcribe(blob, mime, f"rec.{ext}", reference)
    except STTError as exc:
        app.logger.warning("transcription failed: %s", exc)
        return jsonify(error=f"transcription failed: {exc}"), 502
    app.logger.info("transcribed %d bytes, expected %r, heard %r", len(blob), reference[:80], text[:120])
    return jsonify(text=text)


@app.route("/api/recordings/<item_id>/<kind>")
@login_required
def api_get_recording(item_id, kind):
    if kind not in ("first", "latest"):
        return jsonify(error="unknown kind"), 404
    rec = store.recording(item_id, kind)
    if not rec:
        return jsonify(error="no recording"), 404
    path = Config.RECORDINGS_DIR / item_id / rec["filename"]
    if not path.is_file():
        return jsonify(error="no recording"), 404
    resp = send_file(path, mimetype=rec["mime"], conditional=True, etag=True)
    resp.headers["Cache-Control"] = "private, no-cache"
    return resp


@app.route("/api/summary")
@login_required
def api_summary():
    """How today went: sentences practised, passed, and the biggest improvement."""
    _, items = load_content()
    by_id = {i["id"]: i for i in items}
    stats = store.item_stats(Config.PASS_SCORE)
    today = store.today()
    iso = today.isoformat()
    practised = [i for i in items if (stats.get(i["id"]) or {}).get("days", set()) & {iso}]
    passed = [i for i in practised if iso in stats[i["id"]]["good_days"]]
    best = None
    for item_id, recs in store.recordings().items():
        first, latest = recs.get("first"), recs.get("latest")
        if not first or not latest or latest["day"] != iso or item_id not in by_id:
            continue
        if first["score"] is None or latest["score"] is None:
            continue
        gain = latest["score"] - first["score"]
        if gain > 0 and (best is None or gain > best["gain"]):
            best = {"item": by_id[item_id], "gain": round(gain),
                    "first_score": round(first["score"]), "first_day": first["day"],
                    "latest_score": round(latest["score"])}
    return jsonify(
        stuck=len(stuck_items(items, stats)),
        practised=len(practised),
        passed=len(passed),
        attempts=store.today_count(),
        usage=store.usage_today(Config.USAGE_IDLE_SECONDS),
        streak=current_streak(),
        best=best,
    )


@app.route("/api/trend")
@login_required
def api_trend():
    """The last 30 days: sentences said smoothly so far, daily attempts and average score."""
    from datetime import timedelta
    today = store.today()
    since = (today - timedelta(days=29)).isoformat()
    stats = store.item_stats(Config.PASS_SCORE)
    usage = store.usage(since, Config.USAGE_IDLE_SECONDS)
    return jsonify(days=trend(stats, store.daily_scores(since), today, usage=usage))


@app.route("/api/progress")
@login_required
def api_progress():
    sections, items = load_content()
    stats = store.item_stats(Config.PASS_SCORE)
    today = store.today()
    by_section = {s["number"]: {**s, "total": 0, "stages": [0] * len(STAGES)}
                  for s in sections}
    totals = {"total": 0, "stages": [0] * len(STAGES), "due": 0}
    for item in items:
        sched = item_schedule(stats.get(item["id"]), today)
        for bucket in (by_section[item["section"]], totals):
            bucket["total"] += 1
            bucket["stages"][sched["stage"]] += 1
        totals["due"] += sched["due"] and not sched["attempted_today"]
    unlocked = store.achievements()
    return jsonify(
        totals=totals,
        sections=list(by_section.values()),
        problem_words=[{"word": w, "count": c} for w, c in store.problem_words()],
        words=store.word_states(store.today()),
        stuck=stuck_items(items, stats),
        today=store.today_count(),
        usage=store.usage_today(Config.USAGE_IDLE_SECONDS),
        streak=current_streak(),
        achievements=[{**achievement_info(k, sections), "unlocked_at": v["unlocked_at"]}
                      for k, v in sorted(unlocked.items(), key=lambda kv: kv[1]["unlocked_at"])],
        achievements_total=len(ACHIEVEMENTS) + len(sections),
    )


@app.route("/api/tts")
@login_required
def api_tts():
    """mp3 of a sentence, an expression or a single word from the content."""
    text = (request.args.get("text") or "").strip()
    load_content()
    if not can_speak(text):
        return jsonify(error="text is not in the expression bank"), 404
    if not speaker.provider:
        return jsonify(error="no speech provider configured"), 404
    try:
        path = speaker.audio_file(text)
    except TTSError as exc:
        app.logger.warning("TTS failed: %s", exc)
        return jsonify(error=f"speech failed: {exc}"), 502
    resp = send_file(path, mimetype="audio/mpeg", conditional=True, etag=True)
    # Revalidate every time (a cheap 304 when unchanged), so a regenerated clip
    # is never shadowed by an old copy in the browser cache.
    resp.headers["Cache-Control"] = "private, no-cache"
    return resp


@app.route("/api/tts", methods=["DELETE"])
@login_required
def api_tts_forget():
    """Drop a cached clip the page found broken (e.g. silent), so it is made again."""
    text = (request.args.get("text") or "").strip()
    load_content()
    if not can_speak(text):
        return jsonify(error="text is not in the expression bank"), 404
    removed = speaker.forget(text) if speaker.provider else False
    if removed:
        app.logger.info("dropped cached audio for %r", text)
    return jsonify(removed=removed)


# ---------- Listen & Repeat (docs/LISTEN-AND-REPEAT.md) ----------
# The sentence's text never goes to the page before the first submission: the page gets
# ids, plays the audio from /api/listening/audio/<id>, and sees the text in the reply to
# its first recording. Only when no natural voice is set up does the page get the text,
# to read it with the browser's voice.

# replaced in tests; the Azure pronunciation call (see stt.azure_pronunciation)
listening_pa = azure_pronunciation
_listen_pool = ThreadPoolExecutor(max_workers=4)


def _listening_pool():
    _, items = load_content()
    return listening_mod.sentences(items)


def _listening_sentence(item_id):
    return next((s for s in _listening_pool() if s["id"] == item_id), None)


def _listening_view(row):
    """One saved attempt, as the page shows it."""
    return {k: row[k] for k in ("id", "item_id", "attempt_no", "created_at", "plays", "replays", "word_accuracy",
                                "coverage", "pron", "transcript")}


def _listening_session_summary(sid):
    rows = store.listening_attempts(session=sid)
    return listening_mod.summary(rows), rows


@app.route("/api/listening")
@login_required
def api_listening():
    """What there is to practise (by level and topic), what is set up, recent sessions,
    and progress from first submissions only."""
    pool = _listening_pool()
    levels = {lv: sum(1 for s in pool if s["level"] == lv) for lv in listening_mod.LEVELS}
    topics = {}
    for s in pool:
        topics[s["topic"]] = topics.get(s["topic"], 0) + 1
    history = store.listening_history()
    firsts = [r for r in store.listening_attempts() if r["attempt_no"] == 1]
    by_level = {}
    for r in firsts:
        if r["word_accuracy"] is not None:
            by_level.setdefault(r["level"], []).append(r["word_accuracy"])
    recent = []
    for sess in store.listening_sessions(limit=8):
        summ, _ = _listening_session_summary(sess["id"])
        recent.append({"id": sess["id"], "day": sess["day"], "level": sess["level"], "topic": sess["topic"],
                       "sentences": summ["sentences"], "first_accuracy": summ["first_accuracy"],
                       "replays_avg": summ["replays_avg"]})
    return jsonify(
        levels=[{"level": lv, "name": listening_mod.LEVEL_NAMES[lv], "seconds": list(listening_mod.LEVELS[lv]),
                 "sentences": n, "practised": sum(1 for s in pool if s["level"] == lv and s["id"] in history),
                 "first_accuracy": round(sum(by_level[lv]) / len(by_level[lv])) if by_level.get(lv) else None}
                for lv, n in levels.items()],
        topics=[{"topic": t, "sentences": n} for t, n in topics.items()],
        session_size=listening_mod.SESSION_SIZE,
        ready={"voice": speaker.provider or "browser", "stt": transcriber.provider,
               "pronunciation": azure_enabled()},
        recent=recent,
    )


@app.route("/api/listening/sessions", methods=["POST"])
@login_required
def api_listening_start():
    body = request.get_json(silent=True) or {}
    level = body.get("level")
    topic = (body.get("topic") or "").strip() or None
    if level not in (None, "", *listening_mod.LEVELS):
        return jsonify(error="unknown level"), 400
    level = level or None
    pool = _listening_pool()
    if topic and topic not in {s["topic"] for s in pool}:
        return jsonify(error="unknown topic"), 400
    chosen = listening_mod.pick_session(pool, store.listening_history(), level=level, topic=topic)
    if not chosen:
        return jsonify(error="no sentences for this choice"), 404
    sid = uuid.uuid4().hex[:16]
    store.add_listening_session(sid, level, topic, [s["id"] for s in chosen])
    browser_voice = not speaker.provider
    return jsonify(session=sid, browser_voice=browser_voice, sentences=[
        {"id": s["id"], "position": k + 1, "level": s["level"], "topic": s["topic"], "seconds": s["seconds"],
         # the text only when the browser has to read it out itself
         **({"text": s["text"]} if browser_voice else {})}
        for k, s in enumerate(chosen)])


@app.route("/api/listening/audio/<item_id>")
@login_required
def api_listening_audio(item_id):
    """The sentence's model reading, by id, so the text stays off the page."""
    s = _listening_sentence(item_id)
    if s is None:
        return jsonify(error="unknown sentence"), 404
    if not speaker.provider:
        return jsonify(error="no speech provider configured"), 404
    try:
        path = speaker.audio_file(s["text"])
    except TTSError as exc:
        app.logger.warning("listening TTS failed: %s", exc)
        return jsonify(error=f"speech failed: {exc}"), 502
    resp = send_file(path, mimetype="audio/mpeg", conditional=True, etag=True)
    resp.headers["Cache-Control"] = "private, no-cache"
    return resp


def _listening_assess(blob, mime, reference):
    """Azure's pronunciation assessment, when it is set up and the audio suits it
    (a 16 kHz WAV of at most 30 s). (detail or None, error or None)."""
    if not azure_enabled():
        return None, None
    if mime not in ("audio/wav", "audio/x-wav") or len(blob) > AZURE_PA_MAX_BYTES + 44:
        return None, "录音格式或长度不适合发音评估"
    try:
        return listening_pa(blob, Config.AZURE_SPEECH_REGION, Config.AZURE_SPEECH_KEY,
                            listening_mod.azure_reference(reference)), None
    except STTError as exc:
        app.logger.warning("listening pronunciation assessment failed: %s", exc)
        return None, "发音评估没有成功"


@app.route("/api/listening/attempts", methods=["POST"])
@login_required
def api_listening_attempt():
    """One recording of a sentence: transcribe it (the recogniser is not told the sentence),
    assess pronunciation, compare word by word, save, and reveal the sentence.
    A failure of the system saves nothing and keeps the learner's recording on the page:
    it is never counted as a listening error."""
    form = request.form
    sess = store.listening_session(form.get("session") or "")
    if sess is None:
        return jsonify(error="unknown session"), 400
    item_id = form.get("item_id") or ""
    if item_id not in sess["items"]:
        return jsonify(error="sentence not in this session"), 400
    s = _listening_sentence(item_id)
    if s is None:
        return jsonify(error="sentence no longer in the library"), 400
    try:
        def num(name, cast=float, high=4e9):          # unix seconds, or seconds and counts below
            v = form.get(name)
            if v in (None, ""):
                return None
            v = cast(v)
            if not 0 <= v <= high:
                raise ValueError(name)
            return v
        plays = num("plays", int, 500)
        timing = {"first_play_at": num("first_play_at"), "last_play_at": num("last_play_at"),
                  "to_record_s": num("to_record_s", high=86400), "record_s": num("record_s", high=600)}
    except (TypeError, ValueError):
        return jsonify(error="bad attempt"), 400
    f = request.files.get("audio")
    if f is None:
        return jsonify(error="audio required"), 400
    mime = (f.mimetype or "").split(";")[0].strip().lower()
    ext = _AUDIO_TYPES.get(mime)
    if not ext:
        return jsonify(error="unsupported audio type"), 400
    blob = f.read(_MAX_RECORDING + 1)
    if not blob or len(blob) > _MAX_RECORDING:
        return jsonify(error="recording empty or too large"), 400
    if not transcriber.enabled:
        return jsonify(error="没有配置语音识别（STT_PROVIDER / AZURE_SPEECH_KEY / OPENAI_API_KEY），没法评估", retry=False), 503

    reference = s["text"]
    started = time.monotonic()
    pa_future = _listen_pool.submit(_listening_assess, blob, mime, reference)
    try:
        # only the sentence's technical terms reach the recogniser as hints (stt.prompt_for)
        transcript = (transcriber.transcribe(blob, mime, f"listen.{ext}", reference) or "").strip()
    except STTError as exc:
        app.logger.warning("listening transcription failed: %s", exc)
        pa_future.cancel()
        return jsonify(error=f"转写失败：{exc}", retry=True), 502
    detail, pa_error = pa_future.result()
    if not transcript:
        return jsonify(error="没有识别出文字", no_speech=True), 422

    result = listening_mod.evaluate(reference, transcript, detail, comparer=phone_compare.compare)
    m = result["metrics"]
    attempts_before = store.listening_attempts(session=sess["id"], item_id=item_id)
    attempt_no_guess = len(attempts_before) + 1
    plays = plays or 0
    day = store.today().isoformat()
    folder = Config.RECORDINGS_DIR / "listening" / day
    folder.mkdir(parents=True, exist_ok=True)
    filename = f"{sess['id']}-{item_id}-{attempt_no_guess}-{time.strftime('%H%M%S')}.{ext}"
    (folder / filename).write_bytes(blob)
    pron = (result["pronunciation"] or {}).get("pron")
    attempt_id, attempt_no = store.add_listening_attempt(
        session=sess["id"], item_id=item_id, level=s["level"], topic=s["topic"], reference=reference,
        plays=plays, replays=max(0, plays - 1) if attempt_no_guess == 1 else plays, **timing,
        transcript=transcript, stt=transcriber.provider, word_accuracy=m["word_accuracy"], coverage=m["coverage"],
        correct=m["correct"], substitutions=m["substitutions"], omissions=m["omissions"],
        insertions=m["insertions"], uncertain=m["uncertain"], pron=pron,
        result=json.dumps(result, ensure_ascii=False), pa=json.dumps(detail) if detail else None,
        filename=f"{day}/{filename}", mime=mime)
    first = next((r for r in attempts_before if r["attempt_no"] == 1), None)
    app.logger.info("listening attempt %s #%d: accuracy %s, %d uncertain, %.1f s", item_id, attempt_no,
                    m["word_accuracy"], m["uncertain"], time.monotonic() - started)
    return jsonify(
        ok=True, attempt={"id": attempt_id, "attempt_no": attempt_no, "coached": attempt_no > 1},
        reference=reference, zh=store.translation(reference), translation=translator.enabled,
        transcript=transcript, result=result, pronunciation_error=pa_error,
        pronunciation_ready=azure_enabled(),
        first=_listening_view(first) if first else None,
        ms=round((time.monotonic() - started) * 1000))


@app.route("/api/listening/attempts/<int:attempt_id>/audio")
@login_required
def api_listening_attempt_audio(attempt_id):
    row = store.listening_attempt(attempt_id)
    if not row or not row["filename"]:
        return jsonify(error="no recording"), 404
    path = Config.RECORDINGS_DIR / "listening" / row["filename"]
    if not path.is_file():
        return jsonify(error="no recording"), 404
    resp = send_file(path, mimetype=row["mime"], conditional=True, etag=True)
    resp.headers["Cache-Control"] = "private, no-cache"
    return resp


@app.route("/api/listening/sessions/<sid>/summary")
@login_required
def api_listening_summary(sid):
    sess = store.listening_session(sid)
    if sess is None:
        return jsonify(error="unknown session"), 404
    summ, rows = _listening_session_summary(sid)
    by_item = {}
    for r in rows:
        by_item.setdefault(r["item_id"], []).append(_listening_view(r))
    pool = {s["id"]: s for s in _listening_pool()}
    sentences = []
    for item_id in sess["items"]:
        tries = by_item.get(item_id)
        if not tries:
            continue                       # not reached: its text stays hidden
        s = pool.get(item_id)
        sentences.append({"id": item_id, "text": (s or {}).get("text") or next(
            (r["reference"] for r in rows if r["item_id"] == item_id), ""), "attempts": tries})
    return jsonify(session=sid, summary=summ, sentences=sentences, offered=len(sess["items"]))


# ---------- monthly assessment ----------

_MAX_ANSWER = 16 * 1024 * 1024          # a three-minute answer, with room to spare



# ---------- level 3: talking about a slide card (docs/UNITS.md, part 3) ----------

TALK_MIN_SPEECH_S = 20       # spoken for at least this long to pass
TALK_MIN_POINTS = 2          # of the three key points


@app.route("/api/cards/<card_id>/slide")
@login_required
def api_card_slide(card_id):
    card = deck.get(card_id)
    if card is None:
        return jsonify(error="unknown card"), 404
    resp = send_file(card["image"], conditional=True, etag=True)
    resp.headers["Cache-Control"] = "private, no-cache"
    return resp


ANSWER_MIN_SPEECH_S = 60     # level 4: spoken for at least this long to pass


@app.route("/api/answer-attempts", methods=["POST"])
@login_required
def api_answer_attempt():
    """One try at a level 3 card or a level 4 question: keep the audio, judge the
    transcript, save the try. A try that cannot be transcribed or judged is saved as
    practice (passed NULL): a fault of the system is never counted against the user.

    Level 4 is a single-question loop (docs/UNITS.md, part 4): the first answer gets
    the content in one sentence and at most two marks on the English; the second
    answer right after only checks those marks; a first answer on a later day (a
    retest) is judged in full and also checks the marks from last time."""
    form = request.form
    kind = form.get("kind")
    if kind == "talk":
        item = deck.get(form.get("ref") or "")
        if item is None:
            return jsonify(error="unknown card"), 400
        reference = " ".join(item["points"])
    elif kind == "answer":
        item = bank.get(form.get("ref") or "")
        if item is None:
            return jsonify(error="unknown question"), 400
        reference = " ".join([item["text"], *item["points"]])
    elif kind == "quick":
        item = quick_bank.get(form.get("ref") or "")
        if item is None:
            return jsonify(error="unknown quick question"), 400
        reference = item["text"]
    else:
        return jsonify(error="unknown kind"), 400
    try:
        try_no, hint = int(form.get("try_no", 1)), int(form.get("hint", 0))
        if try_no not in (1, 2) or hint not in (0, 1):
            raise ValueError

        def num(name, cast=float, high=3600):
            v = form.get(name)
            if v in (None, ""):
                return None
            v = cast(v)
            if not 0 <= v <= high:
                raise ValueError(name)
            return v
        metrics = {"answer_s": num("answer_s"), "speech_s": num("speech_s"), "pauses": num("pauses", int),
                   "long_pauses": num("long_pauses", int), "longest_pause_s": num("longest_pause_s")}
        extra = {}
        if kind in ("answer", "quick"):
            extra = {"listens": num("listens", int, 50) or 0, "text_shown": int(form.get("text_shown") == "1")}
        if kind == "quick":
            extra["reaction_s"] = num("reaction_s", high=120)
    except (TypeError, ValueError):
        return jsonify(error="bad attempt"), 400

    f = request.files.get("audio")
    blob, mime, filename = None, None, None
    missed_quick = kind == "quick" and form.get("missed") == "1"
    if f is not None:
        mime = (f.mimetype or "").split(";")[0].strip().lower()
        ext = _AUDIO_TYPES.get(mime)
        if not ext:
            return jsonify(error="unsupported audio type"), 400
        blob = f.read(_MAX_ANSWER + 1)
        if not blob or len(blob) > _MAX_ANSWER:
            return jsonify(error="recording empty or too large"), 400
        day = store.today().isoformat()
        folder = Config.RECORDINGS_DIR / "answers" / day
        folder.mkdir(parents=True, exist_ok=True)
        filename = f"{kind}-{item['id']}-{time.strftime('%H%M%S')}-{try_no}.{ext}"
        (folder / filename).write_bytes(blob)
        filename = f"{day}/{filename}"

    transcript = (form.get("transcript") or "").strip()[:8000] or None
    error = None
    if not transcript and blob and transcriber.enabled:
        try:
            transcript = transcriber.transcribe(blob, mime, f"{kind}." + _AUDIO_TYPES[mime], reference,
                                                timeout=90) or None
        except STTError as exc:
            app.logger.warning("%s transcription failed: %s", kind, exc)
            error = "转写失败"
    words = len(tokens(transcript)) if transcript else None
    speech_s = metrics["speech_s"] or 0

    marks, first_speech_s = [], None
    if kind == "answer":
        marks, first_speech_s = answer_marks(store.answer_rows(kind), item["id"], store.today(), redo=try_no == 2)
    elif kind == "quick":
        marks = quick_marks(item["id"], redo=try_no == 2)
        if form.get("marks"):
            try:
                supplied = json.loads(form["marks"])
                if isinstance(supplied, list) and all(isinstance(m, dict) and m.get("better") for m in supplied):
                    marks = [{"said": str(m.get("said", ""))[:300], "better": str(m["better"])[:300]} for m in supplied[:2]]
            except (TypeError, ValueError):
                return jsonify(error="bad marks"), 400
    verdict, passed, content_ok, judge_ms = None, None, None, None
    if missed_quick:
        verdict, passed, content_ok = {"content_ok": False, "content_note": "可能没听懂", "overall": "",
                                       "corrected": "", "suggestions": [], "fixed": []}, False, False
    elif transcript and judge.enabled:
        started = time.monotonic()
        try:
            if kind == "talk":
                verdict = judge.judge_talk(item, transcript)
                content_ok = sum(verdict["points"]) >= TALK_MIN_POINTS
                passed = answer_passed(try_no, hint, content_ok, speech_s, TALK_MIN_SPEECH_S)
            elif kind == "quick":
                verdict = judge.judge_quick(item, transcript, marks, metrics={**metrics, **{"reaction_s": extra.get("reaction_s")}})
                content_ok = verdict["content_ok"]
                passed = try_no == 1 and bool(content_ok) and not verdict.get("suggestions") and not marks
                for m in verdict["suggestions"]:     # the better versions and full correction can be read aloud
                    _spoken_corrections.add(m["better"])
                if verdict.get("corrected"):
                    _spoken_corrections.add(verdict["corrected"])
            elif try_no == 2:
                verdict = judge.judge_redo(item, transcript, marks) if marks else {"fixed": [], "note": ""}
                passed = False                       # a second answer is practice
            else:
                verdict = judge.judge_answer(item, transcript, marks, metrics=metrics)
                content_ok = verdict["content_ok"]
                passed = answer_passed(try_no, hint, content_ok, speech_s, ANSWER_MIN_SPEECH_S)
                for m in verdict["suggestions"]:     # the better versions can be listened to
                    _spoken_corrections.add(m["better"])
                if verdict.get("corrected"):         # and so can the whole corrected answer
                    _spoken_corrections.add(verdict["corrected"])
            judge_ms = round((time.monotonic() - started) * 1000)
        except Exception as exc:          # never lose the try: it is saved as practice
            app.logger.warning("%s judge failed: %s", kind, exc)
            error = "判断失败"
            verdict, passed, content_ok = None, None, None
    elif not transcript:
        error = error or "没有转写"
    else:
        error = "没有配置判断模型（ANTHROPIC_API_KEY 或 OPENAI_API_KEY），没法判断"
    min_speech_s = TALK_MIN_SPEECH_S if kind == "talk" else (0 if kind == "quick" else ANSWER_MIN_SPEECH_S)
    store.add_answer(
        kind=kind, ref=item["id"], try_no=try_no, hint=hint, **metrics, **extra, words=words,
        completed=int(speech_s >= min_speech_s), transcript=transcript, filename=filename, mime=mime,
        points=json.dumps(verdict["points"]) if verdict and verdict.get("points") else None,
        content_ok=None if content_ok is None else int(content_ok),
        verdict=json.dumps(verdict, ensure_ascii=False) if verdict else None,
        passed=None if passed is None else int(passed), judge_ms=judge_ms)
    if verdict:
        verdict["ms"] = judge_ms
    spoken_feedback = None
    if kind == "answer" and verdict:
        # one short English cue read aloud; the full detail stays on screen
        spoken_feedback = spoken_cue(verdict, passed, redo=try_no == 2, marks=marks)
        if spoken_feedback:
            _spoken_corrections.add(spoken_feedback)
    out = dict(ok=True, passed=passed, judge=verdict, error=error, transcript=transcript,
               min_speech_s=min_speech_s, spoken_feedback=spoken_feedback)
    if kind == "talk":
        out["min_points"] = TALK_MIN_POINTS
    elif kind in ("answer", "quick"):
        out.update(marks=marks, first_speech_s=first_speech_s)
    return jsonify(**out)


def _answer_view(row):
    view = {k: row[k] for k in ("id", "question", "answer_s", "speech_s", "pauses", "long_pauses",
                                "longest_pause_s", "words", "listens")}
    view.update(assess.measures(row), text_shown=bool(row["text_shown"]), has_transcript=bool(row["transcript"]))
    return view


@app.route("/api/assessment")
@login_required
def api_assessment():
    """The questions, and every sitting so far (newest first) with its answers."""
    runs = {}
    for row in store.assessments():
        if row["question_set"] != assess.QUESTION_SET:
            continue                     # another set of questions: not comparable
        r = runs.setdefault(row["run"], {"run": row["run"], "day": row["day"], "answers": []})
        r["answers"].append(_answer_view(row))
    return jsonify(questions=assess.QUESTIONS, question_set=assess.QUESTION_SET,
                   runs=sorted(runs.values(), key=lambda r: r["run"], reverse=True),
                   transcribes=transcriber.enabled)


@app.route("/api/assessment", methods=["POST"])
@login_required
def api_add_assessment():
    """One answer: keep the audio, write down what was said, count the words."""
    run = (request.form.get("run") or "").strip()
    question = request.form.get("question") or ""
    if not re.fullmatch(r"[0-9T:\-]{10,25}", run) or question not in assess.QUESTION_IDS:
        return jsonify(error="unknown run or question"), 400
    f = request.files.get("audio")
    mime = ((f.mimetype if f else "") or "").split(";")[0].strip().lower()
    ext = _AUDIO_TYPES.get(mime)
    if not ext:
        return jsonify(error="unsupported audio type"), 400
    blob = f.read(_MAX_ANSWER + 1)
    if not blob or len(blob) > _MAX_ANSWER:
        return jsonify(error="recording empty or too large"), 400

    def num(name, cast=float):
        try:
            v = request.form.get(name)
            return cast(v) if v not in (None, "") else None
        except ValueError:
            return None

    folder = Config.RECORDINGS_DIR / "assessments" / run.replace(":", "")
    folder.mkdir(parents=True, exist_ok=True)
    filename = f"{question}.{ext}"
    (folder / filename).write_bytes(blob)

    transcript, words = None, None
    if transcriber.enabled:
        try:
            transcript = transcriber.transcribe(blob, mime, filename, "", timeout=120)
            words = len(tokens(transcript))
        except STTError as exc:
            app.logger.warning("assessment transcription failed: %s", exc)
    cefr = None
    if transcript and judge.enabled:            # a baseline answer is the plainest evidence of level
        try:
            q = next(x for x in assess.QUESTIONS if x["id"] == question)
            cefr = json.dumps(judge.judge_cefr(q["text"], transcript, {
                "speech_s": num("speech_s"), "long_pauses": num("long_pauses", int)}))
        except Exception as exc:                # never lose the answer over its score
            app.logger.warning("assessment scoring failed: %s", exc)
    aid = store.add_assessment(
        run=run, question_set=assess.QUESTION_SET, question=question, filename=filename, mime=mime,
        answer_s=num("answer_s"), speech_s=num("speech_s"), pauses=num("pauses", int),
        long_pauses=num("long_pauses", int), longest_pause_s=num("longest_pause_s"),
        words=words, transcript=transcript, listens=num("listens", int),
        text_shown=1 if request.form.get("text_shown") == "1" else 0, cefr=cefr)
    row = next(r for r in store.assessments() if r["id"] == aid)
    return jsonify(answer=_answer_view(row), transcribed=transcript is not None)


def _assessment_row(aid):
    return next((r for r in store.assessments() if r["id"] == aid), None)


@app.route("/api/assessment/<int:aid>/audio")
@login_required
def api_assessment_audio(aid):
    row = _assessment_row(aid)
    path = row and Config.RECORDINGS_DIR / "assessments" / row["run"].replace(":", "") / row["filename"]
    if not path or not path.is_file():
        return jsonify(error="no recording"), 404
    resp = send_file(path, mimetype=row["mime"], conditional=True)
    resp.headers["Cache-Control"] = "private, no-cache"
    return resp


@app.route("/api/assessment/<int:aid>/transcript")
@login_required
def api_assessment_transcript(aid):
    """Only asked for when the user has chosen to see what was heard."""
    row = _assessment_row(aid)
    if not row:
        return jsonify(error="unknown answer"), 404
    return jsonify(text=row["transcript"] or "")


# ---------- time in use ----------

@app.route("/api/activity", methods=["POST"])
@login_required
def api_activity():
    """A heartbeat from the page: it was in use `ago_ms` ago, `speech_ms` spoken since the last one."""
    data = request.get_json(silent=True, force=True) or {}
    try:
        ago_ms = min(60_000.0, max(0.0, float(data.get("ago_ms") or 0)))
        speech_ms = int(min(300_000, max(0, float(data.get("speech_ms") or 0))))
    except (TypeError, ValueError):
        return jsonify(error="bad heartbeat"), 400
    store.add_heartbeat(ago_ms / 1000, speech_ms)
    return jsonify(ok=True)


# ---------- self-check ----------

def _sample_for_check(items):
    """A short sentence to read aloud in the check, and a longer word from it."""
    if not items:
        return None, None
    pool = [i["example"] for i in items if 6 <= len(tokens(i["example"])) <= 10] or [items[0]["example"]]
    sentence = min(pool, key=len)
    words = [w.lower() for w in tokens(sentence) if w.isalpha()]
    word = max(words, key=len) if words else None
    return sentence, word


@app.route("/api/selfcheck")
@login_required
def api_selfcheck():
    """What is set up on the server, and what the check should read."""
    _, items = load_content()
    c = Config
    sentence, word = _sample_for_check(items)
    tts = {"provider": speaker.provider}
    if speaker.provider == "openai":
        tts.update(model=c.OPENAI_TTS_MODEL, word_model=c.OPENAI_TTS_WORD_MODEL or c.OPENAI_TTS_MODEL,
                   voice=c.OPENAI_TTS_VOICE)
    elif speaker.provider == "azure":
        tts.update(voice=c.AZURE_TTS_VOICE)
    return jsonify(
        tts=tts,
        stt={"provider": transcriber.provider,
             "model": {"openai": c.OPENAI_STT_MODEL, "azure": "fast transcription"}.get(transcriber.provider)},
        judge={"provider": judge.provider if judge.enabled else None,
               "model": judge.text_model if judge.enabled else None},
        azure={"enabled": azure_enabled(), "region": c.AZURE_SPEECH_REGION or None},
        translation=translator.enabled,
        sample={"sentence": sentence, "word": word},
    )


@app.route("/api/selfcheck/tts", methods=["POST"])
@login_required
def api_selfcheck_tts():
    """Make a clip right now, without the cache, to see the speech service working."""
    text = ((request.get_json(silent=True) or {}).get("text") or "").strip()
    load_content()
    if not can_speak(text):
        return jsonify(error="text is not in the expression bank"), 404
    started = time.monotonic()
    try:
        audio, made_by = speaker.synthesise(text)
    except TTSError as exc:
        app.logger.warning("self-check: TTS failed for %r: %s", text, exc)
        return jsonify(error=str(exc)), 502
    resp = app.response_class(audio, mimetype="audio/mpeg")
    resp.headers["X-Made-By"] = made_by
    resp.headers["X-Took-Ms"] = str(round((time.monotonic() - started) * 1000))
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.route("/api/selfcheck/cache")
@login_required
def api_selfcheck_cache():
    """Single words that already have a clip on disk, for the page to listen through."""
    load_content()
    if not speaker.provider:
        return jsonify(words=[])
    words = []
    for w in sorted(t for t in _content_cache["speakable"] if " " not in t):
        path = speaker.cache_path(w)
        if path.exists():
            words.append({"text": w, "bytes": path.stat().st_size})
    return jsonify(words=words)


_CLIENT_EVENTS = {"bad_clip", "tts_fallback", "speech_failed", "selfcheck", "score_timing", "answer_upload",
                  "listen_timing", "listen_upload", "listen_audio"}


@app.route("/api/client-log", methods=["POST"])
@login_required
def api_client_log():
    """Problems only the page can see (a silent clip, a voice that would not speak), into the server log."""
    data = request.get_json(silent=True) or {}
    event = str(data.get("event") or "")
    if event not in _CLIENT_EVENTS:
        return jsonify(error="unknown event"), 400
    agent = request.user_agent.string or ""
    browser = next((b for b in ("Edg", "Chrome", "Firefox", "Safari") if b in agent), "?")
    log = app.logger.info if event in ("selfcheck", "score_timing", "listen_timing") else app.logger.warning
    log("page %s (%s): %r %s", event, browser,
        str(data.get("text") or "")[:120], str(data.get("detail") or "")[:300])
    return jsonify(ok=True)


@app.route("/api/translation/<item_id>")
@login_required
def api_translation(item_id):
    """Chinese translation of an item's example sentence, or with ?card=k of one of
    its recall pieces (units.cards_of)."""
    _, items = load_content()
    item = next((i for i in items if i["id"] == item_id), None)
    if item is None:
        return jsonify(error="unknown item"), 404
    text = item["example"]
    if request.args.get("card") is not None:
        try:
            text = item["cards"][int(request.args["card"])]["text"]
        except (ValueError, IndexError):
            return jsonify(error="unknown card"), 404
    cached = store.translation(text)
    if cached:
        return jsonify(zh=cached)
    if not translator.enabled:
        return jsonify(error="no translation provider configured"), 404
    try:
        return jsonify(zh=translator.translate(text))
    except TranslationError as exc:
        app.logger.warning("translation failed: %s", exc)
        return jsonify(error=f"translation failed: {exc}"), 502


@app.route("/api/compare", methods=["POST"])
@login_required
def api_compare():
    """How close each heard word is to its target, by dictionary phones.
    Body: {"pairs": [[target, heard], ...]}; null where either word is unknown."""
    pairs = (request.get_json(silent=True) or {}).get("pairs") or []
    out = []
    for pair in pairs[:30]:
        if not (isinstance(pair, list) and len(pair) == 2 and all(isinstance(w, str) for w in pair)):
            return jsonify(error="pairs must be [target, heard] strings"), 400
        target, heard = (w.strip()[:80] for w in pair)
        # a word, a hyphenated word or a few words
        ok = all(re.fullmatch(r"[A-Za-z0-9'’\-.,!? ]+", w) and len(w.split()) <= 6 for w in (target, heard))
        out.append(phone_compare.compare(target, heard) if ok else None)
    return jsonify(results=out)


@app.route("/api/ipa/<word>")
@login_required
def api_ipa(word):
    """IPA of one word: from the CMU dictionary, else made once by the model."""
    word = word.strip()
    if not word or len(word) > 40 or not re.fullmatch(r"[A-Za-z0-9'’\-]+", word):
        return jsonify(error="bad word"), 400
    try:
        found = pronouncer.ipa(word)
    except TranslationError as exc:
        app.logger.warning("IPA failed for %s: %s", word, exc)
        return jsonify(error=f"IPA failed: {exc}"), 502
    if not found:
        return jsonify(error="not in the dictionary and no model configured"), 404
    return jsonify(found)


@app.route("/api/speech-token")
@login_required
def api_speech_token():
    """Short-lived Azure Speech token, so the key never reaches the browser."""
    if not azure_enabled():
        return jsonify(error="Azure Speech is not configured"), 404
    url = (f"https://{Config.AZURE_SPEECH_REGION}.api.cognitive.microsoft.com"
           "/sts/v1.0/issueToken")
    req = urllib.request.Request(
        url, data=b"", method="POST",
        headers={"Ocp-Apim-Subscription-Key": Config.AZURE_SPEECH_KEY},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            token = resp.read().decode()
    except urllib.error.URLError as exc:
        return jsonify(error=f"token request failed: {exc}"), 502
    return jsonify(token=token, region=Config.AZURE_SPEECH_REGION)


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=9091, debug=True)
