"use strict";

const $ = (s) => document.querySelector(s);
const state = { report: null, start: "", end: "", txLimit: 100, pendingFile: null, mappingMode: "upload", charts: {} };

// ---------- утилиты ----------
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const CURRENCY_SIGN = { RUB: "₽", RUR: "₽", KZT: "₸", USD: "$", EUR: "€", BYN: "Br", UZS: "сум" };
function money(x, digits = 0) {
  const cur = state.report?.meta?.currency;
  const n = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(x);
  return cur ? `${n} ${CURRENCY_SIGN[cur] || cur}` : n;
}
const fmtDate = (iso) => (iso ? new Date(iso + "T00:00:00").toLocaleDateString("ru-RU", { day: "numeric", month: "short", year: "numeric" }) : "—");
const plural = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};

function toast(msg, kind = "ok") {
  const el = $("#toast");
  el.textContent = msg;
  el.className = `fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-xl px-4 py-3 text-sm text-white shadow-lg ${kind === "error" ? "bg-red-600" : "bg-slate-900 dark:bg-slate-700"}`;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.add("hidden"), kind === "error" ? 6000 : 2500);
}

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, opts);
  } catch (e) {
    throw new Error("Сервер недоступен. Проверьте, что приложение запущено (python run.py).");
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const d = body.detail;
    throw new Error(typeof d === "string" ? d : Array.isArray(d) ? d.map((x) => x.msg).join("; ") : `Ошибка ${res.status}`);
  }
  return body;
}

const jsonPost = (path, data) => api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });

// ---------- загрузка ----------
async function uploadFile(file, mapping = null) {
  $("#upload-status").textContent = `Анализирую «${file.name}»…`;
  const fd = new FormData();
  fd.append("file", file);
  if (mapping) fd.append("mapping", JSON.stringify(mapping));
  try {
    const data = await api("/api/upload", { method: "POST", body: fd });
    if (data.needs_mapping) {
      state.pendingFile = file;
      openMapping(data, "upload");
      $("#upload-status").textContent = "";
      return;
    }
    onReport(data, true);
  } catch (e) {
    $("#upload-status").innerHTML = `<span class="text-red-600">${esc(e.message)}</span>`;
    toast(e.message, "error");
  }
}

async function loadDemo() {
  $("#upload-status").textContent = "Генерирую демо-выписку…";
  try {
    onReport(await api("/api/demo", { method: "POST" }), true);
  } catch (e) {
    $("#upload-status").innerHTML = `<span class="text-red-600">${esc(e.message)}</span>`;
  }
}

async function refresh() {
  const q = new URLSearchParams();
  if (state.start) q.set("start", state.start);
  if (state.end) q.set("end", state.end);
  try {
    onReport(await api(`/api/analysis?${q}`));
  } catch (e) {
    toast(e.message, "error");
  }
}

function onReport(report, fresh = false) {
  state.report = report;
  if (fresh) {
    state.start = "";
    state.end = "";
    state.txLimit = 100;
    $("#search").value = "";
    $("#cat-filter").value = "";
    $("#only-anomalies").checked = false;
    $("#upload-status").textContent = "";
  }
  $("#upload-view").classList.add("hidden");
  $("#dashboard").classList.remove("hidden");
  render();
}

function showUpload() {
  $("#dashboard").classList.add("hidden");
  $("#upload-view").classList.remove("hidden");
  $("#file-input").value = "";
}

// ---------- сопоставление колонок ----------
function openMapping(payload, mode) {
  state.mappingMode = mode;
  const form = $("#mapping-form");
  const cols = payload.columns;
  const guess = payload.guess || payload.mapping || {};
  for (const key of ["date", "amount", "description", "credit"]) {
    const sel = form.elements[key];
    const opts = key === "credit" ? ['<option value="">— нет —</option>'] : ['<option value="" disabled>Выберите…</option>'];
    sel.innerHTML = opts.concat(cols.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`)).join("");
    sel.value = guess[key] || "";
  }
  const rows = payload.preview || [];
  $("#mapping-preview").innerHTML =
    `<thead class="bg-slate-50 dark:bg-slate-950/50"><tr>${cols.map((c) => `<th class="px-3 py-2 text-left font-medium whitespace-nowrap">${esc(c)}</th>`).join("")}</tr></thead>` +
    `<tbody>${rows.map((r) => `<tr class="border-t border-slate-100 dark:border-slate-800">${cols.map((c) => `<td class="px-3 py-1.5 whitespace-nowrap max-w-56 truncate">${esc(r[c])}</td>`).join("")}</tr>`).join("")}</tbody>`;
  $("#mapping-error").textContent = "";
  $("#mapping-dialog").showModal();
}

$("#mapping-form").addEventListener("submit", async (ev) => {
  if (ev.submitter?.value !== "ok") return;
  ev.preventDefault();
  const f = ev.target.elements;
  const mapping = { date: f.date.value, amount: f.amount.value, description: f.description.value, credit: f.credit.value || null };
  if (!mapping.date || !mapping.amount || !mapping.description) {
    $("#mapping-error").textContent = "Выберите колонки даты, суммы и описания.";
    return;
  }
  if (new Set([mapping.date, mapping.amount, mapping.description]).size < 3) {
    $("#mapping-error").textContent = "Дата, сумма и описание должны быть разными колонками.";
    return;
  }
  try {
    if (state.mappingMode === "upload") {
      const fd = new FormData();
      fd.append("file", state.pendingFile);
      fd.append("mapping", JSON.stringify(mapping));
      const r = await api("/api/upload", { method: "POST", body: fd });
      $("#mapping-dialog").close();
      onReport(r, true);
    } else {
      const r = await jsonPost("/api/remap", mapping);
      $("#mapping-dialog").close();
      onReport(r, true);
    }
  } catch (e) {
    $("#mapping-error").textContent = e.message;
  }
});

// ---------- отрисовка ----------
function render() {
  const r = state.report;
  const { kpi, period, meta } = r;
  $("#source-chip").textContent = meta.source;
  $("#meta-line").textContent =
    `${fmtDate(period.start)} — ${fmtDate(period.end)} · ${kpi.transactions} ${plural(kpi.transactions, "расход", "расхода", "расходов")} · средний чек ${money(kpi.avg_check)}`;
  $("#date-start").min = $("#date-end").min = period.data_start;
  $("#date-start").max = $("#date-end").max = period.data_end;
  $("#date-start").value = state.start;
  $("#date-end").value = state.end;

  const w = meta.warnings || [];
  $("#warnings").classList.toggle("hidden", !w.length);
  $("#warnings").innerHTML = w.map((x) => `⚠️ ${esc(x)}`).join("<br>");

  renderActions();
  renderPresets();
  renderKpis(kpi, r.subscriptions);
  renderSubs(r.subscriptions, r.dismissed_subscriptions);
  renderAnomalies(r.anomalies, kpi);
  renderCharts(r);
  renderCategoryFilter(r.all_categories);
  renderTable();
}

function renderActions() {
  const q = new URLSearchParams();
  if (state.start) q.set("start", state.start);
  if (state.end) q.set("end", state.end);
  const html = `
    <button class="btn-ghost" data-act="new">Другая выписка</button>
    <button class="btn-ghost" data-act="remap" title="Изменить сопоставление колонок">Колонки</button>
    <a class="btn-ghost" href="/api/export?fmt=csv&${q}" download>⬇ CSV</a>
    <a class="btn-ghost" href="/api/export?fmt=json&${q}" download>⬇ JSON</a>`;
  for (const id of ["#header-actions", "#mobile-actions"]) $(id).innerHTML = html;
}

document.addEventListener("click", (ev) => {
  const act = ev.target.closest("[data-act]")?.dataset.act;
  if (act === "new") showUpload();
  if (act === "remap") openMapping(state.report.meta, "remap");
});

function renderPresets() {
  const end = state.report.period.data_end;
  const shift = (days) => {
    const d = new Date(end + "T00:00:00");
    d.setDate(d.getDate() - days + 1);
    return d.toLocaleDateString("sv-SE");
  };
  const presets = [["Всё", "", ""], ["30 дней", shift(30), end], ["90 дней", shift(90), end]];
  $("#presets").innerHTML = presets
    .map(([label, s, e]) => {
      const on = state.start === s && state.end === e;
      return `<button class="btn !px-3 !py-2 ${on ? "bg-blue-600 text-white" : "btn-ghost"}" data-start="${s}" data-end="${e}">${label}</button>`;
    })
    .join("");
  $("#presets").querySelectorAll("button").forEach((b) =>
    b.addEventListener("click", () => {
      state.start = b.dataset.start;
      state.end = b.dataset.end;
      refresh();
    })
  );
}

function renderKpis(k, subs) {
  const active = subs.filter((s) => s.active);
  const top = [...active].sort((a, b) => b.yearly_amount - a.yearly_amount)[0];
  const tiles = [
    ["Расходы за период", money(k.total_expenses), `${k.transactions} ${plural(k.transactions, "операция", "операции", "операций")}`],
    ["Подписки в месяц", money(k.subscriptions_monthly), "в месячном эквиваленте"],
    ["Подписки за год", money(k.subscriptions_yearly), top ? `дороже всего: ${top.name} — ${money(top.yearly_amount)}/год` : "прогноз: месяц × 12"],
    ["Активных подписок", String(k.active_subscriptions), subs.length > active.length ? `ещё ${subs.length - active.length} неактивн.` : "списывались недавно"],
  ];
  $("#kpis").innerHTML = tiles
    .map(
      ([label, value, sub], i) => `
      <div class="card ${i === 2 ? "ring-1 ring-blue-200 dark:ring-blue-900" : ""}">
        <div class="text-xs font-medium muted">${label}</div>
        <div class="mt-2 text-2xl font-semibold tabular sm:text-3xl">${value}</div>
        <div class="mt-1 truncate text-xs muted" title="${esc(sub)}">${esc(sub)}</div>
      </div>`
    )
    .join("");
}

function renderSubs(subs, dismissed) {
  $("#subs-count").textContent = `${subs.length}`;
  if (!subs.length) {
    $("#subs-list").innerHTML = `<li class="py-6 text-center text-sm muted">Регулярных списаний не найдено. Для поиска нужны хотя бы 2 месяца истории.</li>`;
  } else {
    $("#subs-list").innerHTML = subs
      .map((s) => {
        const badges = [];
        if (!s.active) badges.push(`<span class="chip bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">не списывалась с ${fmtDate(s.last_date)}</span>`);
        if (s.price_change) {
          const up = s.price_change.to > s.price_change.from;
          badges.push(`<span class="chip ${up ? "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300" : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"}">${up ? "▲ подорожала" : "▼ подешевела"}: ${money(s.price_change.from)} → ${money(s.price_change.to)}</span>`);
        }
        if (s.is_transfer) badges.push(`<span class="chip bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300">похоже на перевод — проверьте</span>`);
        return `
        <li class="flex flex-col gap-3 py-3 sm:flex-row sm:items-center ${s.active ? "" : "opacity-70"}">
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="truncate font-medium" title="${esc(s.name)}">${esc(s.name)}</span>
              <span class="chip bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300">${esc(s.period_label)}</span>
              ${badges.join("")}
            </div>
            <div class="mt-1 text-xs muted">
              ${s.count} ${plural(s.count, "списание", "списания", "списаний")} · последнее ${fmtDate(s.last_date)} · ${s.active ? `следующее ≈ ${fmtDate(s.next_date)}` : "возможно, отменена"}
            </div>
          </div>
          <div class="flex items-center gap-4 sm:text-right">
            <div class="tabular">
              <div class="font-semibold">${money(s.last_amount)}</div>
              <div class="text-xs muted">${money(s.yearly_amount)} в год</div>
            </div>
            <button class="btn-ghost !px-3 !py-1.5 text-xs" data-dismiss="${esc(s.merchant_key)}" title="Это не подписка — больше не показывать">Не подписка</button>
          </div>
        </li>`;
      })
      .join("");
  }
  $("#dismissed-box").classList.toggle("hidden", !dismissed.length);
  $("#dismissed-count").textContent = dismissed.length;
  $("#dismissed-list").innerHTML = dismissed
    .map(
      (s) => `<li class="flex items-center justify-between gap-2 text-sm">
        <span class="truncate muted">${esc(s.name)} · ${money(s.last_amount)} · ${esc(s.period_label.toLowerCase())}</span>
        <button class="text-xs text-blue-600 hover:underline dark:text-blue-400" data-restore="${esc(s.merchant_key)}">Вернуть</button></li>`
    )
    .join("");
}

document.addEventListener("click", async (ev) => {
  const dismiss = ev.target.closest("[data-dismiss]")?.dataset.dismiss;
  const restore = ev.target.closest("[data-restore]")?.dataset.restore;
  const key = dismiss ?? restore;
  if (key === undefined) return;
  try {
    await jsonPost("/api/rules/subscription", { merchant_key: key, is_subscription: restore !== undefined });
    toast(dismiss !== undefined ? "Снято с подписок — правило сохранено" : "Возвращено в подписки");
    refresh();
  } catch (e) {
    toast(e.message, "error");
  }
});

function renderAnomalies(list, kpi) {
  $("#anomaly-hint").textContent = `Топ-5 крупнейших и траты ≥ ${state.report.meta.anomaly_multiplier ?? 3}× среднего чека (${money(kpi.avg_check)}). Регулярные платежи не учитываются.`;
  if (!list.length) {
    $("#anomaly-list").innerHTML = `<li class="text-sm muted">Ничего необычного.</li>`;
    return;
  }
  const shown = list.slice(0, 8);
  $("#anomaly-list").innerHTML =
    shown
      .map(
        (t) => `
    <li class="flex items-start justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-950/60">
      <div class="min-w-0">
        <div class="truncate text-sm font-medium" title="${esc(t.description)}">${esc(t.merchant)}</div>
        <div class="text-xs muted">${fmtDate(t.date)} · ${esc(t.category)}</div>
        <div class="text-xs text-amber-700 dark:text-amber-400">${esc(t.anomaly)}</div>
      </div>
      <div class="shrink-0 font-semibold tabular">${money(t.amount)}</div>
    </li>`
      )
      .join("") +
    (list.length > shown.length
      ? `<li><button class="text-sm text-blue-600 hover:underline dark:text-blue-400" id="show-all-anomalies">Все ${list.length} в таблице →</button></li>`
      : "");
  $("#show-all-anomalies")?.addEventListener("click", () => {
    $("#only-anomalies").checked = true;
    renderTable();
    $("#tx-body").scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

// ---------- графики ----------
function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function renderCharts(r) {
  const c1 = cssVar("--chart-1"), grid = cssVar("--chart-grid"), text = cssVar("--chart-text");
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.color = text;
  const total = r.kpi.total_expenses || 1;
  const tooltip = {
    backgroundColor: document.documentElement.classList.contains("dark") ? "#0f172a" : "#ffffff",
    titleColor: document.documentElement.classList.contains("dark") ? "#f1f5f9" : "#0f172a",
    bodyColor: text,
    borderColor: grid,
    borderWidth: 1,
    padding: 10,
    displayColors: false,
  };
  const valueAxis = {
    grid: { color: grid, drawTicks: false },
    border: { display: false },
    ticks: { padding: 6, maxRotation: 0, maxTicksLimit: 6, callback: (v) => new Intl.NumberFormat("ru-RU", { notation: "compact" }).format(v) },
  };
  const catAxis = { grid: { display: false }, border: { color: grid } };

  state.charts.cat?.destroy();
  state.charts.cat = new Chart($("#cat-chart"), {
    type: "bar",
    data: {
      labels: r.categories.map((c) => c.category),
      datasets: [{ data: r.categories.map((c) => c.amount), backgroundColor: c1, hoverBackgroundColor: c1, borderRadius: 4, borderSkipped: "start", maxBarThickness: 22, categoryPercentage: 0.8, barPercentage: 0.9 }],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: { ...tooltip, callbacks: { label: (ctx) => `${money(ctx.raw)} · ${((ctx.raw / total) * 100).toFixed(1)}% · ${r.categories[ctx.dataIndex].count} опер.` } },
      },
      scales: { x: valueAxis, y: { ...catAxis, ticks: { autoSkip: false } } },
      onClick: (_, els) => {
        if (!els.length) return;
        $("#cat-filter").value = r.categories[els[0].index].category;
        renderTable();
        $("#tx-body").scrollIntoView({ behavior: "smooth", block: "start" });
      },
      onHover: (ev, els) => (ev.native.target.style.cursor = els.length ? "pointer" : "default"),
    },
  });

  state.charts.month?.destroy();
  const monthLabel = (m) => new Date(m + "-01T00:00:00").toLocaleDateString("ru-RU", { month: "short", year: "2-digit" });
  state.charts.month = new Chart($("#month-chart"), {
    type: "bar",
    data: {
      labels: r.months.map((m) => monthLabel(m.month)),
      datasets: [{ data: r.months.map((m) => m.amount), backgroundColor: c1, hoverBackgroundColor: c1, borderRadius: 4, borderSkipped: "start", maxBarThickness: 48 }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { ...tooltip, callbacks: { label: (ctx) => money(ctx.raw) } } },
      scales: { y: valueAxis, x: catAxis },
    },
  });
}

// ---------- таблица ----------
function renderCategoryFilter(cats) {
  const sel = $("#cat-filter");
  const cur = sel.value;
  sel.innerHTML = `<option value="">Все категории</option>` + cats.map((c) => `<option>${esc(c)}</option>`).join("");
  sel.value = cur;
}

function filteredTx() {
  const q = $("#search").value.trim().toLowerCase();
  const cat = $("#cat-filter").value;
  const onlyA = $("#only-anomalies").checked;
  return state.report.transactions.filter(
    (t) => (!q || t.description.toLowerCase().includes(q) || t.merchant.toLowerCase().includes(q)) && (!cat || t.category === cat) && (!onlyA || t.anomaly)
  );
}

function renderTable() {
  const rows = filteredTx();
  const cats = state.report.all_categories;
  const shown = rows.slice(0, state.txLimit);
  $("#tx-body").innerHTML = shown.length
    ? shown
        .map(
          (t) => `
    <tr class="${t.anomaly ? "bg-amber-50/70 dark:bg-amber-950/25" : ""}">
      <td class="whitespace-nowrap px-5 py-2.5 muted tabular">${fmtDate(t.date)}</td>
      <td class="max-w-md px-3 py-2.5">
        <div class="flex items-center gap-2">
          <span class="truncate font-medium" title="${esc(t.description)}">${esc(t.merchant)}</span>
          ${t.is_subscription ? `<span class="chip bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300">подписка</span>` : ""}
          ${t.anomaly ? `<span class="chip bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200" title="${esc(t.anomaly)}">⚠ крупная</span>` : ""}
        </div>
        <div class="truncate text-xs muted" title="${esc(t.description)}">${esc(t.description)}</div>
      </td>
      <td class="px-3 py-2.5">
        <select class="input !py-1 text-xs" data-key="${esc(t.merchant_key)}" title="${t.category_source === "rule" ? "Задано вашим правилом" : "Определено автоматически"}">
          ${cats.map((c) => `<option ${c === t.category ? "selected" : ""}>${esc(c)}</option>`).join("")}
        </select>
        ${t.category_source === "rule" ? `<span class="ml-1 text-xs muted" title="Ваше правило">✎</span>` : ""}
      </td>
      <td class="whitespace-nowrap px-5 py-2.5 text-right font-medium tabular">${money(t.amount, 2)}</td>
    </tr>`
        )
        .join("")
    : `<tr><td colspan="4" class="px-5 py-10 text-center muted">Ничего не найдено</td></tr>`;
  const sum = rows.reduce((a, t) => a + t.amount, 0);
  $("#tx-summary").textContent = `Показано ${shown.length} из ${rows.length} · сумма ${money(sum)}`;
  $("#tx-more").classList.toggle("hidden", rows.length <= shown.length);
}

$("#tx-body").addEventListener("change", async (ev) => {
  const sel = ev.target.closest("select[data-key]");
  if (!sel) return;
  try {
    await jsonPost("/api/rules/category", { merchant_key: sel.dataset.key, category: sel.value });
    toast(`Правило сохранено: все операции этого получателя → «${sel.value}»`);
    refresh();
  } catch (e) {
    toast(e.message, "error");
  }
});

// ---------- события ----------
$("#tx-more").addEventListener("click", () => {
  state.txLimit += 200;
  renderTable();
});
let searchTimer;
$("#search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.txLimit = 100; renderTable(); }, 150);
});
$("#cat-filter").addEventListener("change", () => { state.txLimit = 100; renderTable(); });
$("#only-anomalies").addEventListener("change", () => { state.txLimit = 100; renderTable(); });
for (const id of ["#date-start", "#date-end"]) {
  $(id).addEventListener("change", () => {
    state.start = $("#date-start").value;
    state.end = $("#date-end").value;
    if (state.start && state.end && state.start > state.end) return toast("Начало периода позже конца", "error");
    refresh();
  });
}

$("#demo-btn").addEventListener("click", loadDemo);
$("#file-input").addEventListener("change", (e) => e.target.files[0] && uploadFile(e.target.files[0]));
const dz = $("#dropzone");
["dragenter", "dragover"].forEach((t) => dz.addEventListener(t, (e) => { e.preventDefault(); dz.classList.add("drag"); }));
["dragleave", "drop"].forEach((t) => dz.addEventListener(t, (e) => { e.preventDefault(); dz.classList.remove("drag"); }));
dz.addEventListener("drop", (e) => e.dataTransfer.files[0] && uploadFile(e.dataTransfer.files[0]));
// Файл, брошенный мимо зоны, не должен открываться браузером.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

$("#theme-toggle").addEventListener("click", () => {
  const dark = document.documentElement.classList.toggle("dark");
  try { localStorage.setItem("theme", dark ? "dark" : "light"); } catch (e) {}
  if (state.report) renderCharts(state.report);
});

// Если сервер уже держит выписку (например, после перезагрузки страницы) — показать её.
fetch("/api/status").then((r) => r.json()).then((s) => s.loaded && api("/api/analysis").then((r) => onReport(r, true))).catch(() => {});
