"""Генератор реалистичной демо-выписки (CSV в стиле российского банка).

Запуск: python -m backend.demo [путь.csv] [--months 4]
"""
from __future__ import annotations

import argparse
import random
from datetime import date, datetime, timedelta
from pathlib import Path

import pandas as pd

SAMPLE_PATH = Path(__file__).resolve().parent.parent / "sample_data" / "demo_statement.csv"


def _fmt_amount(x: float) -> str:
    s = f"{abs(x):,.2f}".replace(",", " ").replace(".", ",")
    return ("-" if x < 0 else "+") + s


def _add_months(d: date, n: int) -> date:
    m = d.month - 1 + n
    y, m = d.year + m // 12, m % 12 + 1
    from calendar import monthrange
    return date(y, m, min(d.day, monthrange(y, m)[1]))


def generate(months: int = 4, end: date | None = None, seed: int = 42) -> pd.DataFrame:
    rnd = random.Random(seed)
    end = end or date.today()
    start = _add_months(end, -months) + timedelta(days=1)
    rows: list[tuple[datetime, str, float]] = []

    def add(d: date, desc: str, amount: float) -> None:
        if start <= d <= end:
            t = datetime(d.year, d.month, d.day, rnd.randint(7, 23), rnd.randint(0, 59), rnd.randint(0, 59))
            rows.append((t, desc, round(amount, 2)))

    card = rnd.randint(1000, 9999)

    def auth() -> str:
        return f"{rnd.randint(100000, 999999)}"

    # --- ежемесячные подписки ---
    monthly = [
        (5, "NETFLIX.COM AMSTERDAM NL", lambda i: 999.0),
        (11, "SPOTIFY P1A2B3C4 STOCKHOLM SE", lambda i: 299.0),
        (14, "YANDEX*PLUS MOSKVA RUS", lambda i: 299.0 if i < months - 1 else 399.0),  # подорожание
        (19, "APPLE.COM/BILL ICLOUD 200GB", lambda i: 149.0),
        (23, "OPENAI *CHATGPT SUBSCR SAN FRANCISCO US", lambda i: 2000 * rnd.uniform(0.96, 1.05)),  # курс
        (2, "Фитнес-клуб ALEX FITNESS абонемент", lambda i: 3490.0),
        (27, "Перевод по номеру телефона Анна К. аренда", lambda i: 35000.0),  # регулярно, но не подписка
        (8, "МТС мобильная связь оплата", lambda i: 650.0),
    ]
    for i in range(months + 1):
        for day, desc, amount in monthly:
            base = _add_months(end, -months + i)
            d = base.replace(day=min(day, 28)) + timedelta(days=rnd.choice([0, 0, 0, 1]))
            add(d, f"Оплата товаров и услуг. {desc} *{card} {d:%d.%m} код {auth()}", -amount(i))

    # --- еженедельные списания ---
    d = start + timedelta(days=(0 - start.weekday()) % 7)  # первый понедельник
    while d <= end:
        add(d, f"Покупка. ROBOSCHOOL робототехника занятие *{card}", -1500.0)
        add(d + timedelta(days=4), f"LITRES.RU подписка неделя *{card} RRN {auth()}", -99.0)
        d += timedelta(days=7)

    # --- бытовые траты ---
    groceries = ["ПЯТЕРОЧКА 7621 MOSKVA RUS", "ПЕРЕКРЕСТОК ТЦ ГАГАРИНСКИЙ", "VKUSVILL 1124 MOSKVA", "MAGNIT MM ZVEZDNYJ"]
    delivery = ["YANDEX*EDA MOSKVA", "SAMOKAT.RU MOSKVA", "DELIVERY CLUB ZAKAZ"]
    cafes = ["COFIX 0213 MOSKVA", "SURF COFFEE X ARBAT", "ДОДО ПИЦЦА МОСКВА 12", "Теремок ТЦ Европейский", "KFC 7744"]
    taxi = ["YANDEX*GO TAXI MOSKVA", "CITYMOBIL ПОЕЗДКА"]
    shops = ["OZON.RU ЗАКАЗ", "WILDBERRIES WB ЗАКАЗ", "ЛЕТУАЛЬ МАГАЗИН 34", "СПОРТМАСТЕР ТЦ"]
    other = ["АПТЕКА РИГЛА 56", "ПАРИКМАХЕРСКАЯ ТОПГАН", "ЖКУ МОСКВА ЕПД", "ХОЗМАГ У ДОМА"]

    day = start
    while day <= end:
        if rnd.random() < 0.55:
            add(day, f"Оплата товаров и услуг. {rnd.choice(groceries)} *{card}", -rnd.uniform(350, 3200))
        if rnd.random() < 0.25:
            add(day, f"Оплата товаров и услуг. {rnd.choice(delivery)} *{card}", -rnd.uniform(600, 2400))
        if rnd.random() < 0.45:
            add(day, f"Оплата товаров и услуг. {rnd.choice(cafes)} *{card}", -rnd.uniform(180, 1400))
        if rnd.random() < 0.35:
            add(day, f"{rnd.choice(taxi)} *{card} {day:%d.%m.%Y}", -rnd.uniform(220, 1100))
        if rnd.random() < 0.6:
            add(day, f"MOSMETRO TROIKA *{card}", -63.0)
        if rnd.random() < 0.12:
            add(day, f"Оплата товаров и услуг. {rnd.choice(shops)} *{card}", -rnd.uniform(500, 6500))
        if rnd.random() < 0.08:
            add(day, f"{rnd.choice(other)} *{card}", -rnd.uniform(300, 4500))
        if rnd.random() < 0.04:
            add(day, f"Снятие наличных ATM SBERBANK {rnd.randint(100000, 999999)}", -rnd.choice([3000, 5000, 10000]))
        if day.day in (5, 20):
            add(day, "Зачисление зарплаты ООО РОМАШКА", 95000.0)
        day += timedelta(days=1)

    # --- крупные траты ---
    add(end - timedelta(days=rnd.randint(30, 60)), f"Оплата товаров и услуг. М.ВИДЕО ИНТЕРНЕТ-МАГАЗИН *{card}", -64990.0)
    add(end - timedelta(days=rnd.randint(5, 25)), f"AEROFLOT BILET MOSKVA-SOCHI *{card}", -27400.0)

    rows.sort()
    return pd.DataFrame({
        "Дата операции": [t.strftime("%d.%m.%Y %H:%M:%S") for t, _, _ in rows],
        "Описание": [desc for _, desc, _ in rows],
        "Сумма операции": [_fmt_amount(a) for _, _, a in rows],
        "Валюта": ["RUB"] * len(rows),
        "Статус": ["OK"] * len(rows),
    })


def to_csv_bytes(df: pd.DataFrame) -> bytes:
    return df.to_csv(sep=";", index=False).encode("utf-8-sig")


def main() -> None:
    ap = argparse.ArgumentParser(description="Сгенерировать демо-выписку")
    ap.add_argument("path", nargs="?", default=str(SAMPLE_PATH))
    ap.add_argument("--months", type=int, default=4)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()
    out = Path(args.path)
    out.parent.mkdir(parents=True, exist_ok=True)
    df = generate(args.months, seed=args.seed)
    out.write_bytes(to_csv_bytes(df))
    print(f"Сохранено {len(df)} операций → {out}")


if __name__ == "__main__":
    main()
