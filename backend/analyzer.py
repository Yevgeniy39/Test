"""Анализ расходов: нормализация мерчантов, детектор подписок, категории, аномалии, KPI."""
from __future__ import annotations

import re
from dataclasses import dataclass

import pandas as pd

from .categories import CATEGORIES, OTHER, SUBSCRIPTIONS, TRANSFERS, categorize, looks_like_subscription_service

# ---------- нормализация названий ----------

_NOISE_WORDS = {
    "rus", "ru", "russia", "rf", "moscow", "moskva", "москва", "spb", "sankt-peterburg", "санкт-петербург", "г",
    "gorod", "kz", "kaz", "almaty", "алматы", "astana", "астана", "nl", "ie", "us", "usa", "gb", "lu", "cy",
    "amsterdam", "dublin", "luxembourg", "london", "limassol", "ooo", "ооо", "ип", "ao", "ао", "pao", "пао",
    "llc", "ltd", "inc", "bv", "b.v", "sarl", "se", "stockholm", "san", "francisco", "ca", "de", "berlin",
    "moskow", "tc", "тц", "карта", "card", "мск", "www", "com", "net", "org", "io",
}
_PATTERNS = [
    re.compile(r"https?://"),
    re.compile(r"\b\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?\b"),        # даты
    re.compile(r"\b\d{1,2}:\d{2}(?::\d{2})?\b"),                     # время
    re.compile(r"[*xх]{1,}\d{2,}", re.IGNORECASE),                    # маски карт *1234
    re.compile(r"\b(?:auth|rrn|ref|код|terminal|терм|term|id|№)\s*[:#№]?\s*\w*\d\w*\b", re.IGNORECASE),
    re.compile(r"\b\w*\d\w*\b"),                                      # токены с цифрами (коды, номера)
    re.compile(r"\.(?:com|ru|net|org|io|kz|me|tv|ai)\b", re.IGNORECASE),             # домены
]


def _strip_noise(text: str) -> str:
    s = str(text).replace("ё", "е").replace("Ё", "Е")
    for p in _PATTERNS:
        s = p.sub(" ", s)
    s = re.sub(r"\.(?!\w)|(?<!\w)\.", " ", s)              # точки по краям слов
    s = re.sub(r"[*_/\\|#\"'«»()\[\],;:!+=<>-]", " ", s)
    tokens = [t for t in s.split() if t.lower() not in _NOISE_WORDS and len(t) > 1]
    return " ".join(tokens)


# Общие фразы, которые не различают получателей (для переводов важно, КОМУ).
_GENERIC_PHRASES = re.compile(
    r"\b(?:перевод(?:\s+(?:по\s+номеру\s+телефона|по\s+сбп|с\s+карты\s+на\s+карту|на\s+карту|клиенту))?|"
    r"оплата\s+товаров\s+и\s+услуг|покупка|списание)\b",
    re.IGNORECASE,
)


def merchant_key(description: str) -> str:
    base = _GENERIC_PHRASES.sub(" ", str(description))
    tokens = _strip_noise(base).lower().split() or _strip_noise(description).lower().split()
    return " ".join(tokens[:3]) or str(description).strip().lower()


def display_name(description: str) -> str:
    is_transfer = re.match(r"\s*перевод", str(description), re.IGNORECASE)
    base = _GENERIC_PHRASES.sub(" ", str(description)) if is_transfer else str(description)
    tokens = _strip_noise(base).split() or _strip_noise(description).split()
    name = " ".join(tokens[:4]) or str(description).strip()
    name = name if any(c.islower() for c in name) else name.title()
    return f"Перевод → {name}" if is_transfer else name


# ---------- детектор подписок ----------

@dataclass(frozen=True)
class Period:
    code: str
    label: str
    days: float
    lo: int
    hi: int
    min_count: int
    grace_days: int


PERIODS = (
    Period("weekly", "Еженедельно", 7, 6, 8, 3, 4),
    Period("monthly", "Ежемесячно", 30.44, 26, 34, 2, 10),
    Period("yearly", "Ежегодно", 365.25, 350, 380, 2, 30),
)
MONTHLY_FACTOR = {"weekly": 52 / 12, "monthly": 1.0, "yearly": 1 / 12}


def _next_date(last: pd.Timestamp, period: Period) -> pd.Timestamp:
    if period.code == "monthly":
        return last + pd.DateOffset(months=1)
    if period.code == "yearly":
        return last + pd.DateOffset(years=1)
    return last + pd.Timedelta(days=7)


def _detect_group(g: pd.DataFrame, tolerance: float) -> dict | None:
    g = g.sort_values("date")
    # Одна дата — одно списание (повторный клик / разбивка платежа не должны ломать интервалы).
    daily = g.groupby(g["date"].dt.normalize())["amount"].sum()
    if len(daily) < 2:
        return None
    dates = daily.index
    amounts = daily.to_numpy()
    intervals = pd.Series(dates).diff().dt.days.dropna().to_numpy()
    median_amount = float(pd.Series(amounts).median())
    amount_ok = (abs(amounts - median_amount) <= tolerance * median_amount).mean()
    # Смена тарифа: ряд из двух стабильных участков (например, 299 → 399).
    jumps = [i for i in range(1, len(amounts)) if abs(amounts[i] - amounts[i - 1]) > tolerance * amounts[i - 1]]
    one_price_change = len(jumps) == 1 and len(amounts) >= 3 and len(amounts) - jumps[0] >= 1
    if amount_ok < 0.7 and not one_price_change:
        return None
    price_change = None
    if len(jumps) == 1:
        before, after = float(amounts[jumps[0] - 1]), float(amounts[-1])
        price_change = {"from": round(before, 2), "to": round(after, 2), "date": dates[jumps[0]].date().isoformat()}
    for period in PERIODS:
        if len(daily) < period.min_count:
            continue
        share = ((intervals >= period.lo) & (intervals <= period.hi)).mean()
        if share < 0.75:
            continue
        known_service = looks_like_subscription_service(g["description"].iloc[-1])
        # Два совпадения — слабый сигнал: требуем известный сервис или почти одинаковую сумму.
        if len(daily) == 2 and not known_service and abs(amounts[0] - amounts[1]) > 0.02 * median_amount:
            return None
        confidence = min(1.0, 0.4 + 0.15 * len(daily)) * share * (1.0 if known_service else 0.9)
        return {
            "period": period,
            "count": int(len(daily)),
            "avg_amount": round(float(amounts.mean()), 2),
            "last_amount": round(float(amounts[-1]), 2),
            "first_date": dates[0],
            "last_date": dates[-1],
            "confidence": round(float(confidence), 2),
            "known_service": known_service,
            "price_change": price_change,
        }
    return None


def detect_subscriptions(df: pd.DataFrame, tolerance: float, as_of: pd.Timestamp) -> list[dict]:
    subs = []
    for key, g in df.groupby("merchant_key"):
        found = _detect_group(g, tolerance)
        if not found:
            continue
        period: Period = found["period"]
        next_date = _next_date(found["last_date"], period)
        active = next_date + pd.Timedelta(days=period.grace_days) >= as_of.normalize()
        monthly = found["last_amount"] * MONTHLY_FACTOR[period.code]
        subs.append({
            "merchant_key": key,
            "name": g["merchant_name"].mode().iloc[0],
            "period": period.code,
            "period_label": period.label,
            "count": found["count"],
            "avg_amount": found["avg_amount"],
            "last_amount": found["last_amount"],
            "monthly_amount": round(monthly, 2),
            "yearly_amount": round(monthly * 12, 2),
            "first_date": found["first_date"].date().isoformat(),
            "last_date": found["last_date"].date().isoformat(),
            "next_date": next_date.date().isoformat(),
            "active": bool(active),
            "confidence": found["confidence"],
            "price_change": found["price_change"],
            "is_transfer": categorize(g["description"].iloc[-1]) == TRANSFERS,
        })
    subs.sort(key=lambda s: (not s["active"], -s["monthly_amount"]))
    return subs


# ---------- полный анализ ----------

def prepare(expenses: pd.DataFrame) -> pd.DataFrame:
    df = expenses.copy()
    df["merchant_key"] = df["description"].map(merchant_key)
    df["merchant_name"] = df["description"].map(display_name)
    df["id"] = range(len(df))
    return df


def analyze(expenses: pd.DataFrame, rules: dict, start: str | None = None, end: str | None = None) -> dict:
    settings = rules["settings"]
    df = prepare(expenses)
    as_of = df["date"].max()

    # Подписки ищем по всей истории (нужны повторы), остальное — в выбранном периоде.
    all_subs = detect_subscriptions(df, float(settings["amount_tolerance"]), as_of)
    dismissed_keys = set(rules["not_subscription"])
    subs = [s for s in all_subs if s["merchant_key"] not in dismissed_keys]
    dismissed = [s for s in all_subs if s["merchant_key"] in dismissed_keys]
    sub_keys = {s["merchant_key"] for s in subs}

    overrides = rules["category_overrides"]
    auto = df["description"].map(categorize)
    def pick_category(key: str, auto_cat: str) -> str:
        if key in overrides:                 # ручное правило пользователя
            return overrides[key]
        if key in sub_keys:                  # найдено детектором
            return SUBSCRIPTIONS
        if auto_cat == SUBSCRIPTIONS and key in dismissed_keys:
            return OTHER                     # пользователь сказал «не подписка»
        return auto_cat

    df["category"] = [pick_category(k, a) for k, a in zip(df["merchant_key"], auto)]
    df["category_source"] = ["rule" if k in overrides else "auto" for k in df["merchant_key"]]
    df["is_subscription"] = df["merchant_key"].isin(sub_keys)
    # Регулярные платежи (в т.ч. снятые пользователем с подписок, например аренда) — ожидаемые траты.
    df["is_regular"] = df["merchant_key"].isin({s["merchant_key"] for s in all_subs})

    period_df = df
    if start:
        period_df = period_df[period_df["date"] >= pd.Timestamp(start)]
    if end:
        period_df = period_df[period_df["date"] < pd.Timestamp(end) + pd.Timedelta(days=1)]
    period_df = period_df.copy()

    # Аномалии
    mean_check = float(period_df["amount"].mean()) if len(period_df) else 0.0
    mult = float(settings["anomaly_multiplier"])
    top_n = int(settings["top_n"])
    # Регулярные платежи (подписки, аренда) — ожидаемые траты, аномалиями их не считаем.
    candidates = period_df[~period_df["is_regular"]]
    top_ids = set(candidates.nlargest(top_n, "amount")["id"]) if len(candidates) else set()
    reasons = []
    for row in period_df.itertuples():
        r = []
        if row.is_regular:
            reasons.append("")
            continue
        if row.id in top_ids:
            r.append(f"Топ-{top_n} по сумме")
        if mean_check and row.amount >= mult * mean_check:
            r.append(f"×{row.amount / mean_check:.1f} к среднему чеку")
        reasons.append("; ".join(r))
    period_df["anomaly"] = reasons

    active_subs = [s for s in subs if s["active"]]
    monthly_subs = round(sum(s["monthly_amount"] for s in active_subs), 2)
    total = round(float(period_df["amount"].sum()), 2)

    by_cat = period_df.groupby("category")["amount"].agg(["sum", "count"])
    categories = [
        {"category": c, "amount": round(float(by_cat.loc[c, "sum"]), 2), "count": int(by_cat.loc[c, "count"]),
         "share": round(float(by_cat.loc[c, "sum"]) / total, 4) if total else 0}
        for c in sorted(by_cat.index, key=lambda c: -by_cat.loc[c, "sum"])
    ]
    by_month = period_df.groupby(period_df["date"].dt.to_period("M"))["amount"].sum()
    months = [{"month": str(p), "amount": round(float(v), 2)} for p, v in by_month.items()]

    anomalies = period_df[period_df["anomaly"] != ""].sort_values("amount", ascending=False)

    return {
        "period": {
            "start": period_df["date"].min().date().isoformat() if len(period_df) else start,
            "end": period_df["date"].max().date().isoformat() if len(period_df) else end,
            "data_start": df["date"].min().date().isoformat(),
            "data_end": as_of.date().isoformat(),
        },
        "kpi": {
            "total_expenses": total,
            "transactions": int(len(period_df)),
            "avg_check": round(mean_check, 2),
            "subscriptions_monthly": monthly_subs,
            "subscriptions_yearly": round(monthly_subs * 12, 2),
            "active_subscriptions": len(active_subs),
        },
        "subscriptions": subs,
        "dismissed_subscriptions": dismissed,
        "categories": categories,
        "months": months,
        "anomalies": [_tx(r) for r in anomalies.itertuples()],
        "transactions": [_tx(r) for r in period_df.sort_values("date", ascending=False).itertuples()],
        "all_categories": CATEGORIES,
    }


def _tx(r) -> dict:
    return {
        "id": int(r.id),
        "date": r.date.date().isoformat(),
        "description": r.original_description,
        "merchant": r.merchant_name,
        "merchant_key": r.merchant_key,
        "category": r.category,
        "category_source": r.category_source,
        "amount": float(r.amount),
        "is_subscription": bool(r.is_subscription),
        "anomaly": r.anomaly,
    }
