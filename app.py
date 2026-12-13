import functools
import hmac
import urllib.error
import urllib.request

from flask import Flask, jsonify, redirect, render_template, request, send_file, session, url_for

from config import Config
from db import Store, item_status
from parser import parse_file, tokens
from tts import Speaker, TTSError

app = Flask(__name__)
app.config.from_object(Config)
store = Store(Config.DATABASE, Config.TIMEZONE)
speaker = Speaker(Config)

_content_cache = {"mtime": None, "sections": [], "items": [], "speakable": set()}


def load_content():
    """Parse the content file, re-reading it whenever it changes on disk."""
    path = Config.CONTENT_FILE
    mtime = path.stat().st_mtime
    if _content_cache["mtime"] != mtime:
        sections, items = parse_file(path)
        speakable = set()
        for i in items:
            speakable.add(i["example"].strip())
            speakable.add(i["expression"].strip())
            speakable.update(w.lower() for w in tokens(i["example"]))
            speakable.update(w.lower() for w in tokens(i["expression"]))
        _content_cache.update(mtime=mtime, sections=sections, items=items, speakable=speakable)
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


@app.route("/api/items")
@login_required
def api_items():
    sections, items = load_content()
    stats = store.item_stats(Config.MASTERY_SCORE)
    now = store.now()
    out = []
    for item in items:
        s = stats.get(item["id"])
        out.append({
            **item,
            "status": item_status(s, Config.MASTERY_DAYS, Config.REVIEW_AFTER_DAYS, now),
            "attempts": s["attempts"] if s else 0,
            "best": round(s["best"]) if s else None,
            "last": round(s["last"]) if s else None,
        })
    return jsonify(
        sections=sections,
        items=out,
        engine="azure" if azure_enabled() else "browser",
        tts=speaker.provider,
        tts_version=speaker.version,
        mastery={"score": Config.MASTERY_SCORE, "days": Config.MASTERY_DAYS},
    )


def _number(value, low=0.0, high=100.0):
    if value is None:
        return None
    value = float(value)
    if not low <= value <= high:
        raise ValueError(value)
    return value


@app.route("/api/attempts", methods=["POST"])
@login_required
def api_attempt():
    data = request.get_json(silent=True) or {}
    _, items = load_content()
    if data.get("item_id") not in {i["id"] for i in items}:
        return jsonify(error="unknown item"), 400
    if data.get("engine") not in ("azure", "browser"):
        return jsonify(error="unknown engine"), 400
    try:
        fields = {k: _number(data.get(k)) for k in
                  ("score", "accuracy", "fluency", "completeness", "prosody")}
    except (TypeError, ValueError):
        return jsonify(error="scores must be 0-100"), 400
    if fields["score"] is None:
        return jsonify(error="score required"), 400
    words = [str(w)[:40] for w in (data.get("problem_words") or [])][:50]
    store.add_attempt(data["item_id"], data["engine"], problem_words=words, **fields)
    return jsonify(ok=True)


@app.route("/api/progress")
@login_required
def api_progress():
    sections, items = load_content()
    stats = store.item_stats(Config.MASTERY_SCORE)
    now = store.now()
    by_section = {s["number"]: {**s, "total": 0, "mastered": 0, "practised": 0}
                  for s in sections}
    totals = {"total": 0, "mastered": 0, "practised": 0, "review": 0}
    for item in items:
        st = item_status(stats.get(item["id"]), Config.MASTERY_DAYS,
                         Config.REVIEW_AFTER_DAYS, now)
        sec = by_section[item["section"]]
        for bucket in (sec, totals):
            bucket["total"] += 1
            bucket["mastered"] += st in ("mastered", "review")
            bucket["practised"] += st != "new"
        totals["review"] += st == "review"
    return jsonify(
        totals=totals,
        sections=list(by_section.values()),
        problem_words=[{"word": w, "count": c} for w, c in store.problem_words()],
        today=store.today_count(),
    )


@app.route("/api/tts")
@login_required
def api_tts():
    """mp3 of a sentence, an expression or a single word from the content."""
    text = (request.args.get("text") or "").strip()
    load_content()
    if text not in _content_cache["speakable"] and text.lower() not in _content_cache["speakable"]:
        return jsonify(error="text is not in the expression bank"), 404
    if not speaker.provider:
        return jsonify(error="no speech provider configured"), 404
    try:
        path = speaker.audio_file(text)
    except TTSError as exc:
        app.logger.warning("TTS failed: %s", exc)
        return jsonify(error=f"speech failed: {exc}"), 502
    mimetype = "audio/wav" if path.suffix == ".wav" else "audio/mpeg"
    resp = send_file(path, mimetype=mimetype, conditional=True, etag=True)
    # Revalidate every time (a cheap 304 when unchanged), so a regenerated clip
    # is never shadowed by an old copy in the browser cache.
    resp.headers["Cache-Control"] = "private, no-cache"
    return resp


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
