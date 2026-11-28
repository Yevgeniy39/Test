"""FastAPI-приложение: API анализа + раздача фронтенда. Все данные остаются на этом компьютере."""
from __future__ import annotations

import io
import json
from pathlib import Path
from threading import Lock

import pandas as pd
from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import ai, demo
from .analyzer import analyze
from .categories import CATEGORIES
from .parser import StatementError, normalize, parse_statement
from .rules import load_rules, save_rules

ROOT = Path(__file__).resolve().parent.parent
FRONTEND = ROOT / "frontend"
MAX_UPLOAD = 20 * 1024 * 1024

app = FastAPI(title="Трекер подписок и скрытых трат", docs_url="/api/docs", redoc_url=None)

# Текущая выписка хранится только в памяти процесса (приложение локальное и однопользовательское).
_state: dict = {"raw": None, "mapping": None, "expenses": None, "source": None, "warnings": [], "info": {}}
_state_lock = Lock()


def _error(message: str, status: int = 400) -> HTTPException:
    return HTTPException(status_code=status, detail=message)


def _columns_payload(raw: pd.DataFrame) -> dict:
    return {"columns": list(raw.columns), "preview": raw.head(5).to_dict(orient="records")}


def _detect_currency(raw: pd.DataFrame) -> str | None:
    col = next((c for c in raw.columns if any(h in c.lower() for h in ("валют", "currency"))), None)
    if col is None:
        return None
    vals = raw[col].astype(str).str.strip().str.upper()
    vals = vals[vals.str.fullmatch(r"[A-Z]{3}")]
    return vals.mode().iloc[0] if len(vals) else None


def _load(raw: pd.DataFrame, mapping: dict, source: str, info: dict) -> dict:
    expenses, warnings = normalize(raw, mapping)
    info = {**info, "currency": _detect_currency(raw)}
    with _state_lock:
        _state.update(raw=raw, mapping=mapping, expenses=expenses, source=source, warnings=warnings, info=info)
    return _report()


def _report(start: str | None = None, end: str | None = None) -> dict:
    with _state_lock:
        expenses = _state["expenses"]
        if expenses is None:
            raise _error("Сначала загрузите выписку или демо-данные.", 404)
        meta = {"source": _state["source"], "warnings": _state["warnings"], "mapping": _state["mapping"],
                **_state["info"], **_columns_payload(_state["raw"])}
    rules = load_rules()
    result = analyze(expenses, rules, start, end)
    meta["anomaly_multiplier"] = rules["settings"]["anomaly_multiplier"]
    result["meta"] = meta
    return result


# ---------- API ----------

@app.post("/api/upload")
async def upload(file: UploadFile = File(...), mapping: str | None = Form(None)):
    data = await file.read(MAX_UPLOAD + 1)
    if len(data) > MAX_UPLOAD:
        raise _error("Файл больше 20 МБ.")
    name = file.filename or "выписка.csv"
    if not name.lower().endswith((".csv", ".txt", ".tsv")):
        raise _error("Поддерживаются только CSV-файлы (.csv, .txt, .tsv).")
    try:
        parsed = parse_statement(data)
        info = {"encoding": parsed.encoding, "delimiter": {"\t": "TAB"}.get(parsed.delimiter, parsed.delimiter),
                "rows": len(parsed.raw)}
        if mapping:
            chosen = json.loads(mapping)
            return _load(parsed.raw, {**parsed.mapping, **chosen}, name, info)
        if parsed.needs_mapping:
            return JSONResponse({"needs_mapping": True, "guess": parsed.mapping, "source": name,
                                 **info, **_columns_payload(parsed.raw)})
        return _load(parsed.raw, parsed.mapping, name, info)
    except StatementError as exc:
        raise _error(str(exc)) from exc
    except json.JSONDecodeError as exc:
        raise _error("Некорректное сопоставление колонок.") from exc


class MappingIn(BaseModel):
    date: str
    amount: str
    description: str
    credit: str | None = None


@app.post("/api/remap")
def remap(m: MappingIn):
    with _state_lock:
        raw, source, info = _state["raw"], _state["source"], _state["info"]
    if raw is None:
        raise _error("Нет загруженной выписки.", 404)
    try:
        return _load(raw, m.model_dump(), source, info)
    except StatementError as exc:
        raise _error(str(exc)) from exc


@app.post("/api/demo")
def load_demo():
    raw = demo.generate()
    data = demo.to_csv_bytes(raw)
    parsed = parse_statement(data)
    return _load(parsed.raw, parsed.mapping, "Демо-выписка",
                 {"encoding": parsed.encoding, "delimiter": parsed.delimiter, "rows": len(parsed.raw)})


@app.get("/api/demo.csv")
def demo_csv():
    return Response(demo.to_csv_bytes(demo.generate()), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="demo_statement.csv"'})


@app.get("/api/status")
def status():
    return {"loaded": _state["expenses"] is not None}


@app.get("/api/analysis")
def analysis(start: str | None = None, end: str | None = None):
    return _report(start, end)


class CategoryRule(BaseModel):
    merchant_key: str
    category: str | None  # None — удалить правило


@app.post("/api/rules/category")
def set_category(rule: CategoryRule):
    if rule.category is not None and rule.category not in CATEGORIES:
        raise _error("Неизвестная категория.")
    rules = load_rules()
    if rule.category is None:
        rules["category_overrides"].pop(rule.merchant_key, None)
    else:
        rules["category_overrides"][rule.merchant_key] = rule.category
    save_rules(rules)
    return {"ok": True}


class SubscriptionFlag(BaseModel):
    merchant_key: str
    is_subscription: bool


@app.post("/api/rules/subscription")
def set_subscription(flag: SubscriptionFlag):
    rules = load_rules()
    keys = set(rules["not_subscription"])
    (keys.discard if flag.is_subscription else keys.add)(flag.merchant_key)
    rules["not_subscription"] = sorted(keys)
    save_rules(rules)
    return {"ok": True}


@app.get("/api/rules")
def get_rules():
    return load_rules()


@app.delete("/api/rules")
def reset_rules():
    rules = load_rules()
    rules["category_overrides"], rules["not_subscription"] = {}, []
    save_rules(rules)
    return {"ok": True}


@app.get("/api/export")
def export(fmt: str = Query("csv", pattern="^(csv|json)$"), start: str | None = None, end: str | None = None):
    report = _report(start, end)
    if fmt == "json":
        report.pop("meta", None)
        body = json.dumps(report, ensure_ascii=False, indent=2).encode("utf-8")
        return Response(body, media_type="application/json",
                        headers={"Content-Disposition": 'attachment; filename="report.json"'})
    tx = pd.DataFrame(report["transactions"])
    tx = tx.rename(columns={"date": "Дата", "description": "Описание", "merchant": "Получатель",
                            "category": "Категория", "amount": "Сумма", "is_subscription": "Подписка",
                            "anomaly": "Аномалия"})
    tx["Подписка"] = tx["Подписка"].map({True: "да", False: ""})
    tx = tx[["Дата", "Описание", "Получатель", "Категория", "Сумма", "Подписка", "Аномалия"]]
    buf = io.StringIO()
    tx.to_csv(buf, sep=";", index=False, decimal=",")
    return Response(buf.getvalue().encode("utf-8-sig"), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="transactions_report.csv"'})


# ---------- ИИ-ассистент (OpenRouter) ----------

def _ai_call(fn, *args):
    try:
        return fn(*args)
    except ai.AIError as exc:
        raise _error(str(exc), 502) from exc


@app.get("/api/ai/status")
def ai_status():
    return ai.status()


class AISettings(BaseModel):
    key: str | None = None
    model: str | None = None


@app.post("/api/ai/settings")
def ai_settings(s: AISettings):
    try:
        ai.save_settings(s.key, s.model)
    except ai.AIError as exc:
        raise _error(str(exc)) from exc
    return ai.status()


@app.get("/api/ai/models")
def ai_models():
    return {"models": _ai_call(ai.list_models), "current": ai.get_model()}


class AIQuestion(BaseModel):
    question: str
    history: list[dict] = []
    start: str | None = None
    end: str | None = None


@app.post("/api/ai/ask")
def ai_ask(q: AIQuestion):
    report = _report(q.start, q.end)
    return {"answer": _ai_call(ai.ask, report, q.question, q.history), "model": ai.get_model()}


class AIPeriod(BaseModel):
    start: str | None = None
    end: str | None = None


@app.post("/api/ai/categorize")
def ai_categorize(p: AIPeriod):
    return {"suggestions": _ai_call(ai.suggest_categories, _report(p.start, p.end))}


class BulkCategoryRules(BaseModel):
    rules: list[CategoryRule]


@app.post("/api/rules/category/bulk")
def set_categories(body: BulkCategoryRules):
    rules = load_rules()
    for r in body.rules:
        if r.category not in CATEGORIES:
            raise _error(f"Неизвестная категория: {r.category}")
        rules["category_overrides"][r.merchant_key] = r.category
    save_rules(rules)
    return {"ok": True, "count": len(body.rules)}


# ---------- фронтенд ----------

@app.get("/", include_in_schema=False)
def index():
    return FileResponse(FRONTEND / "index.html")


app.mount("/", StaticFiles(directory=FRONTEND), name="frontend")
