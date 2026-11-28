"use strict";
/* ИИ-ассистент автономной версии: отвечает Claude через возможность страницы `sample`
   (аккаунт того, кто открыл страницу). В модель уходит только сводка, без исходных строк выписки. */

const ai = { sample: null, history: [], busy: false, ctl: null };
const PRESETS = [
  "Где я могу сэкономить?",
  "Какие подписки выглядят лишними?",
  "Что необычного в моих тратах?",
  "Сравни месяцы: что выросло?",
];

const AI_RULES = `Ты — финансовый помощник внутри приложения «Трекер подписок и скрытых трат».
Ниже сводка расходов пользователя из банковской выписки (JSON). Поступления в ней не учтены.
Отвечай по-русски, конкретно и по делу, опираясь только на эти данные:
- называй конкретных получателей, суммы и даты из сводки, считай в валюте сводки;
- когда советуешь сэкономить, оценивай экономию в месяц и в год;
- не выдумывай траты, которых нет в данных; если данных не хватает — так и скажи;
- регулярный перевод частному лицу может быть арендой или долгом — не называй его «лишней подпиской» без оговорки;
- формат: короткие абзацы и маркированные списки, **жирным** только ключевые цифры; без таблиц;
- длина — до 250 слов, если пользователь не просит подробнее.`;

function aiContext() {
  const r = state.report;
  const byMerchant = {};
  for (const t of r.transactions) {
    const m = (byMerchant[t.merchant] ||= { amount: 0, count: 0, category: t.category });
    m.amount += t.amount;
    m.count++;
  }
  const top = Object.entries(byMerchant).sort((a, b) => b[1].amount - a[1].amount).slice(0, 30)
    .map(([name, v]) => ({ name, amount: Math.round(v.amount * 100) / 100, count: v.count, category: v.category }));
  return {
    currency: r.meta.currency,
    period: r.period,
    kpi: r.kpi,
    categories: r.categories.map(({ category, amount, count }) => ({ category, amount, count })),
    months: r.months,
    subscriptions: r.subscriptions.map((s) => ({ name: s.name, period: s.period_label, last_amount: s.last_amount, monthly_amount: s.monthly_amount,
      yearly_amount: s.yearly_amount, count: s.count, last_date: s.last_date, next_date: s.next_date, active: s.active, price_change: s.price_change })),
    top_merchants: top,
    large_purchases: r.anomalies.slice(0, 10).map((a) => ({ date: a.date, merchant: a.merchant, amount: a.amount, category: a.category })),
  };
}

const AI_ERRORS = {
  not_granted: "Доступ к Claude для этой страницы не разрешён.",
  sampling_disabled: "Claude недоступен для этого аккаунта.",
  rate_limited: "Слишком много запросов или исчерпан лимит Claude — попробуйте позже.",
  session_expired: "Сессия истекла — войдите в claude.ai заново.",
  refused: "Claude отказался отвечать на этот запрос — переформулируйте вопрос.",
  empty_completion: "Claude вернул пустой ответ — попробуйте короче.",
  invalid_json: "Не удалось разобрать ответ — попробуйте ещё раз.",
  prompt_too_large: "Слишком большая выписка для одного запроса — сузьте период.",
};
const aiErr = (e) => AI_ERRORS[e?.code] || "Не удалось получить ответ от Claude — попробуйте ещё раз.";
const AI_HIDE = new Set(["not_granted", "sampling_disabled", "not_declared", "capability_disabled", "capability_removed"]);

// Безопасный mini-markdown: сначала экранируем, потом размечаем.
function md(text) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/(^|[\s(])_(.+?)_(?=[\s).,!?]|$)/g, "$1<em>$2</em>");
  const out = [];
  let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trimEnd();
    let m;
    if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) {
      if (list !== "ul") { close(); out.push('<ul class="ml-5 list-disc space-y-1">'); list = "ul"; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      if (list !== "ol") { close(); out.push('<ol class="ml-5 list-decimal space-y-1">'); list = "ol"; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = line.match(/^#{1,6}\s+(.*)$/))) { close(); out.push(`<p class="font-semibold">${inline(m[1])}</p>`); }
    else if (!line.trim()) close();
    else { close(); out.push(`<p>${inline(line)}</p>`); }
  }
  close();
  return out.join("");
}

function aiSetAvailable(ok, note) {
  $("#ai-ready").classList.toggle("hidden", !ok);
  $("#ai-off").classList.toggle("hidden", ok);
  if (note) $("#ai-off").textContent = note;
}

function aiRenderThread(liveText) {
  const bubbles = ai.history.map((m) =>
    m.role === "user"
      ? `<div class="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-blue-600 px-4 py-2 text-sm text-white">${esc(m.content)}</div>`
      : m.role === "error"
      ? `<div class="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">${esc(m.content)}</div>`
      : `<div class="space-y-2 rounded-2xl rounded-bl-md bg-slate-50 px-4 py-3 text-sm leading-relaxed dark:bg-slate-950/60">${md(m.content)}</div>`
  );
  if (ai.busy) {
    bubbles.push(liveText
      ? `<div class="space-y-2 rounded-2xl rounded-bl-md bg-slate-50 px-4 py-3 text-sm leading-relaxed dark:bg-slate-950/60">${md(liveText)}</div>`
      : `<div class="w-fit rounded-2xl bg-slate-50 px-4 py-3 text-sm muted dark:bg-slate-950/60">Думаю…</div>`);
  }
  $("#ai-thread").innerHTML = bubbles.join("");
}

function aiSetBusy(b) {
  ai.busy = b;
  $("#ai-send").classList.toggle("hidden", b);
  $("#ai-stop").classList.toggle("hidden", !b);
  $("#ai-input").disabled = b;
  document.querySelectorAll("[data-ai-preset]").forEach((x) => (x.disabled = b));
}

async function aiAsk(question) {
  question = question.trim();
  if (!question || ai.busy || !ai.sample || !state.report) return;
  const prior = ai.history.filter((m) => m.role === "user" || m.role === "assistant").slice(-6);
  ai.history.push({ role: "user", content: question });
  aiSetBusy(true);
  aiRenderThread();
  ai.ctl = new AbortController();
  const turns = [
    { role: "user", content: `${AI_RULES}\n\nСводка моих расходов:\n${JSON.stringify(aiContext())}` },
    ...prior,
    { role: "user", content: question },
  ];
  try {
    const { text, truncated } = await ai.sample(turns, { cache: false, signal: ai.ctl.signal, onText: ({ text }) => aiRenderThread(text) });
    ai.history.push({ role: "assistant", content: truncated ? text + "\n\n_(ответ обрезан — попросите продолжить)_" : text });
  } catch (e) {
    if (e?.text) ai.history.push({ role: "assistant", content: e.text + (e.code === "cancelled" ? "\n\n_(остановлено)_" : "") });
    if (e?.code !== "cancelled") ai.history.push({ role: "error", content: aiErr(e) });
    if (AI_HIDE.has(e?.code)) aiSetAvailable(false, aiErr(e));
  } finally {
    aiSetBusy(false);
    aiRenderThread();
  }
}

$("#ai-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const q = $("#ai-input").value;
  $("#ai-input").value = "";
  aiAsk(q);
});
$("#ai-stop").addEventListener("click", () => ai.ctl?.abort());
$("#ai-presets").innerHTML = PRESETS.map((p) => `<button type="button" class="btn-ghost !px-3 !py-1.5 text-xs" data-ai-preset="${esc(p)}">${esc(p)}</button>`).join("");
document.addEventListener("click", (ev) => {
  const p = ev.target.closest("[data-ai-preset]");
  if (p) aiAsk(p.dataset.aiPreset);
});
$("#ai-clear").addEventListener("click", () => { if (!ai.busy) { ai.history = []; aiRenderThread(); } });

// ---------- категории для «Прочего» ----------
$("#ai-cat-btn").addEventListener("click", async () => {
  const box = $("#ai-cat-result"), btn = $("#ai-cat-btn");
  const groups = {};
  for (const t of state.report.transactions) {
    if (t.category !== "Прочее" || t.category_source === "rule") continue;
    const g = (groups[t.merchant_key] ||= { key: t.merchant_key, name: t.merchant, amount: 0, count: 0 });
    g.amount += t.amount;
    g.count++;
  }
  const items = Object.values(groups).sort((a, b) => b.amount - a.amount).slice(0, 60);
  if (!items.length) { box.innerHTML = `<p class="text-sm muted">В «Прочем» нечего разбирать.</p>`; return; }
  const cats = state.report.all_categories;
  btn.disabled = true;
  box.innerHTML = `<p class="text-sm muted">Спрашиваю Claude…</p>`;
  try {
    const rows = await ai.sample.json(
      `Классифицируй получателей платежей из банковской выписки. Допустимые категории: ${cats.map((c) => `«${c}»`).join(", ")}.\n` +
      `Если не уверен — «Прочее». Ответь только JSON-массивом вида [{"key": "<ключ как во входных данных>", "category": "<категория>", "reason": "<до 8 слов почему>"}].\n\n` +
      JSON.stringify(items.map((g) => ({ key: g.key, name: g.name, avg_amount: Math.round(g.amount / g.count) }))),
      { modelTier: "quick" }
    );
    const sugg = (Array.isArray(rows) ? rows : [])
      .filter((r) => r && groups[r.key] && cats.includes(r.category) && r.category !== "Прочее")
      .map((r) => ({ ...groups[r.key], suggested: r.category, reason: String(r.reason || "").slice(0, 120) }));
    if (!sugg.length) { box.innerHTML = `<p class="text-sm muted">Claude не нашёл, что переразметить уверенно — эти траты действительно «прочие».</p>`; return; }
    box.innerHTML = `
      <div class="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
        <table class="w-full min-w-[480px] text-sm"><tbody class="divide-y divide-slate-100 dark:divide-slate-800">
          ${sugg.map((s, i) => `<tr>
            <td class="w-8 px-3 py-2"><input type="checkbox" class="h-4 w-4 accent-blue-600" data-ai-sug="${i}" checked aria-label="Применить"></td>
            <td class="px-3 py-2"><div class="font-medium">${esc(s.name)}</div><div class="text-xs muted">${s.count} опер. · ${money(s.amount)}</div></td>
            <td class="px-3 py-2"><div>→ ${esc(s.suggested)}</div><div class="text-xs muted">${esc(s.reason)}</div></td></tr>`).join("")}
        </tbody></table>
      </div>
      <div class="mt-3 flex justify-end gap-2">
        <button class="btn-ghost" id="ai-cat-cancel">Скрыть</button>
        <button class="btn-primary" id="ai-cat-apply">Применить отмеченные</button>
      </div>`;
    $("#ai-cat-cancel").onclick = () => (box.innerHTML = "");
    $("#ai-cat-apply").onclick = async () => {
      const chosen = [...box.querySelectorAll("[data-ai-sug]:checked")].map((c) => sugg[+c.dataset.aiSug]);
      if (!chosen.length) return toast("Ничего не отмечено", "error");
      for (const s of chosen) await jsonPost("/api/rules/category", { merchant_key: s.key, category: s.suggested });
      box.innerHTML = "";
      toast(`Сохранено правил: ${chosen.length}`);
      refresh();
    };
  } catch (e) {
    box.innerHTML = `<p class="text-sm text-red-600">${esc(aiErr(e))}</p>`;
    if (AI_HIDE.has(e?.code)) aiSetAvailable(false, aiErr(e));
  } finally {
    btn.disabled = false;
  }
});

// ---------- запуск ----------
(async () => {
  aiSetAvailable(false, "Подключаю Claude…");
  const s = window.claude?.use ? await window.claude.use("sample").catch(() => null) : null;
  if (!s) return aiSetAvailable(false, "ИИ-ассистент работает, когда страница открыта на claude.ai.");
  ai.sample = s;
  aiSetAvailable(true);
})();
