"""Пользовательские правила: хранятся локально в data/rules.json."""
from __future__ import annotations

import json
import threading
from pathlib import Path

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
RULES_PATH = DATA_DIR / "rules.json"

DEFAULT_RULES = {
    "category_overrides": {},   # ключ мерчанта -> категория
    "not_subscription": [],     # ключи мерчантов, снятые пользователем с подписок
    "settings": {
        "amount_tolerance": 0.10,     # допуск по сумме для подписок (±10%)
        "anomaly_multiplier": 3.0,    # «крупная» трата: ≥ N × средний чек
        "top_n": 5,                   # Топ-N крупнейших трат
    },
}

_lock = threading.Lock()


def load_rules(path: Path | None = None) -> dict:
    path = path or RULES_PATH
    with _lock:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            data = {}
    rules = json.loads(json.dumps(DEFAULT_RULES))
    rules["category_overrides"].update(data.get("category_overrides", {}))
    rules["not_subscription"] = sorted(set(data.get("not_subscription", [])))
    rules["settings"].update(data.get("settings", {}))
    return rules


def save_rules(rules: dict, path: Path | None = None) -> None:
    path = path or RULES_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with _lock:
        tmp.write_text(json.dumps(rules, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(path)
