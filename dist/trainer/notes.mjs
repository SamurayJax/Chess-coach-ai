// Notebook: per-item notes, a free note box, and a list of all notes.
import { button, dateTime, h } from "./dom.mjs";

export const REASON_LABELS = { mistake: "Hatadan sonra", "review-failed": "Tekrar çözülemedi", free: "Serbest not" };
export const REQUIRED_NOTE_LENGTH = 15;

function noteItem(note, extra) {
  return h("li", { class: "tr-note" },
    h("small", {}, [dateTime(note.at), REASON_LABELS[note.reason] || note.reason].filter(Boolean).join(" · ")),
    extra || null,
    h("p", {}, note.text));
}

export function mountNotes(panel, { store, findItem, openItem, record, currentFen }) {
  let item = null;
  let showAll = false;
  const title = h("h3", { class: "tr-h3" }, "Notlarım");
  const toggle = button("Tüm notlar", () => { showAll = !showAll; render(); }, "text-link", { "aria-pressed": "false" });
  const list = h("ul", { class: "tr-notes" });
  const input = h("textarea", { class: "tr-textarea", rows: 3, maxlength: 2000, id: "tr-free-note", placeholder: "Bu konum hakkında aklında kalsın istediğin bir şey…" });
  const save = button("Notu kaydet", () => {
    const text = input.value.trim();
    if (!text || !item) return;
    record({ type: "note", fen: currentFen(), text, reason: "free" });
    input.value = "";
    feedback.textContent = "Not kaydedildi.";
  });
  const feedback = h("span", { class: "tr-muted tr-small", role: "status" });
  const form = h("div", { class: "tr-free-note" },
    h("label", { for: "tr-free-note", class: "tr-label" }, "Serbest not"), input, h("div", { class: "tr-row" }, save, feedback));
  panel.append(h("div", { class: "tr-row tr-between" }, title, toggle), list, form);

  function render() {
    toggle.textContent = showAll ? "Bu öğenin notları" : "Tüm notlar";
    toggle.setAttribute("aria-pressed", String(showAll));
    title.textContent = showAll ? "Tüm notlar" : "Notlarım";
    form.hidden = showAll || !item;
    const notes = store.notes(showAll ? null : item?.id ?? "__none__");
    if (!notes.length) {
      list.replaceChildren(h("li", { class: "tr-muted tr-small" }, showAll ? "Henüz not yok." : "Bu öğe için henüz notun yok."));
      return;
    }
    list.replaceChildren(...notes.slice(0, 300).map((note) => {
      if (!showAll) return noteItem(note);
      const target = findItem(note.itemId);
      const link = target
        ? button(target.title, () => { showAll = false; openItem(target.id); }, "text-link")
        : h("span", { class: "tr-muted" }, note.itemId + " (artık listede yok)");
      return noteItem(note, link);
    }));
  }

  return {
    setItem(next) {
      item = next;
      feedback.textContent = "";
      render();
    },
    render,
  };
}

/**
 * Note prompt shown after a failed or revealed item. When `required` is true
 * (a review that failed again) the user must write at least
 * REQUIRED_NOTE_LENGTH characters; `onSaved` then unlocks "Sonraki".
 */
export function notePrompt({ required, previous, onSave, onSkip }) {
  const id = "tr-note-" + Math.random().toString(36).slice(2, 7);
  const input = h("textarea", { class: "tr-textarea", rows: 3, maxlength: 2000, id });
  const count = h("small", { class: "tr-muted", "aria-live": "polite" });
  const save = button("Notu kaydet", () => {
    const text = input.value.trim();
    if (required && text.length < REQUIRED_NOTE_LENGTH) return;
    if (!text) return;
    onSave(text, required ? "review-failed" : "mistake");
    box.replaceChildren(h("p", { class: "tr-good tr-small" }, "Not kaydedildi."));
  }, "primary");
  const update = () => {
    const length = input.value.trim().length;
    save.disabled = required ? length < REQUIRED_NOTE_LENGTH : !length;
    count.textContent = required ? Math.min(length, REQUIRED_NOTE_LENGTH) + " / " + REQUIRED_NOTE_LENGTH + " karakter (zorunlu)" : "";
  };
  input.addEventListener("input", update);
  const box = h("div", { class: "tr-noteprompt" + (required ? " required" : "") },
    previous ? h("div", { class: "tr-prev-note" },
      h("small", {}, "Bu konum için önceki notun · " + dateTime(previous.at)), h("p", {}, previous.text)) : null,
    required ? h("p", { class: "tr-small tr-warm" }, "Bu bir tekrar ve yine çözülemedi. Devam etmeden önce kısa bir not yaz.") : null,
    h("label", { for: id, class: "tr-label" }, "Bu hamleyi neden oynadın, neyi görmedin?"),
    input,
    h("div", { class: "tr-row" }, save, required ? null : button("Geç", () => { box.remove(); onSkip?.(); }, "small-btn"), count));
  update();
  return box;
}
