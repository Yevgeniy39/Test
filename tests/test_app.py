from datetime import date

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from backend import demo, rules
from backend.analyzer import analyze, display_name, merchant_key
from backend.parser import StatementError, normalize, parse_amount, parse_statement


@pytest.fixture(autouse=True)
def tmp_rules(tmp_path, monkeypatch):
    monkeypatch.setattr(rules, "RULES_PATH", tmp_path / "rules.json")


def analyze_bytes(data: bytes):
    p = parse_statement(data)
    assert not p.needs_mapping, p.mapping
    exp, _ = normalize(p.raw, p.mapping)
    return analyze(exp, rules.load_rules())


# ---------- парсинг ----------

@pytest.mark.parametrize("raw,expected", [
    ("-1 299,00", -1299.0), ("1 234,56 ₽", 1234.56), ("1,234.56", 1234.56), ("-12.5", -12.5),
    ("(500.00)", -500.0), ("−300", -300.0), ("1,000", 1000.0), ("", None), ("abc", None),
])
def test_parse_amount(raw, expected):
    assert parse_amount(raw) == expected


def test_cp1251_comma_csv():
    text = "Дата,Сумма,Назначение платежа\n" + "\n".join(
        f"{d:02d}.0{m}.2026,-999.00,NETFLIX.COM" for m in (1, 2, 3, 4) for d in (5,)
    ) + "\n10.04.2026,-150.50,КОФЕЙНЯ У ДОМА\n"
    r = analyze_bytes(text.encode("cp1251"))
    assert [s["merchant_key"] for s in r["subscriptions"]] == ["netflix"]
    assert r["subscriptions"][0]["period"] == "monthly"


def test_tab_english_headers_and_bank_preamble():
    rows = ["Statement for account 40817...", "Period: 2026", "",
            "Transaction Date\tDescription\tAmount\tBalance"]
    rows += [f"2026-0{m}-11\tSPOTIFY P1234 STOCKHOLM\t-299\t10000" for m in range(1, 6)]
    rows += ["2026-05-20\tSALARY\t50000\t60000"]
    r = analyze_bytes("\n".join(rows).encode())
    assert r["subscriptions"][0]["name"] == "Spotify"
    assert r["kpi"]["transactions"] == 5  # зачисление исключено


def test_separate_debit_credit_columns():
    text = "Дата;Описание;Списание;Зачисление\n01.03.2026;Пятерочка;500,00;\n02.03.2026;Зарплата;;90000,00\n"
    p = parse_statement(text.encode())
    assert p.mapping["amount"] == "Списание"
    exp, _ = normalize(p.raw, p.mapping)
    assert exp["amount"].tolist() == [500.0]


def test_ambiguous_columns_need_mapping():
    text = "a;b;c\n01.03.2026;-500;Покупка магазин\n02.03.2026;-300;Кафе\n"
    p = parse_statement(text.encode())
    assert p.needs_mapping
    assert p.mapping == {"date": "a", "amount": "b", "description": "c", "credit": None}


@pytest.mark.parametrize("data,msg", [(b"", "пустой"), (b"%PDF-1.4 ...", "PDF"), (b"PK\x03\x04", "Excel")])
def test_bad_files(data, msg):
    with pytest.raises(StatementError, match=msg):
        parse_statement(data)


# ---------- анализ ----------

def test_merchant_normalization():
    a = merchant_key("YANDEX*PLUS MOSKVA RUS *2824 14.08 код 832052")
    b = merchant_key("YANDEX*PLUS MOSKVA RUS *1111 15.09 код 111111")
    assert a == b == "yandex plus"
    assert merchant_key("Перевод по номеру телефона Анна К.") != merchant_key("Перевод по номеру телефона Иван П.")
    assert display_name("NETFLIX.COM AMSTERDAM NL *1234") == "Netflix"


def test_demo_detection():
    r = analyze_bytes(demo.to_csv_bytes(demo.generate(end=date(2026, 11, 28))))
    subs = {s["merchant_key"]: s for s in r["subscriptions"]}
    for key in ("netflix", "spotify", "yandex plus", "apple bill icloud", "openai chatgpt subscr"):
        assert subs[key]["period"] == "monthly", key
    assert subs["roboschool робототехника занятие"]["period"] == "weekly"
    assert subs["yandex plus"]["price_change"] == {"from": 299.0, "to": 399.0, "date": "2026-10-15"}
    # Нерегулярные траты не должны попадать в подписки
    assert not any("cofix" in k or "пятерочка" in k or "yandex go" in k for k in subs)
    # Крупные покупки — в аномалиях
    tops = [a["amount"] for a in r["anomalies"][:2]]
    assert tops == [64990.0, 27400.0]
    k = r["kpi"]
    assert k["subscriptions_yearly"] == pytest.approx(k["subscriptions_monthly"] * 12)


def test_weekly_monthly_equivalent():
    days = pd.date_range("2026-01-05", periods=10, freq="7D")
    exp = pd.DataFrame({"date": days, "amount": 100.0, "description": "Газета", "original_description": "Газета"})
    s = analyze(exp, rules.load_rules())["subscriptions"][0]
    assert s["period"] == "weekly" and s["monthly_amount"] == pytest.approx(433.33, 0.01)


# ---------- API ----------

def test_api_flow():
    from backend.main import app
    c = TestClient(app)
    r = c.post("/api/demo").json()
    netflix = next(s for s in r["subscriptions"] if s["merchant_key"] == "netflix")
    monthly_before = r["kpi"]["subscriptions_monthly"]

    assert c.post("/api/rules/subscription", json={"merchant_key": "netflix", "is_subscription": False}).json()["ok"]
    r2 = c.get("/api/analysis").json()
    assert "netflix" in [s["merchant_key"] for s in r2["dismissed_subscriptions"]]
    assert r2["kpi"]["subscriptions_monthly"] == pytest.approx(monthly_before - netflix["monthly_amount"])

    tx = next(t for t in r2["transactions"] if t["merchant_key"].startswith("пятерочка"))
    c.post("/api/rules/category", json={"merchant_key": tx["merchant_key"], "category": "Прочее"})
    r3 = c.get("/api/analysis").json()
    assert all(t["category"] == "Прочее" for t in r3["transactions"] if t["merchant_key"] == tx["merchant_key"])
    assert rules.load_rules()["category_overrides"][tx["merchant_key"]] == "Прочее"

    r4 = c.get("/api/analysis", params={"start": "2026-11-01", "end": "2026-11-15"}).json()
    assert all("2026-11-01" <= t["date"] <= "2026-11-15" for t in r4["transactions"])

    csv = c.get("/api/export", params={"fmt": "csv"})
    assert csv.status_code == 200 and "Категория" in csv.content.decode("utf-8-sig")
    assert "subscriptions" in c.get("/api/export", params={"fmt": "json"}).json()

    bad = c.post("/api/upload", files={"file": ("x.pdf", b"%PDF", "application/pdf")})
    assert bad.status_code == 400 and "CSV" in bad.json()["detail"]
    amb = c.post("/api/upload", files={"file": ("x.csv", "a;b;c\n01.03.2026;-5;Кафе\n".encode(), "text/csv")}).json()
    assert amb["needs_mapping"] and amb["columns"] == ["a", "b", "c"]
    ok = c.post("/api/upload", files={"file": ("x.csv", "a;b;c\n01.03.2026;-5;Кафе\n".encode(), "text/csv")},
                data={"mapping": '{"date":"a","amount":"b","description":"c"}'}).json()
    assert ok["kpi"]["total_expenses"] == 5
