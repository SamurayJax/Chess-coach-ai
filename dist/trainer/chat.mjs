// Chat with the coach beside the board (server mode with a chat command only).
import { button, h } from "./dom.mjs";

const HISTORY_LIMIT = 12;

export function mountChat(panel, { store, getContext }) {
  const histories = new Map();
  let itemId = null;
  let pending = false;
  const intro = h("p", { class: "tr-muted tr-small" });
  const log = h("ol", { class: "tr-chat-log", role: "log", "aria-live": "polite", "aria-label": "Sohbet mesajları" });
  const input = h("textarea", {
    class: "tr-textarea", rows: 3, maxlength: 2000, id: "tr-chat-input",
    placeholder: "Bu konum hakkında sor… (Enter gönderir, Shift+Enter yeni satır)",
  });
  const send = button("Gönder", () => submit(), "primary");
  const status = h("p", { class: "tr-chat-status", role: "status" });
  const form = h("div", { class: "tr-chat-form" },
    h("label", { class: "visually-hidden", for: "tr-chat-input" }, "Koça mesaj"), input,
    h("div", { class: "tr-row" }, send, status));
  panel.append(intro, log, form);

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      submit();
    }
  });

  function history() {
    if (!histories.has(itemId)) histories.set(itemId, []);
    return histories.get(itemId);
  }

  function render() {
    const chat = store.chat();
    const enabled = chat.enabled && store.mode() === "server";
    intro.textContent = enabled
      ? "Koçla bu konum hakkında konuş" + (chat.label ? " · " + chat.label : "") + ". Konum, hamleler ve motor satırları mesaja eklenir."
      : "Sohbet için yerel sunucu (python scripts/coach-server.py) ve kayıt ayarlarında bir sohbet komutu (chatCommand) gerekir.";
    form.hidden = !enabled;
    log.hidden = !enabled;
    log.replaceChildren(...history().map((message) => h("li", { class: message.role === "user" ? "me" : "coach" },
      h("span", { class: "visually-hidden" }, message.role === "user" ? "Sen: " : "Koç: "),
      message.text)));
    log.scrollTop = log.scrollHeight;
    send.disabled = pending;
    input.disabled = pending;
  }

  async function submit() {
    const text = input.value.trim();
    if (!text || pending) return;
    const messages = history();
    const previous = messages.slice(-HISTORY_LIMIT).map(({ role, text: body }) => ({ role, text: body }));
    pending = true;
    status.textContent = "Koç yazıyor…";
    status.dataset.tone = "";
    messages.push({ role: "user", text });
    input.value = "";
    render();
    let context = {};
    try { context = getContext(); } catch { /* send without context */ }
    try {
      const response = await fetch("api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ message: text, context, history: previous }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || body?.ok !== true || typeof body.text !== "string") {
        throw new Error(typeof body?.error === "string" ? body.error : "Sunucu " + response.status + " döndürdü.");
      }
      messages.push({ role: "coach", text: body.text });
      status.textContent = "";
    } catch (error) {
      status.textContent = "Koç cevap veremedi. " + (error instanceof TypeError ? "Sunucuya ulaşılamadı." : error.message);
      status.dataset.tone = "problem";
    } finally {
      while (messages.length > HISTORY_LIMIT) messages.shift();
      pending = false;
      render();
      if (!input.disabled) input.focus();
    }
  }

  return {
    setItem(id) {
      itemId = id;
      status.textContent = "";
      render();
    },
    render,
  };
}
