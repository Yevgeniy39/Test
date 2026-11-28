"use strict";
/* ИИ-ассистент: вопросы о расходах и подсказки категорий через OpenRouter (запросы идут через локальный бэкенд). */

const ai = { status: null, history: [], busy: false };
const PRESETS = [
  "Где я могу сэкономить?",
  "Какие подписки выглядят лишними?",
  "Что необычного в моих тратах?",
  "Сравни месяцы: что выросло?",
];

// Небольшой и безопасный markdown: сначала экранируем, потом размечаем.
function md(text) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, '<code class="rounded bg-slate-100 px-1 dark:bg-slate-800">$1</code>');
  const out = [];
  let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    let m;
    if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) {
      if (list !== "ul") { close(); out.push('<ul class="ml-5 list-disc space-y-1">'); list = "ul"; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      if (list !== "ol") { close(); out.push('<ol class="ml-5 list-decimal space-y-1">'); list = "ol"; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = line.match(/^#{1,6}\s+(.*)$/))) {
      close(); out.push(`<p class="font-semibold">${inline(m[1])}</p>`);
    } else if (!line.trim()) {
      close();
    } else {
      close(); out.push(`<p>${inline(line)}</p>`);
    }
  }
  close();
  return out.join("");
}

async function aiLoadStatus() {
  try {
    ai.status = await api("/api/ai/status");
  } catch (e) {
    ai.status = { configured: false };
  }
  aiRenderStatus();
}

function aiRenderStatus() {
  const s = ai.status || {};
  $("#ai-setup").classList.toggle("hidden", !!s.configured);
  $("#ai-ready").classList.toggle("hidden", !s.configured);
  $("#ai-model-chip").textContent = s.configured ? s.model : "не подключён";
  $("#ai-presets").innerHTML = PRESETS.map((p) => `<button class="btn-ghost !px-3 !py-1.5 text-xs" data-ai-preset="${esc(p)}">${esc(p)}</button>`).join("");
}

function aiRenderThread() {
  $("#ai-thread").innerHTML = ai.history
    .map((m) =>
      m.role === "user"
        ? `<div class="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-blue-600 px-4 py-2 text-sm text-white">${esc(m.content)}</div>`
        : m.role === "error"
        ? `<div class="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">${esc(m.content)}</div>`
        : `<div class="max-w-none space-y-2 rounded-2xl rounded-bl-md bg-slate-50 px-4 py-3 text-sm leading-relaxed dark:bg-slate-950/60">${md(m.content)}</div>`
    )
    .join("") + (ai.busy ? `<div class="w-fit rounded-2xl bg-slate-50 px-4 py-3 text-sm muted dark:bg-slate-950/60">Думаю над ответом…</div>` : "");
}

async function aiAsk(question) {
  question = question.trim();
  if (!question || ai.busy) return;
  const history = ai.history.filter((m) => m.role === "user" || m.role === "assistant");
  ai.history.push({ role: "user", content: question });
  ai.busy = true;
  $("#ai-send").disabled = true;
  aiRenderThread();
  try {
    const r = await jsonPost("/api/ai/ask", { question, history, start: state.start || null, end: state.end || null });
    ai.history.push({ role: "assistant", content: r.answer });
  } catch (e) {
    ai.history.push({ role: "error", content: e.message });
  } finally {
    ai.busy = false;
    $("#ai-send").disabled = false;
    aiRenderThread();
  }
}

$("#ai-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const q = $("#ai-input").value;
  $("#ai-input").value = "";
  aiAsk(q);
});
document.addEventListener("click", (ev) => {
  const p = ev.target.closest("[data-ai-preset]");
  if (p) aiAsk(p.dataset.aiPreset);
});

// ---------- категории ----------
$("#ai-cat-btn").addEventListener("click", async () => {
  const box = $("#ai-cat-result");
  const btn = $("#ai-cat-btn");
  btn.disabled = true;
  box.innerHTML = `<p class="text-sm muted">Спрашиваю модель…</p>`;
  try {
    const { suggestions } = await jsonPost("/api/ai/categorize", { start: state.start || null, end: state.end || null });
    if (!suggestions.length) {
      box.innerHTML = `<p class="text-sm muted">ИИ не нашёл, что переразметить: в «Прочем» пусто или модель не уверена.</p>`;
      return;
    }
    box.innerHTML = `
      <div class="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
        <table class="w-full min-w-[520px] text-sm">
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
            ${suggestions
              .map(
                (s, i) => `<tr>
                <td class="px-3 py-2"><input type="checkbox" class="h-4 w-4 accent-blue-600" data-ai-sug="${i}" checked></td>
                <td class="px-3 py-2"><div class="font-medium">${esc(s.name)}</div><div class="text-xs muted">${s.count} опер. · ${money(s.amount)}</div></td>
                <td class="px-3 py-2"><div>→ ${esc(s.suggested)}</div><div class="text-xs muted">${esc(s.reason)}</div></td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
      <div class="mt-3 flex justify-end gap-2">
        <button class="btn-ghost" id="ai-cat-cancel">Скрыть</button>
        <button class="btn-primary" id="ai-cat-apply">Применить отмеченные</button>
      </div>`;
    $("#ai-cat-cancel").onclick = () => (box.innerHTML = "");
    $("#ai-cat-apply").onclick = async () => {
      const rules = [...box.querySelectorAll("[data-ai-sug]:checked")].map((c) => {
        const s = suggestions[+c.dataset.aiSug];
        return { merchant_key: s.merchant_key, category: s.suggested };
      });
      if (!rules.length) return toast("Ничего не отмечено", "error");
      try {
        await jsonPost("/api/rules/category/bulk", { rules });
        box.innerHTML = "";
        toast(`Сохранено правил: ${rules.length}`);
        refresh();
      } catch (e) {
        toast(e.message, "error");
      }
    };
  } catch (e) {
    box.innerHTML = `<p class="text-sm text-red-600">${esc(e.message)}</p>`;
  } finally {
    btn.disabled = false;
  }
});

// ---------- настройки ----------
function aiOpenSettings() {
  const f = $("#ai-settings-form").elements;
  const s = ai.status || {};
  f.key.value = "";
  f.model.value = s.model || "";
  $("#ai-key-hint").textContent = s.configured
    ? `Ключ сохранён (${s.key_hint}). Оставьте поле пустым, чтобы не менять.` + (s.key_from_env ? " Сейчас используется ключ из переменной окружения OPENROUTER_API_KEY." : "")
    : "Ключ ещё не добавлен.";
  $("#ai-settings-error").textContent = "";
  $("#ai-remove-key").classList.toggle("hidden", !s.configured || s.key_from_env);
  $("#ai-dialog").showModal();
}
$("#ai-settings-btn").addEventListener("click", aiOpenSettings);
$("#ai-setup-btn").addEventListener("click", aiOpenSettings);

$("#ai-load-models").addEventListener("click", async () => {
  const f = $("#ai-settings-form").elements;
  $("#ai-model-info").textContent = "Загружаю…";
  try {
    if (f.key.value.trim()) await jsonPost("/api/ai/settings", { key: f.key.value.trim() });
    const { models } = await api("/api/ai/models");
    const price = (m) => (m.price_in == null ? "" : ` · $${m.price_in.toFixed(2)} / $${m.price_out.toFixed(2)} за 1M токенов`);
    $("#ai-model-list").innerHTML = models.map((m) => `<option value="${esc(m.id)}">${esc(m.name + price(m))}</option>`).join("");
    $("#ai-model-info").textContent = `Доступно моделей: ${models.length}. Начните вводить, например «claude» или «gpt».`;
    await aiLoadStatus();
  } catch (e) {
    $("#ai-model-info").textContent = e.message;
  }
});

$("#ai-remove-key").addEventListener("click", async () => {
  try {
    ai.status = await jsonPost("/api/ai/settings", { key: "" });
    aiRenderStatus();
    $("#ai-dialog").close();
    toast("Ключ удалён");
  } catch (e) {
    $("#ai-settings-error").textContent = e.message;
  }
});

$("#ai-settings-form").addEventListener("submit", async (ev) => {
  if (ev.submitter?.value !== "ok") return;
  ev.preventDefault();
  const f = ev.target.elements;
  const body = { model: f.model.value.trim() || null };
  if (f.key.value.trim()) body.key = f.key.value.trim();
  if (!body.key && !(ai.status || {}).configured) {
    $("#ai-settings-error").textContent = "Вставьте ключ OpenRouter.";
    return;
  }
  try {
    ai.status = await jsonPost("/api/ai/settings", body);
    aiRenderStatus();
    $("#ai-dialog").close();
    toast("Настройки ИИ сохранены");
  } catch (e) {
    $("#ai-settings-error").textContent = e.message;
  }
});

aiLoadStatus();
