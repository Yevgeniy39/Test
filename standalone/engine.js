/* Движок анализа в браузере — порт backend/parser.py + analyzer.py + demo.py.
   Выписка никуда не отправляется: всё считается на этой странице. */
(function () {
  "use strict";

  // ---------- общие утилиты ----------
  const W = "[\\p{L}\\p{N}_]";                     // «словесный» символ с учётом кириллицы
  const B = `(?<!${W})`, E = `(?!${W})`;           // \b, который понимает кириллицу
  const re = (src, flags = "") => new RegExp(src.replace(/<B>/g, B).replace(/<E>/g, E), flags + "u");
  const DAY = 864e5;
  const isoOf = (day) => new Date(day * DAY).toISOString().slice(0, 10);
  const dayOf = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / DAY);
  const ymd = (day) => { const t = new Date(day * DAY); return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()]; };
  const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  function addMonths(day, n) {
    const [y, m, d] = ymd(day);
    const mm = m - 1 + n, Y = y + Math.floor(mm / 12), M = ((mm % 12) + 12) % 12 + 1;
    return dayOf(Y, M, Math.min(d, daysInMonth(Y, M)));
  }
  const median = (a) => { const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const round2 = (x) => Math.round(x * 100) / 100;
  const fail = (msg) => { const e = new Error(msg); e.userFacing = true; throw e; };

  // ---------- категории ----------
  const SUBS = "Подписки", FOOD = "Еда и доставка", CAFE = "Кафе и рестораны", TRANSPORT = "Транспорт и такси",
    TRANSFERS = "Переводы и снятие наличных", SHOPPING = "Покупки и маркетплейсы", OTHER = "Прочее";
  const CATEGORIES = [SUBS, FOOD, CAFE, TRANSPORT, TRANSFERS, SHOPPING, OTHER];
  const KEYWORDS = [
    [SUBS, "netflix|spotify|youtube premium|youtube|apple.com/bill|apple com bill|itunes|icloud|google one|google storage|google play|яндекс плюс|yandex plus|yandex*plus|плюс яндекс|кинопоиск|kinopoisk|ivi|okko|more.tv|start.ru|wink|premier|литрес|litres|storytel|bookmate|boosty|patreon|openai|chatgpt|anthropic|claude.ai|midjourney|github|notion|dropbox|adobe|microsoft 365|office 365|xbox|playstation|steam|telegram premium|vk музыка|vk combo|звук|zvuk|сберпрайм|sberprime|тинькофф pro|t-bank pro|мтс premium|подписк|subscription|jetbrains|canva|duolingo"],
    [CAFE, "кафе|cafe|coffee|кофе|кофейн|starbucks|шоколадница|cofix|surf coffee|ресторан|restaurant|bar |бар |паб|pub|пицц|pizza|суши|sushi|бургер|burger|kfc|rostic|ростикс|mcdonald|макдональдс|вкусно и точка|теремок|додо|dodo|столовая|шаурм|кулинар|булочн|пекарн|bakery|чайхона"],
    [FOOD, "яндекс еда|yandex eda|yandex*eda|eda.yandex|delivery club|деливери|самокат|samokat|пятерочка|pyaterochka|перекресток|perekrestok|магнит|magnit|вкусвилл|vkusvill|лента|lenta|ашан|auchan|дикси|dixy|азбука вкуса|metro c&c|globus|глобус|spar|окей|o'key|fix price|продукт|супермаркет|supermarket|grocery|market|маркет|small|smart|magnum|kaspi магазин|сбермаркет|kuper|купер|утконос|чижик|мираторг|красное&белое|красное и белое|бристоль"],
    [TRANSPORT, "такси|taxi|uber|yandex go|яндекс go|yandex*go|яндекс.такси|citymobil|ситимобил|bolt|indriver|метро|metro mos|mosmetro|транспорт|transport|тройка|troika|ржд|rzd|аэрофлот|aeroflot|s7|победа|pobeda|азс|лукойл|lukoil|газпромнефть|роснефть|shell|парковк|parking|каршеринг|делимобиль|belkacar|whoosh|кикшеринг|автобус|onay"],
    [TRANSFERS, "перевод|transfer|p2p|снятие|наличн|atm|банкомат|cash|card2card|с карты на карту|сбп|по номеру телефона|kaspi перевод"],
    [SHOPPING, "ozon|озон|wildberries|вайлдберриз|wb |aliexpress|алиэкспресс|яндекс маркет|yandex market|market.yandex|мегамаркет|lamoda|ламода|dns|м.видео|mvideo|эльдорадо|eldorado|ikea|икеа|hoff|леруа|leroy|obi|спортмастер|sportmaster|детский мир|золотое яблоко|летуаль|л'этуаль|rive gauche|zara|uniqlo|h&m|amazon|ebay|kaspi.kz|магазин|shop|store|аптек|pharm"],
  ].map(([c, w]) => [c, w.split("|")]);
  function categorize(desc) {
    const text = ` ${String(desc).toLowerCase().replace(/ё/g, "е")} `;
    for (const [cat, words] of KEYWORDS) for (const w of words) if (text.includes(w.replace(/ё/g, "е"))) return cat;
    return OTHER;
  }

  // ---------- чтение файла ----------
  const SYN = {
    date: ["дата операции", "дата", "date", "время", "operation date", "transaction date", "операция"],
    amount: ["сумма операции", "сумма в валюте счета", "сумма", "amount", "sum", "списание", "расход", "debit", "value"],
    description: ["описание", "назначение", "детали", "description", "merchant", "мерчант", "получатель", "контрагент", "наименование", "details", "payee", "comment", "комментарий"],
  };
  const CREDIT_HINTS = ["зачисл", "приход", "поступ", "credit", "income", "пополн"];
  const DEBIT_HINTS = ["списан", "расход", "debit", "withdrawal"];
  const AMOUNT_EXCLUDE = ["кэшбэк", "cashback", "бонус", "баланс", "остаток", "balance", "комисс", "округл", "mcc", "код"];
  const DATE_EXCLUDE = ["платеж", "платёж", "обработ", "posted", "списан"];

  function decode(buf) {
    const b = new Uint8Array(buf);
    if (!b.length || !new TextDecoder().decode(b).trim()) fail("Файл пустой.");
    if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) fail("Это PDF. Поддерживается только CSV — выгрузите выписку из банка в формате CSV.");
    if (b[0] === 0x50 && b[1] === 0x4b) fail("Похоже на Excel (XLSX). Сохраните файл как CSV и загрузите снова.");
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(b).replace(/^﻿/, ""), encoding: "utf-8" };
    } catch (e) {
      return { text: new TextDecoder("windows-1251").decode(b), encoding: "cp1251" };
    }
  }

  function parseCsv(text, d) {
    const rows = [];
    let row = [], cell = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"' && cell.trim() === "") { q = true; cell = ""; }
      else if (c === d) { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); rows.push(row); row = []; cell = "";
      } else cell += c;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  function detectDelimiter(text) {
    const sample = text.split(/\r?\n/).slice(0, 30).join("\n");
    let best = ",", bestScore = -1;
    for (const d of [";", ",", "\t"]) {
      const counts = parseCsv(sample, d).filter((r) => r.join("").trim()).map((r) => r.length);
      if (!counts.length || Math.max(...counts) < 2) continue;
      const freq = {};
      counts.forEach((n) => (freq[n] = (freq[n] || 0) + 1));
      const mode = +Object.keys(freq).sort((a, b) => freq[b] - freq[a] || b - a)[0];
      const score = (freq[mode] / counts.length) * mode;
      if (score > bestScore) { best = d; bestScore = score; }
    }
    return best;
  }

  function findHeaderRow(rows) {
    const all = Object.values(SYN).flat();
    for (let i = 0; i < Math.min(rows.length, 40); i++) {
      const cells = rows[i].map((c) => c.trim().toLowerCase()).filter(Boolean);
      if (cells.length >= 2 && cells.filter((c) => all.some((s) => c.includes(s))).length >= 2) return i;
    }
    return 0;
  }

  function readTable(buf) {
    const { text, encoding } = decode(buf);
    const delim = detectDelimiter(text);
    const rows = parseCsv(text, delim);
    const h = findHeaderRow(rows);
    const seen = new Set();
    const columns = [];
    rows[h].forEach((c, i) => {
      let name = String(c).trim().replace(/^"|"$/g, "") || `col_${i}`;
      if (seen.has(name)) name = null; else seen.add(name);
      columns.push(name);
    });
    const data = rows.slice(h + 1).filter((r) => r.join("").trim()).map((r) => {
      const o = {};
      columns.forEach((c, i) => c && (o[c] = (r[i] ?? "").trim()));
      return o;
    });
    const cols = columns.filter(Boolean);
    if (!data.length || cols.length < 2) fail("В файле не найдено таблицы с операциями (нужны хотя бы колонки даты, суммы и описания).");
    return { columns: cols, rows: data, encoding, delimiter: delim === "\t" ? "TAB" : delim };
  }

  // ---------- значения ----------
  const NUMERIC_LIKE = /^[+\-−(]?\s*(?:[₽$€₸£]|rub|руб\.?|usd|eur|kzt)?\s*[\d\s  .,]*\d[\d\s  .,]*\s*(?:[₽$€₸£]|rub|руб\.?|р\.?|usd|eur|kzt|тг)?\s*\)?$/i;
  const isNumericLike = (v) => NUMERIC_LIKE.test(String(v).trim());

  function parseAmount(v) {
    let s = String(v ?? "").trim();
    if (!s) return null;
    const neg = s.startsWith("(") && s.endsWith(")");
    s = s.replace(/[   ]/g, "").replace(/−/g, "-").replace(/[^\d,.\-+()]/g, "").replace(/^\(|\)$/g, "");
    if (!/\d/.test(s)) return null;
    if (s.includes(",") && s.includes(".")) {
      s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
    } else if (s.includes(",")) {
      const p = s.split(",");
      s = p.length === 2 && p[1].length !== 3 ? s.replace(",", ".") : s.replace(/,/g, "");
    }
    if (!/^[+-]?\d*\.?\d+$/.test(s)) return null;
    const n = parseFloat(s);
    return Number.isFinite(n) ? (neg ? -Math.abs(n) : n) : null;
  }

  // Каждый формат: регулярка + порядок групп (y, m, d).
  const DATE_FORMATS = [
    [/^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/, "dmy"],
    [/^(\d{1,2})\.(\d{1,2})\.(\d{2})(?: \d{1,2}:\d{2}(?::\d{2})?)?$/, "dmy2"],
    [/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/, "ymd"],
    [/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: \d{1,2}:\d{2}(?::\d{2})?)?$/, "dmy"],
    [/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: \d{1,2}:\d{2}(?::\d{2})?)?$/, "mdy"],
    [/^(\d{1,2})-(\d{1,2})-(\d{4})(?: \d{1,2}:\d{2}(?::\d{2})?)?$/, "dmy"],
  ];
  function parseWith(s, [rx, order]) {
    const m = rx.exec(String(s).trim());
    if (!m) return null;
    let y, mo, d;
    if (order === "ymd") [y, mo, d] = [+m[1], +m[2], +m[3]];
    else if (order === "mdy") [mo, d, y] = [+m[1], +m[2], +m[3]];
    else [d, mo, y] = [+m[1], +m[2], +m[3]];
    if (order === "dmy2") y += 2000;
    if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
    return dayOf(y, mo, d);
  }
  function parseDates(values) {
    let best = values.map(() => null), bestOk = -1;
    for (const f of DATE_FORMATS) {
      const parsed = values.map((v) => parseWith(v, f));
      const ok = parsed.filter((x) => x !== null).length;
      if (ok > bestOk) { best = parsed; bestOk = ok; }
      if (ok === values.length) break;
    }
    return best;
  }

  // ---------- сопоставление колонок ----------
  function headerScore(col, role) {
    const n = col.toLowerCase();
    const i = SYN[role].findIndex((s) => n.includes(s));
    return i < 0 ? 0 : 100 - i;
  }

  function guessMapping(t) {
    const sample = t.rows.slice(0, 200);
    const stats = {};
    for (const c of t.columns) {
      const vals = sample.map((r) => r[c]).filter((v) => v !== "");
      const n = Math.max(vals.length, 1);
      stats[c] = vals.length
        ? { date: parseDates(vals).filter((x) => x !== null).length / n, amount: vals.filter(isNumericLike).length / n, text: vals.filter((v) => /[A-Za-zА-Яа-яЁё]{3,}/.test(v)).length / n }
        : { date: 0, amount: 0, text: 0 };
    }
    const map = { date: null, amount: null, description: null, credit: null };
    const used = new Set();
    const pick = (role, valid, exclude = []) => {
      const key = role === "description" ? "text" : role;
      const c = t.columns
        .filter((col) => !used.has(col) && !exclude.some((x) => col.toLowerCase().includes(x)) && valid(stats[col]))
        .map((col) => [headerScore(col, role), stats[col][key], col])
        .sort((a, b) => b[0] - a[0] || b[1] - a[1] || (b[2] > a[2] ? 1 : -1));
      return c.length ? c[0][2] : null;
    };
    map.date = pick("date", (s) => s.date >= 0.8, DATE_EXCLUDE) || pick("date", (s) => s.date >= 0.8);
    if (map.date) used.add(map.date);
    const debit = t.columns.find((c) => DEBIT_HINTS.some((h) => c.toLowerCase().includes(h)) && stats[c].amount >= 0.3);
    const credit = t.columns.find((c) => CREDIT_HINTS.some((h) => c.toLowerCase().includes(h)) && stats[c].amount >= 0.3);
    if (debit) { map.amount = debit; map.credit = credit || null; }
    else map.amount = pick("amount", (s) => s.amount >= 0.8 && s.date < 0.5, [...AMOUNT_EXCLUDE, ...CREDIT_HINTS]);
    [map.amount, map.credit].forEach((c) => c && used.add(c));
    map.description = pick("description", (s) => s.text >= 0.5 && s.amount < 0.5);
    const missing = ["date", "amount", "description"].some((k) => !map[k]);
    const unsure = ["date", "amount", "description"].some((k) => map[k] && headerScore(map[k], k) === 0);
    return { mapping: map, needs: missing || unsure };
  }

  // ---------- нормализация ----------
  const PREFIXES = re("^(?:оплата\\s+(?:товаров\\s+и\\s+услуг|услуг|в)?|покупка|списание|операция\\s+по\\s+карте|безналичная\\s+оплата|pos[\\s-]*(?:purchase)?|card\\s+purchase|payment(?:\\s+to)?|purchase|retail|оплата)\\s*[:.\\-]?\\s*", "i");
  function cleanDescription(text) {
    let s = String(text).replace(/\s+/g, " ").trim().replace(/^"|"$/g, "").trim();
    for (let i = 0; i < 2; i++) s = s.replace(PREFIXES, "").trim();
    return s || String(text).trim();
  }

  function normalize(t, mapping) {
    const names = { date: "Дата", amount: "Сумма", description: "Описание" };
    for (const k of ["date", "amount", "description"]) if (!mapping[k] || !t.columns.includes(mapping[k])) fail(`Не выбрана колонка «${names[k]}».`);
    const dates = parseDates(t.rows.map((r) => r[mapping.date]));
    const amounts = t.rows.map((r) => parseAmount(r[mapping.amount]));
    if (dates.every((d) => d === null)) fail(`Колонка «${mapping.date}» не похожа на даты.`);
    if (amounts.every((a) => a === null)) fail(`Колонка «${mapping.amount}» не похожа на суммы.`);
    const warnings = [];
    let rows = t.rows.map((r, i) => ({ day: dates[i], raw: amounts[i], original: String(r[mapping.description] ?? "").trim() }));
    const bad = rows.filter((r) => r.day === null || r.raw === null).length;
    rows = rows.filter((r) => r.day !== null && r.raw !== null);
    if (bad) warnings.push(`Пропущено строк с нераспознанной датой или суммой: ${bad}.`);
    const debitCol = !!mapping.credit || DEBIT_HINTS.some((h) => mapping.amount.toLowerCase().includes(h));
    const neg = rows.filter((r) => r.raw < 0).length, pos = rows.filter((r) => r.raw > 0).length;
    let exp;
    if (debitCol) exp = rows.filter((r) => r.raw !== 0);
    else if (neg && pos) { exp = rows.filter((r) => r.raw < 0); warnings.push(`Поступления исключены из анализа: ${pos} операций.`); }
    else exp = rows.filter((r) => r.raw !== 0);
    exp = exp.map((r) => ({ day: r.day, amount: round2(Math.abs(r.raw)), original_description: r.original, description: cleanDescription(r.original) }));
    exp.sort((a, b) => a.day - b.day);
    if (!exp.length) fail("В выписке не найдено расходных операций.");
    return { expenses: exp, warnings };
  }

  // ---------- получатели ----------
  const NOISE = new Set("rus ru russia rf moscow moskva москва spb sankt-peterburg санкт-петербург г gorod kz kaz almaty алматы astana астана nl ie us usa gb lu cy amsterdam dublin luxembourg london limassol ooo ооо ип ao ао pao пао llc ltd inc bv b.v sarl se stockholm san francisco ca de berlin moskow tc тц карта card мск www com net org io".split(" "));
  const PATTERNS = [
    /https?:\/\//giu,
    re("<B>\\d{1,2}[./-]\\d{1,2}(?:[./-]\\d{2,4})?<E>", "g"),
    re("<B>\\d{1,2}:\\d{2}(?::\\d{2})?<E>", "g"),
    /[*xх]+\d{2,}/giu,
    re(`<B>(?:auth|rrn|ref|код|terminal|терм|term|id|№)\\s*[:#№]?\\s*${W}*\\p{N}${W}*<E>`, "gi"),
    re(`<B>${W}*\\p{N}${W}*<E>`, "g"),
    re("\\.(?:com|ru|net|org|io|kz|me|tv|ai)<E>", "gi"),
  ];
  function stripNoise(text) {
    let s = String(text).replace(/ё/g, "е").replace(/Ё/g, "Е");
    for (const p of PATTERNS) s = s.replace(p, " ");
    s = s.replace(re(`\\.(?!${W})|(?<!${W})\\.`, "g"), " ");
    s = s.replace(/[*_/\\|#"'«»()[\],;:!+=<>-]/g, " ");
    return s.split(/\s+/).filter((t) => t && !NOISE.has(t.toLowerCase()) && [...t].length > 1).join(" ");
  }
  const GENERIC = re("<B>(?:перевод(?:\\s+(?:по\\s+номеру\\s+телефона|по\\s+сбп|с\\s+карты\\s+на\\s+карту|на\\s+карту|клиенту))?|оплата\\s+товаров\\s+и\\s+услуг|покупка|списание)<E>", "gi");
  function merchantKey(desc) {
    let tokens = stripNoise(String(desc).replace(GENERIC, " ")).toLowerCase().split(" ").filter(Boolean);
    if (!tokens.length) tokens = stripNoise(desc).toLowerCase().split(" ").filter(Boolean);
    return tokens.slice(0, 3).join(" ") || String(desc).trim().toLowerCase();
  }
  const title = (s) => s.replace(/\p{L}+/gu, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
  function displayName(desc) {
    const transfer = /^\s*перевод/i.test(desc);
    const base = transfer ? String(desc).replace(GENERIC, " ") : String(desc);
    let tokens = stripNoise(base).split(" ").filter(Boolean);
    if (!tokens.length) tokens = stripNoise(desc).split(" ").filter(Boolean);
    let name = tokens.slice(0, 4).join(" ") || String(desc).trim();
    if (!/\p{Ll}/u.test(name)) name = title(name);
    return transfer ? `Перевод → ${name}` : name;
  }

  // ---------- подписки ----------
  const PERIODS = [
    { code: "weekly", label: "Еженедельно", lo: 6, hi: 8, min: 3, grace: 4, factor: 52 / 12 },
    { code: "monthly", label: "Ежемесячно", lo: 26, hi: 34, min: 2, grace: 10, factor: 1 },
    { code: "yearly", label: "Ежегодно", lo: 350, hi: 380, min: 2, grace: 30, factor: 1 / 12 },
  ];
  const nextDay = (last, p) => (p.code === "monthly" ? addMonths(last, 1) : p.code === "yearly" ? addMonths(last, 12) : last + 7);

  function detectGroup(g, tol) {
    const byDay = new Map();
    for (const t of g) byDay.set(t.day, (byDay.get(t.day) || 0) + t.amount);
    const days = [...byDay.keys()].sort((a, b) => a - b);
    if (days.length < 2) return null;
    const amounts = days.map((d) => byDay.get(d));
    const intervals = days.slice(1).map((d, i) => d - days[i]);
    const med = median(amounts);
    const amountOk = amounts.filter((a) => Math.abs(a - med) <= tol * med).length / amounts.length;
    const jumps = [];
    for (let i = 1; i < amounts.length; i++) if (Math.abs(amounts[i] - amounts[i - 1]) > tol * amounts[i - 1]) jumps.push(i);
    const onePriceChange = jumps.length === 1 && amounts.length >= 3;
    if (amountOk < 0.7 && !onePriceChange) return null;
    const priceChange = jumps.length === 1 ? { from: round2(amounts[jumps[0] - 1]), to: round2(amounts[amounts.length - 1]), date: isoOf(days[jumps[0]]) } : null;
    const lastDesc = g[g.length - 1].description;
    for (const p of PERIODS) {
      if (days.length < p.min) continue;
      const share = intervals.filter((x) => x >= p.lo && x <= p.hi).length / intervals.length;
      if (share < 0.75) continue;
      const known = categorize(lastDesc) === SUBS;
      if (days.length === 2 && !known && Math.abs(amounts[0] - amounts[1]) > 0.02 * med) return null;
      return { period: p, count: days.length, avg: round2(mean(amounts)), last: round2(amounts[amounts.length - 1]), first: days[0], lastDay: days[days.length - 1], priceChange, lastDesc };
    }
    return null;
  }

  function detectSubscriptions(tx, tol, asOf) {
    const groups = new Map();
    for (const t of tx) { if (!groups.has(t.merchant_key)) groups.set(t.merchant_key, []); groups.get(t.merchant_key).push(t); }
    const subs = [];
    for (const [key, g] of groups) {
      const f = detectGroup(g, tol);
      if (!f) continue;
      const next = nextDay(f.lastDay, f.period);
      const names = {};
      g.forEach((t) => (names[t.merchant_name] = (names[t.merchant_name] || 0) + 1));
      const monthly = f.last * f.period.factor;
      subs.push({
        merchant_key: key, name: Object.keys(names).sort((a, b) => names[b] - names[a] || (a < b ? -1 : 1))[0],
        period: f.period.code, period_label: f.period.label, count: f.count, avg_amount: f.avg, last_amount: f.last,
        monthly_amount: round2(monthly), yearly_amount: round2(monthly * 12), first_date: isoOf(f.first), last_date: isoOf(f.lastDay),
        next_date: isoOf(next), active: next + f.period.grace >= asOf, price_change: f.priceChange, is_transfer: categorize(f.lastDesc) === TRANSFERS,
      });
    }
    subs.sort((a, b) => (a.active === b.active ? b.monthly_amount - a.monthly_amount : a.active ? -1 : 1));
    return subs;
  }

  // ---------- анализ ----------
  function analyze(expenses, rules, start, end) {
    const s = rules.settings;
    const tx = expenses.map((e, i) => ({ ...e, id: i, merchant_key: merchantKey(e.description), merchant_name: displayName(e.description) }));
    const asOf = tx[tx.length - 1].day;
    const all = detectSubscriptions(tx, s.amount_tolerance, asOf);
    const dismissedKeys = new Set(rules.not_subscription);
    const subs = all.filter((x) => !dismissedKeys.has(x.merchant_key));
    const dismissed = all.filter((x) => dismissedKeys.has(x.merchant_key));
    const subKeys = new Set(subs.map((x) => x.merchant_key));
    const regular = new Set(all.map((x) => x.merchant_key));
    const ov = rules.category_overrides;
    for (const t of tx) {
      const auto = categorize(t.description);
      t.category = ov[t.merchant_key] || (subKeys.has(t.merchant_key) ? SUBS : auto === SUBS && dismissedKeys.has(t.merchant_key) ? OTHER : auto);
      t.category_source = ov[t.merchant_key] ? "rule" : "auto";
      t.is_subscription = subKeys.has(t.merchant_key);
      t.is_regular = regular.has(t.merchant_key);
    }
    const sIso = start || "0000", eIso = end || "9999";
    const period = tx.filter((t) => { const d = isoOf(t.day); return d >= sIso && d <= eIso; });

    const meanCheck = mean(period.map((t) => t.amount));
    const top = new Set([...period].filter((t) => !t.is_regular).sort((a, b) => b.amount - a.amount).slice(0, s.top_n).map((t) => t.id));
    for (const t of period) {
      const r = [];
      if (!t.is_regular) {
        if (top.has(t.id)) r.push(`Топ-${s.top_n} по сумме`);
        if (meanCheck && t.amount >= s.anomaly_multiplier * meanCheck) r.push(`×${(t.amount / meanCheck).toFixed(1)} к среднему чеку`);
      }
      t.anomaly = r.join("; ");
    }
    const active = subs.filter((x) => x.active);
    const monthlySubs = round2(active.reduce((a, x) => a + x.monthly_amount, 0));
    const total = round2(period.reduce((a, t) => a + t.amount, 0));
    const cat = {};
    period.forEach((t) => { cat[t.category] = cat[t.category] || { sum: 0, count: 0 }; cat[t.category].sum += t.amount; cat[t.category].count++; });
    const months = {};
    period.forEach((t) => { const m = isoOf(t.day).slice(0, 7); months[m] = (months[m] || 0) + t.amount; });
    const out = (t) => ({ id: t.id, date: isoOf(t.day), description: t.original_description, merchant: t.merchant_name, merchant_key: t.merchant_key, category: t.category, category_source: t.category_source, amount: t.amount, is_subscription: t.is_subscription, anomaly: t.anomaly });
    return {
      period: { start: period.length ? isoOf(period[0].day) : start, end: period.length ? isoOf(period[period.length - 1].day) : end, data_start: isoOf(tx[0].day), data_end: isoOf(asOf) },
      kpi: { total_expenses: total, transactions: period.length, avg_check: round2(meanCheck), subscriptions_monthly: monthlySubs, subscriptions_yearly: round2(monthlySubs * 12), active_subscriptions: active.length },
      subscriptions: subs,
      dismissed_subscriptions: dismissed,
      categories: Object.keys(cat).sort((a, b) => cat[b].sum - cat[a].sum).map((c) => ({ category: c, amount: round2(cat[c].sum), count: cat[c].count, share: total ? cat[c].sum / total : 0 })),
      months: Object.keys(months).sort().map((m) => ({ month: m, amount: round2(months[m]) })),
      anomalies: period.filter((t) => t.anomaly).sort((a, b) => b.amount - a.amount).map(out),
      transactions: [...period].sort((a, b) => b.day - a.day || b.id - a.id).map(out),
      all_categories: CATEGORIES,
    };
  }

  // ---------- демо-выписка ----------
  function demoCsv(months = 4) {
    let seed = 42;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const uni = (a, b) => a + rnd() * (b - a), int = (a, b) => Math.floor(uni(a, b + 1)), choice = (a) => a[Math.floor(rnd() * a.length)];
    const now = new Date(), end = dayOf(now.getFullYear(), now.getMonth() + 1, now.getDate());
    const start = addMonths(end, -months) + 1;
    const rows = [];
    const add = (day, desc, amount) => { if (day >= start && day <= end) rows.push([day * 1e6 + int(25000, 86000), desc, round2(amount)]); };
    const card = int(1000, 9999);
    const dm = (d) => { const [, m, dd] = ymd(d); return `${String(dd).padStart(2, "0")}.${String(m).padStart(2, "0")}`; };
    const monthly = [
      [5, "NETFLIX.COM AMSTERDAM NL", () => 999], [11, "SPOTIFY P1A2B3C4 STOCKHOLM SE", () => 299],
      [14, "YANDEX*PLUS MOSKVA RUS", (i) => (i < months - 1 ? 299 : 399)], [19, "APPLE.COM/BILL ICLOUD 200GB", () => 149],
      [23, "OPENAI *CHATGPT SUBSCR SAN FRANCISCO US", () => 2000 * uni(0.96, 1.05)], [2, "Фитнес-клуб ALEX FITNESS абонемент", () => 3490],
      [27, "Перевод по номеру телефона Анна К. аренда", () => 35000], [8, "МТС мобильная связь оплата", () => 650],
    ];
    for (let i = 0; i <= months; i++) for (const [d, desc, amt] of monthly) {
      const [y, m] = ymd(addMonths(end, -months + i));
      const day = dayOf(y, m, Math.min(d, 28)) + (rnd() < 0.25 ? 1 : 0);
      add(day, `Оплата товаров и услуг. ${desc} *${card} ${dm(day)} код ${int(100000, 999999)}`, -amt(i));
    }
    for (let d = start + ((4 - (start % 7) + 7) % 7); d <= end; d += 7) { // 1970-01-05 — понедельник, start%7==4 → понедельник
      add(d, `Покупка. ROBOSCHOOL робототехника занятие *${card}`, -1500);
      add(d + 4, `LITRES.RU подписка неделя *${card} RRN ${int(100000, 999999)}`, -99);
    }
    const G = ["ПЯТЕРОЧКА 7621 MOSKVA RUS", "ПЕРЕКРЕСТОК ТЦ ГАГАРИНСКИЙ", "VKUSVILL 1124 MOSKVA", "MAGNIT MM ZVEZDNYJ"],
      D = ["YANDEX*EDA MOSKVA", "SAMOKAT.RU MOSKVA", "DELIVERY CLUB ZAKAZ"],
      C = ["COFIX 0213 MOSKVA", "SURF COFFEE X ARBAT", "ДОДО ПИЦЦА МОСКВА 12", "Теремок ТЦ Европейский", "KFC 7744"],
      T = ["YANDEX*GO TAXI MOSKVA", "CITYMOBIL ПОЕЗДКА"], S = ["OZON.RU ЗАКАЗ", "WILDBERRIES WB ЗАКАЗ", "ЛЕТУАЛЬ МАГАЗИН 34", "СПОРТМАСТЕР ТЦ"],
      O = ["АПТЕКА РИГЛА 56", "ПАРИКМАХЕРСКАЯ ТОПГАН", "ЖКУ МОСКВА ЕПД", "ХОЗМАГ У ДОМА"];
    for (let d = start; d <= end; d++) {
      if (rnd() < 0.55) add(d, `Оплата товаров и услуг. ${choice(G)} *${card}`, -uni(350, 3200));
      if (rnd() < 0.25) add(d, `Оплата товаров и услуг. ${choice(D)} *${card}`, -uni(600, 2400));
      if (rnd() < 0.45) add(d, `Оплата товаров и услуг. ${choice(C)} *${card}`, -uni(180, 1400));
      if (rnd() < 0.35) add(d, `${choice(T)} *${card} ${dm(d)}.${ymd(d)[0]}`, -uni(220, 1100));
      if (rnd() < 0.6) add(d, `MOSMETRO TROIKA *${card}`, -63);
      if (rnd() < 0.12) add(d, `Оплата товаров и услуг. ${choice(S)} *${card}`, -uni(500, 6500));
      if (rnd() < 0.08) add(d, `${choice(O)} *${card}`, -uni(300, 4500));
      if (rnd() < 0.04) add(d, `Снятие наличных ATM SBERBANK ${int(100000, 999999)}`, -choice([3000, 5000, 10000]));
      if ([5, 20].includes(ymd(d)[2])) add(d, "Зачисление зарплаты ООО РОМАШКА", 95000);
    }
    add(end - int(30, 60), `Оплата товаров и услуг. М.ВИДЕО ИНТЕРНЕТ-МАГАЗИН *${card}`, -64990);
    add(end - int(5, 25), `AEROFLOT BILET MOSKVA-SOCHI *${card}`, -27400);
    rows.sort((a, b) => a[0] - b[0]);
    const fmt = (x) => (x < 0 ? "-" : "+") + Math.abs(x).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, " ").replace(".", ",");
    const lines = rows.map(([k, desc, a]) => {
      const day = Math.floor(k / 1e6), sec = k % 1e6, [y, m, d] = ymd(day);
      const hh = String(Math.floor(sec / 3600)).padStart(2, "0"), mm = String(Math.floor(sec / 60) % 60).padStart(2, "0"), ss = String(sec % 60).padStart(2, "0");
      return `${String(d).padStart(2, "0")}.${String(m).padStart(2, "0")}.${y} ${hh}:${mm}:${ss};${desc};${fmt(a)};RUB;OK`;
    });
    return ["Дата операции;Описание;Сумма операции;Валюта;Статус", ...lines].join("\n");
  }

  // ---------- правила (только в этом браузере) ----------
  const RULES_KEY = "subtracker-rules-v1";
  const DEFAULT_SETTINGS = { amount_tolerance: 0.1, anomaly_multiplier: 3, top_n: 5 };
  let memRules = null;
  function loadRules() {
    let r = memRules;
    if (!r) { try { r = JSON.parse(localStorage.getItem(RULES_KEY) || "null"); } catch (e) { r = null; } }
    r = r || {};
    return { category_overrides: { ...(r.category_overrides || {}) }, not_subscription: [...new Set(r.not_subscription || [])].sort(), settings: { ...DEFAULT_SETTINGS, ...(r.settings || {}) } };
  }
  function saveRules(r) { memRules = r; try { localStorage.setItem(RULES_KEY, JSON.stringify(r)); } catch (e) {} }

  // ---------- «API» с теми же ответами, что у FastAPI-бэкенда ----------
  const st = { table: null, mapping: null, expenses: null, source: null, warnings: [], info: {} };

  function detectCurrency(t) {
    const col = t.columns.find((c) => /валют|currency/i.test(c));
    if (!col) return null;
    const cnt = {};
    t.rows.forEach((r) => { const v = String(r[col]).trim().toUpperCase(); if (/^[A-Z]{3}$/.test(v)) cnt[v] = (cnt[v] || 0) + 1; });
    return Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0] || null;
  }
  function load(t, mapping, source) {
    const { expenses, warnings } = normalize(t, mapping);
    Object.assign(st, { table: t, mapping, expenses, source, warnings, info: { encoding: t.encoding, delimiter: t.delimiter, rows: t.rows.length, currency: detectCurrency(t) } });
    return report();
  }
  function report(start, end) {
    if (!st.expenses) fail("Сначала загрузите выписку или демо-данные.");
    const rules = loadRules();
    const r = analyze(st.expenses, rules, start, end);
    r.meta = { source: st.source, warnings: st.warnings, mapping: st.mapping, ...st.info, columns: st.table.columns, preview: st.table.rows.slice(0, 5), anomaly_multiplier: rules.settings.anomaly_multiplier };
    return r;
  }

  async function localApi(path, opts = {}) {
    const url = new URL(path, "https://local.invalid");
    const body = typeof opts.body === "string" ? JSON.parse(opts.body) : opts.body;
    switch (url.pathname) {
      case "/api/upload": {
        const file = body.get("file");
        if (!/\.(csv|txt|tsv)$/i.test(file.name || "")) fail("Поддерживаются только CSV-файлы (.csv, .txt, .tsv).");
        if (file.size > 20 * 1024 * 1024) fail("Файл больше 20 МБ.");
        const t = readTable(await file.arrayBuffer());
        const g = guessMapping(t);
        const chosen = body.get("mapping");
        if (chosen) return load(t, { ...g.mapping, ...JSON.parse(chosen) }, file.name);
        if (g.needs) return { needs_mapping: true, guess: g.mapping, source: file.name, encoding: t.encoding, delimiter: t.delimiter, rows: t.rows.length, columns: t.columns, preview: t.rows.slice(0, 5) };
        return load(t, g.mapping, file.name);
      }
      case "/api/remap":
        if (!st.table) fail("Нет загруженной выписки.");
        return load(st.table, body, st.source);
      case "/api/demo": {
        const t = readTable(new TextEncoder().encode(demoCsv()).buffer);
        return load(t, guessMapping(t).mapping, "Демо-выписка");
      }
      case "/api/analysis":
        return report(url.searchParams.get("start") || "", url.searchParams.get("end") || "");
      case "/api/rules/category": {
        if (body.category !== null && !CATEGORIES.includes(body.category)) fail("Неизвестная категория.");
        const r = loadRules();
        if (body.category === null) delete r.category_overrides[body.merchant_key];
        else r.category_overrides[body.merchant_key] = body.category;
        saveRules(r);
        return { ok: true };
      }
      case "/api/rules/subscription": {
        const r = loadRules(), keys = new Set(r.not_subscription);
        body.is_subscription ? keys.delete(body.merchant_key) : keys.add(body.merchant_key);
        r.not_subscription = [...keys].sort();
        saveRules(r);
        return { ok: true };
      }
      case "/api/rules/reset": {
        const r = loadRules();
        r.category_overrides = {};
        r.not_subscription = [];
        saveRules(r);
        return { ok: true };
      }
    }
    fail("Неизвестный запрос.");
  }

  function exportText(fmt, start, end) {
    const r = report(start, end);
    if (fmt === "json") { delete r.meta; return JSON.stringify(r, null, 2); }
    const q = (v) => (/[;"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const head = "Дата;Описание;Получатель;Категория;Сумма;Подписка;Аномалия";
    return [head, ...r.transactions.map((t) => [t.date, t.description, t.merchant, t.category, String(t.amount).replace(".", ","), t.is_subscription ? "да" : "", t.anomaly].map(q).join(";"))].join("\n");
  }

  window.Engine = { localApi, exportText, demoCsv, _test: { parseAmount, merchantKey, displayName, readTable, guessMapping, analyze, normalize, loadRules } };
})();
