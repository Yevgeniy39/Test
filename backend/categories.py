"""Категории расходов и словарь ключевых слов."""
from __future__ import annotations

SUBSCRIPTIONS = "Подписки"
FOOD = "Еда и доставка"
CAFE = "Кафе и рестораны"
TRANSPORT = "Транспорт и такси"
TRANSFERS = "Переводы и снятие наличных"
SHOPPING = "Покупки и маркетплейсы"
OTHER = "Прочее"

CATEGORIES = [SUBSCRIPTIONS, FOOD, CAFE, TRANSPORT, TRANSFERS, SHOPPING, OTHER]

# Порядок важен: первая совпавшая категория побеждает.
KEYWORDS: list[tuple[str, tuple[str, ...]]] = [
    (SUBSCRIPTIONS, (
        "netflix", "spotify", "youtube premium", "youtube", "apple.com/bill", "apple com bill", "itunes", "icloud",
        "google one", "google storage", "google play", "яндекс плюс", "yandex plus", "yandex*plus", "плюс яндекс",
        "кинопоиск", "kinopoisk", "ivi", "okko", "more.tv", "start.ru", "wink", "premier", "литрес", "litres",
        "storytel", "bookmate", "boosty", "patreon", "openai", "chatgpt", "anthropic", "claude.ai", "midjourney",
        "github", "notion", "dropbox", "adobe", "microsoft 365", "office 365", "xbox", "playstation", "steam",
        "telegram premium", "vk музыка", "vk combo", "звук", "zvuk", "сберпрайм", "sberprime", "тинькофф pro",
        "t-bank pro", "мтс premium", "подписк", "subscription", "jetbrains", "canva", "duolingo",
    )),
    (CAFE, (
        "кафе", "cafe", "coffee", "кофе", "кофейн", "starbucks", "шоколадница", "cofix", "surf coffee", "ресторан",
        "restaurant", "bar ", "бар ", "паб", "pub", "пицц", "pizza", "суши", "sushi", "бургер", "burger", "kfc",
        "rostic", "ростикс", "mcdonald", "макдональдс", "вкусно и точка", "теремок", "додо", "dodo", "столовая",
        "шаурм", "кулинар", "булочн", "пекарн", "bakery", "чайхона",
    )),
    (FOOD, (
        "яндекс еда", "yandex eda", "yandex*eda", "eda.yandex", "delivery club", "деливери", "самокат", "samokat",
        "пятерочка", "пятёрочка", "pyaterochka", "перекресток", "перекрёсток", "perekrestok", "магнит", "magnit",
        "вкусвилл", "vkusvill", "лента", "lenta", "ашан", "auchan", "дикси", "dixy", "азбука вкуса", "metro c&c",
        "globus", "глобус", "spar", "окей", "o'key", "fix price", "продукт", "супермаркет", "supermarket", "grocery",
        "market", "маркет", "small", "smart", "magnum", "kaspi магазин", "сбермаркет", "kuper", "купер",
        "утконос", "чижик", "мираторг", "красное&белое", "красное и белое", "бристоль",
    )),
    (TRANSPORT, (
        "такси", "taxi", "uber", "yandex go", "яндекс go", "yandex*go", "яндекс.такси", "citymobil", "ситимобил",
        "bolt", "indriver", "метро", "metro mos", "mosmetro", "транспорт", "transport", "тройка", "troika",
        "ржд", "rzd", "аэрофлот", "aeroflot", "s7", "победа", "pobeda", "азс", "лукойл", "lukoil", "газпромнефть",
        "роснефть", "shell", "парковк", "parking", "каршеринг", "делимобиль", "belkacar", "whoosh", "кикшеринг",
        "автобус", "onay",
    )),
    (TRANSFERS, (
        "перевод", "transfer", "p2p", "снятие", "наличн", "atm", "банкомат", "cash", "card2card", "с карты на карту",
        "сбп", "по номеру телефона", "kaspi перевод",
    )),
    (SHOPPING, (
        "ozon", "озон", "wildberries", "вайлдберриз", "wb ", "aliexpress", "алиэкспресс", "яндекс маркет",
        "yandex market", "market.yandex", "мегамаркет", "lamoda", "ламода", "dns", "м.видео", "mvideo",
        "эльдорадо", "eldorado", "ikea", "икеа", "hoff", "леруа", "leroy", "obi", "спортмастер", "sportmaster",
        "детский мир", "золотое яблоко", "летуаль", "л'этуаль", "rive gauche", "zara", "uniqlo", "h&m", "amazon",
        "ebay", "kaspi.kz", "магазин", "shop", "store", "аптек", "pharm",
    )),
]


def categorize(description: str) -> str:
    text = f" {description.lower().replace('ё', 'е')} "
    for category, words in KEYWORDS:
        for w in words:
            if w.replace("ё", "е") in text:
                return category
    return OTHER


def looks_like_subscription_service(description: str) -> bool:
    return categorize(description) == SUBSCRIPTIONS
