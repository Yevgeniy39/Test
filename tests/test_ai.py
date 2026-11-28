"""Тесты ИИ-ассистента с фиктивным сервером OpenRouter (реальные запросы не уходят)."""
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest
from fastapi.testclient import TestClient

from backend import ai, rules


class FakeOpenRouter(BaseHTTPRequestHandler):
    requests: list = []
    reply = "Ответ"
    status = 200

    def log_message(self, *a):
        pass

    def _send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        FakeOpenRouter.requests.append(("GET", self.path, dict(self.headers), None))
        self._send(200, {"data": [{"id": "anthropic/claude-sonnet-4.5", "name": "Claude Sonnet 4.5",
                                   "pricing": {"prompt": "0.000003", "completion": "0.000015"}}]})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        FakeOpenRouter.requests.append(("POST", self.path, dict(self.headers), body))
        if FakeOpenRouter.status != 200:
            return self._send(FakeOpenRouter.status, {"error": {"message": "nope"}})
        self._send(200, {"choices": [{"message": {"content": FakeOpenRouter.reply}}]})


@pytest.fixture
def fake(tmp_path, monkeypatch):
    srv = HTTPServer(("127.0.0.1", 0), FakeOpenRouter)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    monkeypatch.setattr(ai, "API_URL", f"http://127.0.0.1:{srv.server_port}")
    monkeypatch.setattr(ai, "ENV_PATH", tmp_path / ".env")
    monkeypatch.setattr(rules, "RULES_PATH", tmp_path / "rules.json")
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
    monkeypatch.delenv("OPENROUTER_MODEL", raising=False)
    FakeOpenRouter.requests, FakeOpenRouter.reply, FakeOpenRouter.status = [], "Ответ", 200
    yield FakeOpenRouter
    srv.shutdown()


def client():
    from backend.main import app
    c = TestClient(app)
    c.post("/api/demo")
    return c


KEY = "sk-or-v1-" + "a" * 64


def test_not_configured(fake):
    c = client()
    assert c.get("/api/ai/status").json()["configured"] is False
    r = c.post("/api/ai/ask", json={"question": "Где сэкономить?"})
    assert r.status_code == 502 and "ключ" in r.json()["detail"]


def test_settings_and_ask(fake):
    c = client()
    assert c.post("/api/ai/settings", json={"key": "bad key!"}).status_code == 400
    st = c.post("/api/ai/settings", json={"key": KEY, "model": "openai/gpt-4o-mini"}).json()
    assert st == {"configured": True, "key_hint": "…aaaa", "key_from_env": False, "model": "openai/gpt-4o-mini"}
    assert ai.ENV_PATH.read_text().count(KEY) == 1

    fake.reply = "**Netflix** — 999 ₽ в месяц"
    r = c.post("/api/ai/ask", json={"question": "Какие подписки лишние?", "history": [{"role": "user", "content": "привет"}]}).json()
    assert r["answer"].startswith("**Netflix**")
    method, path, headers, body = fake.requests[-1]
    assert path == "/chat/completions" and headers["Authorization"] == f"Bearer {KEY}"
    assert body["model"] == "openai/gpt-4o-mini"
    sent = json.dumps(body, ensure_ascii=False)
    # В модель уходит сводка, а не сырые строки выписки
    assert "Netflix" in sent and "subscriptions" in sent
    assert "Оплата товаров и услуг" not in sent and "код " not in sent and "*2824" not in sent
    assert body["messages"][-1]["content"] == "Какие подписки лишние?"


def test_models_and_errors(fake):
    c = client()
    c.post("/api/ai/settings", json={"key": KEY})
    m = c.get("/api/ai/models").json()
    assert m["models"][0]["id"] == "anthropic/claude-sonnet-4.5" and m["models"][0]["price_in"] == pytest.approx(3.0)
    fake.status = 401
    r = c.post("/api/ai/ask", json={"question": "?"})
    assert r.status_code == 502 and "не принят" in r.json()["detail"]
    fake.status = 402
    assert "средств" in c.post("/api/ai/ask", json={"question": "?"}).json()["detail"]


def test_categorize_and_bulk_apply(fake):
    c = client()
    c.post("/api/ai/settings", json={"key": KEY})
    report = c.get("/api/analysis").json()
    other = sorted({t["merchant_key"] for t in report["transactions"] if t["category"] == "Прочее"})
    assert other, "в демо должны быть операции в «Прочем»"
    fake.reply = "```json\n" + json.dumps(
        [{"key": other[0], "category": "Покупки и маркетплейсы", "reason": "магазин"},
         {"key": "выдуманный", "category": "Прочее"},
         {"key": other[-1], "category": "Несуществующая"}], ensure_ascii=False) + "\n```"
    sug = c.post("/api/ai/categorize", json={}).json()["suggestions"]
    assert [s["merchant_key"] for s in sug] == [other[0]]
    assert c.post("/api/rules/category/bulk", json={"rules": [{"merchant_key": other[0], "category": sug[0]["suggested"]}]}).json()["count"] == 1
    after = c.get("/api/analysis").json()
    assert all(t["category"] == "Покупки и маркетплейсы" for t in after["transactions"] if t["merchant_key"] == other[0])

    fake.reply = "Не знаю"
    assert c.post("/api/ai/categorize", json={}).status_code == 502


def test_markdown_free_text_is_not_trusted_in_categories(fake):
    assert ai._extract_json_array('Вот: [{"key":"a","category":"Прочее"}] готово') == [{"key": "a", "category": "Прочее"}]
