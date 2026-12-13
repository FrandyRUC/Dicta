import importlib
import os

import pytest


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE", str(tmp_path / "t.db"))
    monkeypatch.delenv("DICTA_PASSWORD", raising=False)
    monkeypatch.delenv("AZURE_SPEECH_KEY", raising=False)
    import config
    import app as app_module
    importlib.reload(config)
    importlib.reload(app_module)
    app_module.app.config["TESTING"] = True
    return app_module.app.test_client()


def test_items_and_attempt_flow(client):
    data = client.get("/api/items").get_json()
    assert data["engine"] == "browser"
    item = data["items"][0]
    assert item["status"] == "new"

    r = client.post("/api/attempts", json={
        "item_id": item["id"], "engine": "browser", "score": 90,
        "problem_words": ["Architecture"],
    })
    assert r.status_code == 200

    again = {i["id"]: i for i in client.get("/api/items").get_json()["items"]}[item["id"]]
    assert again["attempts"] == 1 and again["best"] == 90
    # one good day is not enough for "mastered"
    assert again["status"] == "learning"

    progress = client.get("/api/progress").get_json()
    assert progress["totals"]["practised"] == 1
    assert progress["problem_words"] == [{"word": "architecture", "count": 1}]
    assert progress["today"] == 1


def test_attempt_validation(client):
    item_id = client.get("/api/items").get_json()["items"][0]["id"]
    assert client.post("/api/attempts", json={"item_id": "nope", "engine": "browser", "score": 1}).status_code == 400
    assert client.post("/api/attempts", json={"item_id": item_id, "engine": "x", "score": 1}).status_code == 400
    assert client.post("/api/attempts", json={"item_id": item_id, "engine": "azure", "score": 150}).status_code == 400


def test_speech_token_needs_config(client):
    assert client.get("/api/speech-token").status_code == 404


def test_password_gate(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE", str(tmp_path / "t.db"))
    monkeypatch.setenv("DICTA_PASSWORD", "secret")
    import config
    import app as app_module
    importlib.reload(config)
    importlib.reload(app_module)
    c = app_module.app.test_client()
    assert c.get("/api/items").status_code == 401
    assert c.get("/").status_code == 302
    c.post("/login", data={"password": "wrong"})
    assert c.get("/api/items").status_code == 401
    c.post("/login", data={"password": "secret"})
    assert c.get("/api/items").status_code == 200
    os.environ.pop("DICTA_PASSWORD", None)
