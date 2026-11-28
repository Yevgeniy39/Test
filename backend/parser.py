"""Чтение CSV-выписок: кодировка, разделитель, сопоставление колонок, нормализация сумм и дат."""
from __future__ import annotations

import csv
import io
import re
from dataclasses import dataclass, field

import pandas as pd

ENCODINGS = ("utf-8-sig", "utf-8", "cp1251")
DELIMITERS = (";", ",", "\t")

# Синонимы заголовков (сравнение по вхождению подстроки в нижнем регистре).
SYNONYMS: dict[str, tuple[str, ...]] = {
    "date": ("дата операции", "дата", "date", "время", "operation date", "transaction date", "операция"),
    "amount": ("сумма операции", "сумма в валюте счета", "сумма", "amount", "sum", "списание", "расход",
               "debit", "value"),
    "description": ("описание", "назначение", "детали", "description", "merchant", "мерчант", "получатель",
                    "контрагент", "наименование", "details", "payee", "comment", "комментарий"),
}
# Колонки, которые явно хранят только поступления: их не берём как «Сумму».
CREDIT_HINTS = ("зачисл", "приход", "поступ", "credit", "income", "пополн")
DEBIT_HINTS = ("списан", "расход", "debit", "withdrawal")
# Колонки, которые похожи на сумму, но ею не являются.
AMOUNT_EXCLUDE = ("кэшбэк", "cashback", "бонус", "баланс", "остаток", "balance", "комисс", "округл", "mcc", "код")
DATE_EXCLUDE = ("платеж", "платёж", "обработ", "posted", "списан")

DATE_FORMATS = ("%d.%m.%Y %H:%M:%S", "%d.%m.%Y %H:%M", "%d.%m.%Y", "%d.%m.%y", "%Y-%m-%d %H:%M:%S",
                "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d", "%d/%m/%Y", "%m/%d/%Y", "%d-%m-%Y")


class StatementError(ValueError):
    """Понятная пользователю ошибка разбора файла."""


@dataclass
class ParsedStatement:
    raw: pd.DataFrame                 # исходная таблица (все колонки — строки)
    mapping: dict[str, str | None]    # date/amount/description/credit -> имя колонки
    needs_mapping: bool = False
    encoding: str = ""
    delimiter: str = ""
    warnings: list[str] = field(default_factory=list)


# ---------- чтение файла ----------

def decode_bytes(data: bytes) -> tuple[str, str]:
    if not data or not data.strip():
        raise StatementError("Файл пустой.")
    if data[:4] == b"%PDF":
        raise StatementError("Это PDF. В MVP поддерживается только CSV — выгрузите выписку из банка в формате CSV.")
    if data[:2] == b"PK":
        raise StatementError("Похоже на Excel (XLSX). Сохраните файл как CSV и загрузите снова.")
    for enc in ENCODINGS:
        try:
            text = data.decode(enc)
        except UnicodeDecodeError:
            continue
        # cp1251 декодирует что угодно — проверяем, что текст похож на текст.
        if enc == "cp1251" and sum(ch.isprintable() or ch in "\r\n\t" for ch in text) < 0.95 * len(text):
            continue
        return text, enc
    raise StatementError("Не удалось определить кодировку файла (ожидается UTF-8 или Windows-1251).")


def detect_delimiter(text: str) -> str:
    sample = "\n".join(text.splitlines()[:30])
    try:
        return csv.Sniffer().sniff(sample, delimiters="".join(DELIMITERS)).delimiter
    except csv.Error:
        pass
    # Запасной вариант: разделитель, дающий стабильное число колонок > 1.
    best, best_score = ",", -1.0
    for d in DELIMITERS:
        counts = [len(row) for row in csv.reader(io.StringIO(sample), delimiter=d) if row]
        if not counts or max(counts) < 2:
            continue
        mode = max(set(counts), key=counts.count)
        score = counts.count(mode) / len(counts) * mode
        if score > best_score:
            best, best_score = d, score
    return best


def _find_header_row(text: str, delimiter: str) -> int:
    """Некоторые банки кладут перед таблицей шапку с реквизитами. Ищем строку с заголовками."""
    rows = list(csv.reader(io.StringIO("\n".join(text.splitlines()[:40])), delimiter=delimiter))
    all_syn = [s for group in SYNONYMS.values() for s in group]
    for i, row in enumerate(rows):
        cells = [c.strip().lower() for c in row if c.strip()]
        if len(cells) >= 2 and sum(any(s in c for s in all_syn) for c in cells) >= 2:
            return i
    return 0


def read_csv_bytes(data: bytes) -> tuple[pd.DataFrame, str, str]:
    text, enc = decode_bytes(data)
    delim = detect_delimiter(text)
    skip = _find_header_row(text, delim)
    try:
        df = pd.read_csv(io.StringIO(text), sep=delim, dtype=str, skiprows=skip, keep_default_na=False,
                         skipinitialspace=True, on_bad_lines="skip", engine="python")
    except Exception as exc:  # noqa: BLE001 — показываем пользователю
        raise StatementError(f"Не удалось прочитать CSV: {exc}") from exc
    df.columns = [str(c).strip().strip('"') or f"col_{i}" for i, c in enumerate(df.columns)]
    df = df.loc[:, ~df.columns.duplicated()]
    df = df[(df.apply(lambda r: "".join(r).strip(), axis=1) != "")].reset_index(drop=True)
    if df.empty or len(df.columns) < 2:
        raise StatementError("В файле не найдено таблицы с операциями (нужны хотя бы колонки даты, суммы и описания).")
    return df, enc, delim


# ---------- разбор значений ----------

_NUM_CLEAN = re.compile(r"[^\d,.\-+−()]")
_NUMERIC_LIKE = re.compile(
    r"^[+\-−(]?\s*(?:[₽$€₸£]|rub|руб\.?|usd|eur|kzt)?\s*[\d\s\u00a0\u202f.,]*\d[\d\s\u00a0\u202f.,]*\s*"
    r"(?:[₽$€₸£]|rub|руб\.?|р\.?|usd|eur|kzt|тг)?\s*\)?$",
    re.IGNORECASE,
)


def is_numeric_like(value: object) -> bool:
    """Строгая проверка «значение — это число/сумма» (для угадывания колонок)."""
    return bool(_NUMERIC_LIKE.match(str(value).strip()))


def parse_amount(value: object) -> float | None:
    if value is None:
        return None
    s = str(value).strip()
    if not s:
        return None
    negative = s.startswith("(") and s.endswith(")")
    s = s.replace(" ", "").replace(" ", "").replace(" ", "").replace("−", "-")
    s = _NUM_CLEAN.sub("", s).strip("()")
    if not s or not re.search(r"\d", s):
        return None
    if "," in s and "." in s:
        # Десятичный разделитель — последний из встретившихся.
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        parts = s.split(",")
        s = s.replace(",", ".") if len(parts) == 2 and len(parts[1]) != 3 else s.replace(",", "")
    try:
        num = float(s)
    except ValueError:
        return None
    return -abs(num) if negative else num


def parse_dates(series: pd.Series) -> pd.Series:
    s = series.astype(str).str.strip()
    best, best_ok = None, -1
    for fmt in DATE_FORMATS:
        parsed = pd.to_datetime(s, format=fmt, errors="coerce")
        ok = int(parsed.notna().sum())
        if ok > best_ok:
            best, best_ok = parsed, ok
        if ok == len(s):
            break
    if best_ok < len(s) * 0.8:
        fallback = pd.to_datetime(s, errors="coerce", dayfirst=True, format="mixed")
        if fallback.notna().sum() > best_ok:
            best = fallback
    return best


# ---------- сопоставление колонок ----------

def _header_score(col: str, role: str) -> int:
    name = col.lower()
    for rank, syn in enumerate(SYNONYMS[role]):
        if syn in name:
            return 100 - rank
    return 0


def guess_mapping(df: pd.DataFrame) -> tuple[dict[str, str | None], bool]:
    sample = df.head(200)
    stats = {}
    for col in df.columns:
        vals = sample[col].astype(str).str.strip()
        nonempty = vals[vals != ""]
        n = max(len(nonempty), 1)
        date_ok = parse_dates(nonempty).notna().sum() / n if len(nonempty) else 0
        amt_ok = sum(is_numeric_like(v) for v in nonempty) / n if len(nonempty) else 0
        alpha = nonempty.str.contains(r"[A-Za-zА-Яа-яЁё]{3,}", regex=True).mean() if len(nonempty) else 0
        stats[col] = {"date": date_ok, "amount": amt_ok, "text": alpha,
                      "uniq": nonempty.nunique() / n, "len": nonempty.str.len().mean() if len(nonempty) else 0}

    mapping: dict[str, str | None] = {"date": None, "amount": None, "description": None, "credit": None}
    used: set[str] = set()

    def pick(role: str, valid, exclude=()) -> str | None:
        cands = []
        for col in df.columns:
            if col in used or any(x in col.lower() for x in exclude) or not valid(stats[col]):
                continue
            cands.append((_header_score(col, role), stats[col][role if role != "description" else "text"], col))
        if not cands:
            return None
        cands.sort(reverse=True)
        return cands[0][2]

    mapping["date"] = pick("date", lambda s: s["date"] >= 0.8, DATE_EXCLUDE) or pick("date", lambda s: s["date"] >= 0.8)
    if mapping["date"]:
        used.add(mapping["date"])

    # Отдельные колонки «Списание» / «Зачисление».
    debit = next((c for c in df.columns if any(h in c.lower() for h in DEBIT_HINTS) and stats[c]["amount"] >= 0.3), None)
    credit = next((c for c in df.columns if any(h in c.lower() for h in CREDIT_HINTS) and stats[c]["amount"] >= 0.3), None)
    if debit:
        mapping["amount"] = debit
        mapping["credit"] = credit
    else:
        mapping["amount"] = pick("amount", lambda s: s["amount"] >= 0.8 and s["date"] < 0.5,
                                 AMOUNT_EXCLUDE + CREDIT_HINTS)
    for c in (mapping["amount"], mapping["credit"]):
        if c:
            used.add(c)

    mapping["description"] = pick("description", lambda s: s["text"] >= 0.5 and s["amount"] < 0.5)

    missing = [k for k in ("date", "amount", "description") if not mapping[k]]
    # Неоднозначность: ни одна колонка не узнана по заголовку.
    unsure = any(mapping[k] and _header_score(mapping[k], k) == 0 for k in ("date", "amount", "description"))
    return mapping, bool(missing) or unsure


def parse_statement(data: bytes) -> ParsedStatement:
    df, enc, delim = read_csv_bytes(data)
    mapping, needs = guess_mapping(df)
    return ParsedStatement(raw=df, mapping=mapping, needs_mapping=needs, encoding=enc, delimiter=delim)


# ---------- нормализация ----------

def normalize(raw: pd.DataFrame, mapping: dict[str, str | None]) -> tuple[pd.DataFrame, list[str]]:
    """Возвращает таблицу расходов: date, amount (>0), description, original_description."""
    for key in ("date", "amount", "description"):
        col = mapping.get(key)
        if not col or col not in raw.columns:
            raise StatementError(f"Не выбрана колонка «{ {'date': 'Дата', 'amount': 'Сумма', 'description': 'Описание'}[key] }».")
    warnings: list[str] = []
    out = pd.DataFrame({
        "date": parse_dates(raw[mapping["date"]]),
        "amount_raw": raw[mapping["amount"]].map(parse_amount),
        "original_description": raw[mapping["description"]].astype(str).str.strip(),
    })
    credit_col = mapping.get("credit")
    if credit_col and credit_col in raw.columns:
        out["credit"] = raw[credit_col].map(parse_amount)
    bad_dates = int(out["date"].isna().sum())
    if bad_dates == len(out):
        raise StatementError(f"Колонка «{mapping['date']}» не похожа на даты.")
    if out["amount_raw"].isna().all():
        raise StatementError(f"Колонка «{mapping['amount']}» не похожа на суммы.")

    out = out.dropna(subset=["date", "amount_raw"])
    if bad_dates:
        warnings.append(f"Пропущено строк с нераспознанной датой или суммой: {bad_dates}.")

    debit_column = credit_col is not None or any(h in mapping["amount"].lower() for h in DEBIT_HINTS)
    neg, pos = (out["amount_raw"] < 0).sum(), (out["amount_raw"] > 0).sum()
    if debit_column:
        expenses = out[out["amount_raw"] != 0].copy()          # колонка «Списание»: все значения — расходы
    elif neg and pos:
        expenses = out[out["amount_raw"] < 0].copy()           # смешанные знаки: минус = расход
        warnings.append(f"Поступления исключены из анализа: {int(pos)} операций.")
    else:
        expenses = out[out["amount_raw"] != 0].copy()          # все суммы одного знака — считаем расходами
    expenses["amount"] = expenses["amount_raw"].abs().round(2)
    expenses["description"] = expenses["original_description"].map(clean_description)
    expenses = expenses.drop(columns=[c for c in ("amount_raw", "credit") if c in expenses.columns])
    expenses = expenses.sort_values("date").reset_index(drop=True)
    if expenses.empty:
        raise StatementError("В выписке не найдено расходных операций.")
    return expenses, warnings


_PREFIXES = re.compile(
    r"^(?:оплата\s+(?:товаров\s+и\s+услуг|услуг|в)?|покупка|списание|операция\s+по\s+карте|безналичная\s+оплата|"
    r"pos[\s-]*(?:purchase)?|card\s+purchase|payment(?:\s+to)?|purchase|retail|оплата)\s*[:.\-]?\s*",
    re.IGNORECASE,
)


def clean_description(text: str) -> str:
    s = re.sub(r"\s+", " ", str(text)).strip().strip('"').strip()
    for _ in range(2):
        s = _PREFIXES.sub("", s).strip()
    return s or str(text).strip()
