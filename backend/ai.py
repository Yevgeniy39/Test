"""ИИ-ассистент через OpenRouter (https://openrouter.ai).

Приватность: в модель уходят только агрегаты (KPI, суммы по категориям и месяцам, список подписок,
крупнейшие получатели с суммами). Исходные строки выписки, номера карт и коды операций не отправляются.
Ключ хранится в .env в корне проекта (файл в .gitignore) или в переменной окружения OPENROUTER_API_KEY.
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from collections import defaultdict
from pathlib import Path

from .categories import CATEGORIES, OTHER

ROOT = Path(__file__).resolve().parent.parent
ENV_PATH = ROOT / ".env"
API_URL = os.environ.get("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1")
DEFAULT_MODEL = "anthropic/claude-sonnet-5.5"
TIMEOUT = 90


class AIError(RuntimeError):
    """Понятная пользователю ошибка ИИ."""


# ---------- настройки (.env) ----------

def _read_env() -> dict[str, str]:
    out: dict[str, str] = {}
    try:
        for line in ENV_PATH.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                out[k.strip()] = v.strip().strip('"').strip("'")
    except FileNotFoundError:
        pass
    return out


def _write_env(updates: dict[str, str | None]) -> None:
    env = _read_env()
    for k, v in updates.items():
        if v is None:
            env.pop(k, None)
        else:
            env[k] = v
    ENV_PATH.write_text("".join(f"{k}={v}\n" for k, v in env.items()), encoding="utf-8")
    try:
        os.chmod(ENV_PATH, 0o600)
    except OSError:
        pass


def get_key() -> str | None:
    return os.environ.get("OPENROUTER_API_KEY") or _read_env().get("OPENROUTER_API_KEY") or None


def get_model() -> str:
    return os.environ.get("OPENROUTER_MODEL") or _read_env().get("OPENROUTER_MODEL") or DEFAULT_MODEL


def save_settings(key: str | None = None, model: str | None = None) -> None:
    updates: dict[str, str | None] = {}
    if key is not None:
        key = key.strip()
        if key and not re.fullmatch(r"[A-Za-z0-9_\-]{20,200}", key):
            raise AIError("Ключ выглядит некорректно. Скопируйте его целиком со страницы openrouter.ai/keys.")
        updates["OPENROUTER_API_KEY"] = key or None
    if model is not None:
        model = model.strip()
        if model and not re.fullmatch(r"[\w.\-:/]{3,120}", model):
            raise AIError("Некорректное название модели.")
        updates["OPENROUTER_MODEL"] = model or None
    _write_env(updates)


def status() -> dict:
    key = get_key()
    return {
        "configured": bool(key),
        "key_hint": f"…{key[-4:]}" if key else None,
        "key_from_env": bool(os.environ.get("OPENROUTER_API_KEY")),
        "model": get_model(),
    }


# ---------- HTTP ----------

def _request(method: str, path: str, payload: dict | None = None, key: str | None = None) -> dict:
    key = key or get_key()
    if not key:
        raise AIError("ИИ не настроен: добавьте ключ OpenRouter в настройках ассистента.")
    req = urllib.request.Request(
        f"{API_URL}{path}",
        data=json.dumps(payload).encode("utf-8") if payload is not None else None,
        method=method,
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "X-Title": "Subscription Tracker",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        try:
            detail = json.loads(exc.read().decode("utf-8")).get("error", {}).get("message", "")
        except Exception:  # noqa: BLE001
            detail = ""
        hints = {
            401: "Ключ OpenRouter не принят — проверьте его в настройках.",
            402: "На балансе OpenRouter недостаточно средств — пополните его на openrouter.ai/credits "
                 "или выберите в настройках бесплатную модель (с «:free» в названии).",
            404: f"Модель «{get_model()}» не найдена — выберите другую в настройках.",
            429: "OpenRouter перегружен или превышен лимит запросов (у бесплатных моделей он низкий) — "
                 "подождите минуту или выберите другую модель.",
        }
        raise AIError(hints.get(exc.code, f"OpenRouter вернул ошибку {exc.code}.") + (f" ({detail})" if detail else "")) from exc
    except (urllib.error.URLError, TimeoutError) as exc:
        raise AIError("Не удалось связаться с OpenRouter. Проверьте интернет.") from exc


def list_models() -> list[dict]:
    data = _request("GET", "/models")
    models = []
    for m in data.get("data", []):
        pricing = m.get("pricing") or {}
        try:
            price_in = float(pricing.get("prompt", 0)) * 1e6
            price_out = float(pricing.get("completion", 0)) * 1e6
        except (TypeError, ValueError):
            price_in = price_out = None
        models.append({"id": m.get("id"), "name": m.get("name") or m.get("id"),
                       "price_in": price_in, "price_out": price_out})
    models.sort(key=lambda m: m["id"])
    return models


def complete(messages: list[dict], max_tokens: int = 3000, temperature: float = 0.3) -> str:
    data = _request("POST", "/chat/completions", {
        "model": get_model(),
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": temperature,
    })
    if data.get("error"):
        raise AIError(f"OpenRouter: {data['error'].get('message', 'неизвестная ошибка')}")
    try:
        choice = data["choices"][0]
        content = choice["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise AIError("Модель вернула пустой ответ.") from exc
    if isinstance(content, list):  # некоторые модели отдают список частей
        content = "".join(p.get("text", "") for p in content if isinstance(p, dict))
    if not content or not content.strip():
        raise AIError("Модель вернула пустой ответ.")
    content = content.strip()
    if choice.get("finish_reason") == "length":
        content += "\n\n_(ответ обрезан по лимиту длины — попросите продолжить)_"
    return content


# ---------- контекст для модели ----------

def build_context(report: dict, top_merchants: int = 30) -> dict:
    """Компактная сводка без исходных строк выписки."""
    by_merchant: dict[str, dict] = defaultdict(lambda: {"amount": 0.0, "count": 0})
    for t in report["transactions"]:
        m = by_merchant[t["merchant"]]
        m["amount"] += t["amount"]
        m["count"] += 1
        m["category"] = t["category"]
    top = sorted(by_merchant.items(), key=lambda kv: -kv[1]["amount"])[:top_merchants]
    return {
        "currency": (report.get("meta") or {}).get("currency"),
        "period": report["period"],
        "kpi": report["kpi"],
        "categories": [{k: c[k] for k in ("category", "amount", "count")} for c in report["categories"]],
        "months": report["months"],
        "subscriptions": [
            {k: s[k] for k in ("name", "period_label", "last_amount", "monthly_amount", "yearly_amount",
                               "count", "last_date", "next_date", "active", "price_change")}
            for s in report["subscriptions"]
        ],
        "top_merchants": [{"name": n, "amount": round(v["amount"], 2), "count": v["count"], "category": v["category"]}
                          for n, v in top],
        "large_purchases": [{"date": a["date"], "merchant": a["merchant"], "amount": a["amount"], "category": a["category"]}
                            for a in report["anomalies"][:10]],
    }


SYSTEM_PROMPT = """Ты — финансовый помощник внутри приложения «Трекер подписок и скрытых трат».
Тебе дана сводка расходов пользователя из банковской выписки (JSON). Поступления в ней не учтены.
Отвечай по-русски, конкретно и по делу, опираясь только на эти данные:
- называй конкретных получателей, суммы и даты из сводки, считай в валюте сводки;
- когда советуешь сэкономить, оценивай экономию в месяц и в год;
- не выдумывай траты, которых нет в данных; если данных не хватает — так и скажи;
- регулярный перевод частному лицу может быть арендой или долгом — не называй его «лишней подпиской» без оговорки;
- формат: короткие абзацы и маркированные списки, **жирным** только ключевые цифры; без таблиц и заголовков крупнее ###;
- длина — до 250 слов, если пользователь не просит подробнее."""


def ask(report: dict, question: str, history: list[dict] | None = None) -> str:
    question = question.strip()
    if not question:
        raise AIError("Напишите вопрос.")
    context = json.dumps(build_context(report), ensure_ascii=False)
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": f"Сводка моих расходов:\n```json\n{context}\n```"},
        {"role": "assistant", "content": "Сводку получил. Что хотите узнать?"},
    ]
    for h in (history or [])[-6:]:
        if h.get("role") in ("user", "assistant") and isinstance(h.get("content"), str):
            messages.append({"role": h["role"], "content": h["content"][:4000]})
    messages.append({"role": "user", "content": question[:2000]})
    return complete(messages)


# ---------- категоризация «Прочего» ----------

CATEGORIZE_PROMPT = """Ты классифицируешь получателей платежей из банковской выписки по категориям.
Допустимые категории: {cats}.
Для каждого получателя выбери одну категорию. Если не уверен — «{other}».
Ответь ТОЛЬКО JSON-массивом без пояснений вокруг, формат:
[{{"key": "<ключ получателя как во входных данных>", "category": "<категория>", "reason": "<до 8 слов почему>"}}]"""


def _extract_json_array(text: str) -> list:
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip())
    start, end = text.find("["), text.rfind("]")
    if start < 0 or end <= start:
        raise AIError("Модель ответила не в формате JSON — попробуйте ещё раз или другую модель.")
    try:
        return json.loads(text[start:end + 1])
    except json.JSONDecodeError as exc:
        raise AIError("Модель ответила не в формате JSON — попробуйте ещё раз или другую модель.") from exc


def suggest_categories(report: dict, limit: int = 60) -> list[dict]:
    groups: dict[str, dict] = {}
    for t in report["transactions"]:
        if t["category"] != OTHER or t["category_source"] == "rule":
            continue
        g = groups.setdefault(t["merchant_key"], {"key": t["merchant_key"], "name": t["merchant"],
                                                  "example": t["merchant"], "amount": 0.0, "count": 0})
        g["amount"] += t["amount"]
        g["count"] += 1
    items = sorted(groups.values(), key=lambda g: -g["amount"])[:limit]
    if not items:
        return []
    payload = [{"key": g["key"], "name": g["name"], "avg_amount": round(g["amount"] / g["count"], 2)} for g in items]
    allowed = [c for c in CATEGORIES]
    raw = complete([
        {"role": "system", "content": CATEGORIZE_PROMPT.format(cats=", ".join(f"«{c}»" for c in allowed), other=OTHER)},
        {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
    ], max_tokens=2000, temperature=0)
    by_key = {g["key"]: g for g in items}
    out = []
    for row in _extract_json_array(raw):
        if not isinstance(row, dict):
            continue
        key, cat = row.get("key"), row.get("category")
        if key in by_key and cat in allowed and cat != OTHER:
            g = by_key[key]
            out.append({"merchant_key": key, "name": g["name"], "count": g["count"], "amount": round(g["amount"], 2),
                        "suggested": cat, "reason": str(row.get("reason", ""))[:120]})
    return out
