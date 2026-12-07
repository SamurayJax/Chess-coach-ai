// Antrenman tab: layout, item queue, and the glue between board, store,
// engine and the three modes (puzzle, lesson, sparring).
import { createBoard } from "./board.mjs";
import { createAnalyzer, createEngine } from "./engine.mjs";
import { createStore } from "./store.mjs";
import { TYPE_LABELS, autoPuzzles, normalizeTraining } from "./queue.mjs";
import { startPuzzle } from "./puzzle.mjs";
import { startLesson } from "./lesson.mjs";
import { startSparring } from "./sparring.mjs";
import { mountChat } from "./chat.mjs";
import { mountNotes, notePrompt } from "./notes.mjs";
import { START_FEN, chessOrNull, colorName } from "./chess-util.mjs";
import { WAIT_OPTIONS, getSetting, onSettingsChange, setSetting } from "./settings.mjs";
import { button, h } from "./dom.mjs";

const SHORT_TYPES = { puzzle: "Bulmaca", lesson: "Ders", sparring: "Maç" };
const COLLAPSE_KEY = "chess-coach-trainer:queue-collapsed";

function turnLine(fen) {
  const chess = chessOrNull(fen);
  if (!chess) return "";
  return colorName(chess.turn()) + " oynar · " + chess.moveNumber() + ". hamle";
}

function ratingFrom(set, data) {
  const options = [set?.rating, data?.coach?.currentRating?.rating, data?.rating];
  const found = options.find((value) => Number.isFinite(value) && value > 0);
  return Math.round(found ?? 1200);
}

export function mountTrainer(root, coach) {
  const store = createStore();
  const engines = { analysis: createEngine(), play: createEngine() };
  const analyzer = createAnalyzer(engines.analysis);
  let data = null;
  let training = { set: null, items: [], problem: null };
  let auto = [];
  let itemsById = new Map();
  let current = null;
  let session = null;
  let token = 0;
  let visible = false;
  let ready = false;
  let nextLocked = false;
  let pendingOpen = null;
  let lockPrompt = null;
  let engineProblem = null;
  let actionButtons = new Map();

  // ---------- layout ----------
  const setLine = h("p", { class: "tr-setline" });
  const problemLine = h("p", { class: "tr-problem", role: "alert" });
  const storageLine = h("p", { class: "tr-storage", role: "status" });
  const top = h("div", { class: "tr-top" },
    h("div", {}, h("h1", { class: "tr-h1" }, "Antrenman"), setLine),
    h("div", { class: "tr-top-meta" }, storageLine));

  const queueBody = h("div", { class: "tr-queue-body" });
  const collapseButton = button("Gizle", () => setCollapsed(!layout.classList.contains("queue-collapsed")), "text-link tr-collapse",
    { "aria-expanded": "true", "aria-controls": "tr-queue-body" });
  queueBody.id = "tr-queue-body";
  const queue = h("aside", { class: "card tr-queue", "aria-label": "Antrenman listesi" },
    h("div", { class: "tr-queue-head" }, h("h2", {}, "Liste"), collapseButton), queueBody);

  const boardHost = h("div", { class: "tr-board" });
  const progressEl = h("span", { class: "tr-progress", "aria-live": "polite" });
  const boardCol = h("div", { class: "tr-boardcol" }, boardHost,
    h("div", { class: "tr-boardbar" },
      button("Tahtayı çevir", () => board.flip()),
      progressEl,
      h("span", { class: "tr-legend", "aria-hidden": "true" },
        h("i", { class: "lg-user" }), "senin", h("i", { class: "lg-best" }), "en iyi",
        h("i", { class: "lg-preview" }), "hat", h("i", { class: "lg-wrong" }), "yanlış", h("i", { class: "lg-threat" }), "rakip")));

  const badges = h("div", { class: "tr-badges" });
  const titleEl = h("h2", { class: "tr-title" }, "Antrenman");
  const turnEl = h("p", { class: "tr-turn" });
  const promptEl = h("p", { class: "tr-prompt" });
  const statusEl = h("p", { class: "tr-status", role: "status", "aria-live": "polite" }, "Antrenman yükleniyor…");
  const actionsEl = h("div", { class: "tr-actions" });
  // Opponent "thinking" state: countdown plus a button that plays the reply as soon as it is ready.
  let skipHandler = null;
  const thinkText = h("span", { class: "tr-think-text" });
  const skipButton = button("Beklemeden oyna", () => skipHandler?.(), "small-btn tr-skip");
  const thinkingEl = h("div", { class: "tr-thinking", hidden: true },
    h("span", { class: "tr-think-dot", "aria-hidden": "true" }), thinkText, skipButton);
  const waitSelect = h("select", { class: "tr-wait-select", id: "tr-wait-select" },
    WAIT_OPTIONS.map((value) => h("option", { value: String(value) }, value ? value + " sn" : "Yok")));
  waitSelect.value = String(getSetting("opponentWait"));
  waitSelect.addEventListener("change", () => setSetting("opponentWait", waitSelect.value));
  onSettingsChange((name, value) => { if (name === "opponentWait") waitSelect.value = String(value); });
  const waitControl = h("div", { class: "tr-wait" }, h("label", { for: "tr-wait-select" }, "Rakip bekleme süresi"), waitSelect);
  const head = h("div", { class: "card tr-head" }, badges, titleEl, turnEl, promptEl, statusEl, thinkingEl, actionsEl, waitControl);

  const tabNames = [["work", "Çalışma"], ["chat", "Sohbet"], ["notes", "Notlar"]];
  const tabs = new Map();
  const panels = new Map();
  const tablist = h("div", { class: "tr-tablist", role: "tablist", "aria-label": "Yan paneller" });
  for (const [key, label] of tabNames) {
    const tab = h("button", {
      type: "button", role: "tab", class: "tr-tab", id: "tr-tab-" + key, "aria-controls": "tr-panel-" + key,
      "aria-selected": "false", tabindex: "-1", onclick: () => showTab(key),
    }, label);
    tab.addEventListener("keydown", (event) => {
      const keys = [...tabs.keys()];
      const index = keys.indexOf(key);
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        const nextKey = keys[(index + (event.key === "ArrowRight" ? 1 : keys.length - 1)) % keys.length];
        showTab(nextKey);
        tabs.get(nextKey).focus();
      }
    });
    tabs.set(key, tab);
    tablist.append(tab);
    panels.set(key, h("div", { class: "tr-panel", role: "tabpanel", id: "tr-panel-" + key, "aria-labelledby": "tr-tab-" + key, hidden: true }));
  }
  const side = h("div", { class: "tr-side" }, head,
    h("div", { class: "card tr-tabs" }, tablist, ...panels.values()));

  const layout = h("div", { class: "tr-layout" }, queue, boardCol, side);
  root.classList.add("trainer");
  root.replaceChildren(top, problemLine, layout);

  const board = createBoard(boardHost, {
    onMove: (uci, info) => session?.onMove?.(uci, info),
  });
  board.setPosition(START_FEN);

  const chat = mountChat(panels.get("chat"), { store, getContext: chatContext });
  const notes = mountNotes(panels.get("notes"), {
    store,
    findItem: (id) => itemsById.get(id),
    openItem: (id) => open(id),
    record: (fields) => current && store.record({ itemId: current.id, mode: current.type, ...fields }),
    currentFen: () => board.fen(),
  });
  showTab("work");

  try { setCollapsed(localStorage.getItem(COLLAPSE_KEY) === "1"); } catch { setCollapsed(false); }

  function setCollapsed(collapsed) {
    layout.classList.toggle("queue-collapsed", collapsed);
    collapseButton.textContent = collapsed ? "Listeyi göster" : "Gizle";
    collapseButton.setAttribute("aria-expanded", String(!collapsed));
    try { localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0"); } catch { /* optional */ }
  }

  function showTab(key) {
    for (const [name, tab] of tabs) {
      const active = name === key;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      panels.get(name).hidden = !active;
    }
  }

  // ---------- data ----------
  function refreshData() {
    const next = coach.getData?.();
    if (!next) return;
    const changed = next !== data;
    data = next;
    store.useUser(data.username);
    training = normalizeTraining(store.training(), data.username);
    auto = autoPuzzles(data);
    itemsById = new Map([...training.items, ...auto].map((item) => [item.id, item]));
    if (changed && current) {
      closeSession();
      current = null;
      // A pending required note is asked again when its item reopens (noteOwed).
      nextLocked = false;
      lockPrompt = null;
    }
    renderTop();
    renderQueue();
    ensureOpen();
  }

  function renderTop() {
    const set = training.set;
    setLine.textContent = set
      ? set.title + (set.note ? " · " + set.note : "")
      : "Hatalarından üretilen bulmacalar" + (store.mode() === "local" ? " · antrenman seti bulunamadı" : "");
    const problems = [];
    if (store.setupError()) problems.push(store.setupError());
    if (store.trainingError()) problems.push(store.trainingError());
    if (store.eventsError()) problems.push("Sonuç günlüğü okunamadı, geçmiş ve tekrar listesi boş görünüyor: " + store.eventsError());
    if (training.problem) problems.push(training.problem);
    if (training.ignored && store.trainingSource() !== "demo-antrenman.json") problems.push("Antrenman seti başka bir kullanıcı için yazılmış; bu raporla kullanılmıyor.");
    if (engineProblem) problems.push(engineProblem + " Çözümü verilmiş bulmacalar yine de denetlenebilir.");
    problemLine.textContent = problems.join(" ");
    problemLine.hidden = !problems.length;
    const pendingCount = store.pendingCount();
    storageLine.textContent = !store.mode() ? "" : (store.mode() === "server"
      ? "Sonuçlar kayıt klasörüne yazılıyor"
      : "Sonuçlar bu tarayıcıda saklanıyor")
      + (pendingCount ? " · " + pendingCount + " sonuç gönderilmeyi bekliyor" : "");
    storageLine.dataset.mode = store.mode() || "";
  }

  function lists() {
    const reviewable = [...training.items, ...auto].filter((item) => !item.broken && item.type !== "sparring");
    const due = reviewable.map((item) => ({ item, review: store.review(item.id) }))
      .filter((entry) => entry.review.isDue)
      .sort((a, b) => a.review.due - b.review.due)
      .map((entry) => entry.item);
    return { due, set: training.items, auto };
  }

  function queueEntry(item, section) {
    const review = store.review(item.id);
    const state = item.broken ? "broken" : item.type === "sparring" ? (review.count ? "played" : "new")
      : review.isDue ? "due" : review.status;
    const stateText = { broken: "Açılamıyor", due: "Bugün tekrar", new: "Yeni", solved: "Çözüldü", failed: "Tekrar edilecek", played: "Oynandı" }[state];
    const meta = [item.theme, item.subtitle, section === "due" ? null : stateText].filter(Boolean).join(" · ");
    const entry = button([
      h("span", { class: "tr-type " + item.type }, SHORT_TYPES[item.type] || "?"),
      h("span", { class: "tr-qtext" }, h("b", {}, item.title), meta ? h("small", {}, meta) : null),
      h("span", { class: "tr-state " + state, "aria-hidden": "true" }),
    ], () => open(item.id), "tr-qitem", { "data-item": item.id, "data-state": state });
    if (current?.id === item.id) entry.setAttribute("aria-current", "true");
    return h("li", {}, entry);
  }

  function renderQueue() {
    const { due, set, auto: autoItems } = lists();
    const section = (key, title, items, empty) => h("section", { class: "tr-qsection", "data-section": key },
      h("h3", {}, title, h("span", { class: "tr-count" }, String(items.length))),
      items.length ? h("ul", {}, items.map((item) => queueEntry(item, key))) : h("p", { class: "tr-muted tr-small" }, empty));
    queueBody.replaceChildren(
      section("due", "Bugün tekrar", due, "Bugün tekrar edilecek öğe yok."),
      section("set", "Antrenman seti", set, training.set ? "Sette öğe yok." : "Antrenman seti yok."),
      section("auto", "Hatalarından bulmaca", autoItems, "Bu rapordaki maçlarda bulmacaya dönüşen hata yok."),
    );
  }

  function firstItem() {
    const { due, set, auto: autoItems } = lists();
    const fresh = (item) => !item.broken && store.review(item.id).status === "new";
    const owed = [...set, ...autoItems].find((item) => !item.broken && noteOwed(item));
    return owed || due[0] || set.find(fresh) || autoItems.find(fresh) || set.find((item) => !item.broken) || autoItems[0] || null;
  }

  /** A review failed today and its required note was never written (e.g. the page was reloaded). */
  function noteOwed(item) {
    const last = store.results(item.id).at(-1);
    if (!last || last.review !== true || (last.solved === true && last.tries === 1 && last.revealed !== true)) return false;
    const at = new Date(last.at);
    if (Number.isNaN(at.valueOf()) || at.toDateString() !== new Date().toDateString()) return false;
    return !store.notes(item.id).some((note) => note.reason === "review-failed" && String(note.at) >= String(last.at));
  }

  function nextItem() {
    const { due, set, auto: autoItems } = lists();
    const id = current?.id;
    const fresh = (item) => !item.broken && item.id !== id && store.review(item.id).status === "new";
    const pick = due.find((item) => item.id !== id) || set.find(fresh) || autoItems.find(fresh);
    if (pick) return pick;
    const flat = [...set, ...autoItems].filter((item) => !item.broken);
    const index = flat.findIndex((item) => item.id === id);
    return flat[index + 1] || (flat[0]?.id !== id ? flat[0] : null) || null;
  }

  function ensureOpen() {
    if (!ready || !data) return;
    if (pendingOpen && itemsById.has(pendingOpen)) {
      const id = pendingOpen;
      pendingOpen = null;
      if (current?.id !== id) open(id);
      return;
    }
    if (!visible || current) return;
    const item = firstItem();
    if (item) open(item.id);
    else {
      titleEl.textContent = "Antrenman";
      view(token).status("Henüz çalışılacak öğe yok. Antrenman seti eklendiğinde ya da maçlarında hata konumu olduğunda burada görünür.");
    }
  }

  /** Opens an item from outside the tab (archive), now or once the trainer is ready. */
  function requestOpen(id) {
    pendingOpen = id;
    if (ready && coach.getData?.() !== data) refreshData();
    else ensureOpen();
  }

  let autoCache = { data: null, ids: new Set() };
  function hasItem(id) {
    const report = coach.getData?.();
    if (ready && report === data) return itemsById.has(id);
    if (autoCache.data !== report) autoCache = { data: report, ids: new Set(autoPuzzles(report).map((item) => item.id)) };
    return autoCache.ids.has(id);
  }

  // ---------- sessions ----------
  function closeSession() {
    const old = session;
    session = null;
    token++;
    try { old?.destroy?.(); } catch { /* keep going */ }
    analyzer.cancelAll();
    showThinking(null);
  }

  function showThinking(state) {
    if (!state) {
      skipHandler = null;
      if (thinkingEl.hidden) return;
      // Keep keyboard focus on the page when the focused skip button disappears.
      const refocus = document.activeElement === skipButton;
      thinkingEl.hidden = true;
      if (refocus) board.element.focus();
      return;
    }
    skipHandler = state.onSkip;
    const text = "Rakip düşünüyor…" + (state.left > 0 ? " " + state.left + " sn" : "");
    if (thinkText.textContent !== text) thinkText.textContent = text;
    // Nothing left to skip once it was pressed or the wait is over (the engine is still searching).
    const idle = state.skipped || state.left <= 0;
    if (idle && document.activeElement === skipButton) board.element.focus();
    skipButton.disabled = idle;
    skipButton.textContent = state.skipped ? "Hazır olunca oynayacak" : "Beklemeden oyna";
    thinkingEl.hidden = false;
  }

  function view(myToken) {
    const live = () => myToken === token;
    return {
      status(text, tone = "") {
        if (!live()) return;
        statusEl.textContent = text;
        statusEl.dataset.tone = tone;
      },
      turn(fen) { if (live()) turnEl.textContent = turnLine(fen); },
      thinking(state) { if (live()) showThinking(state); },
      progress(text) { if (live()) progressEl.textContent = text; },
      actions(list) {
        if (!live()) return;
        actionButtons = new Map();
        const nodes = list.map((action) => {
          const node = button(action.label, action.onClick, action.primary ? "primary" : "small-btn", { "data-action": action.id });
          node.hidden = Boolean(action.hidden);
          actionButtons.set(action.id, node);
          return node;
        });
        const next = button("Sonraki", goNext, "small-btn tr-next", { "data-action": "next" });
        actionButtons.set("next", next);
        actionsEl.replaceChildren(...nodes, next);
      },
      action(id) {
        return (live() && actionButtons.get(id)) || { disabled: false, hidden: false };
      },
      work(...nodes) {
        if (!live()) return;
        const panel = panels.get("work");
        panel.replaceChildren(...nodes.filter(Boolean));
        if (lockPrompt) panel.prepend(lockPrompt);
        panel.scrollTop = 0;
      },
      scrollWork() {
        const panel = panels.get("work");
        if (live()) panel.scrollTop = panel.scrollHeight;
      },
      intro(item, help) {
        return h("div", { class: "tr-intro" }, help ? h("p", { class: "tr-muted tr-small" }, help) : null);
      },
    };
  }

  function open(id) {
    const item = itemsById.get(id);
    if (!item) return;
    if (nextLocked) {
      // A failed review needs its note first; every route (queue, notes, Sonraki) stops here.
      showTab("work");
      lockPrompt?.querySelector("textarea")?.focus();
      view(token).status("Önce bu tekrar için kısa notunu yaz, sonra devam edebilirsin.", "problem");
      return;
    }
    closeSession();
    const myToken = token;
    current = item;
    nextLocked = false;
    lockPrompt = null;
    const review = store.review(item.id);
    const isReview = item.type !== "sparring" && review.isDue;
    const v = view(myToken);
    badges.replaceChildren(...[
      h("span", { class: "badge type " + item.type }, TYPE_LABELS[item.type] || "Öğe"),
      item.theme ? h("span", { class: "badge" }, item.theme) : null,
      isReview ? h("span", { class: "badge review" }, "Tekrar") : null,
      item.origin === "auto" ? h("span", { class: "badge" }, "Kendi maçından") : null].filter(Boolean));
    titleEl.textContent = item.title;
    promptEl.textContent = item.prompt || "";
    turnEl.textContent = "";
    progressEl.textContent = "";
    v.status("");
    v.actions([]);
    showTab("work");
    chat.setItem(item.id);
    notes.setItem(item);
    renderQueue();
    if (!engineProblem) {
      engines.analysis.warm().catch((error) => {
        engineProblem = error.message;
        renderTop();
      });
    }
    if (item.broken) {
      board.setOrientation(item.color === "black" ? "b" : "w");
      board.setPosition(item.fen || item.raw?.startFen || START_FEN);
      board.setMovable(null);
      v.status("Bu öğe açılamıyor: " + item.broken, "problem");
      v.work(h("p", { class: "tr-problem-text" }, "Bu öğe antrenman setinde hatalı yazılmış ve atlandı. " + item.broken));
      return;
    }
    const ctx = {
      item, board, store, data,
      rating: ratingFrom(training.set, data),
      isReview,
      engines,
      analyse: (fen, options) => analyzer.analyse(fen, options),
      engineFailed: () => engines.analysis.failed(),
      view: v,
      alive: () => myToken === token,
      log(type, fields) {
        if (myToken !== token && type !== "result" && type !== "game") return null;
        return store.record({ type, itemId: item.id, mode: item.type, ...fields });
      },
      complete({ clean, fen, noNote }) {
        if (myToken !== token) return;
        const next = actionButtons.get("next");
        if (next) next.className = "primary tr-next";
        renderQueue();
        if (clean || noNote || lockPrompt) return;
        askNote
(item, fen, myToken, isReview);
      },
    };
    const owed = noteOwed(item);
    try {
      const start = { puzzle: startPuzzle, lesson: startLesson, sparring: startSparring }[item.type];
      session = start(ctx);
    } catch (error) {
      session = null;
      board.setMovable(null);
      v.status("Bu öğe başlatılamadı: " + error.message, "problem");
    }
    if (owed) askNote(item, item.fen || item.startFen || START_FEN, myToken, true);
  }

  function askNote(item, fen, myToken, required) {
    const previous = store.notes(item.id)[0] || null;
    if (required) {
      nextLocked = true;
      const next = actionButtons.get("next");
      if (next) next.disabled = true;
    }
    const prompt = notePrompt({
      required, previous,
      onSave(text, reason) {
        store.record({ type: "note", itemId: item.id, mode: item.type, fen, text, reason });
        if (myToken !== token) return;
        nextLocked = false;
        lockPrompt = null;
        const button = actionButtons.get("next");
        if (button) button.disabled = false;
        notes.render();
      },
    });
    if (required) lockPrompt = prompt;
    panels.get("work").prepend(prompt);
    showTab("work");
  }


  function goNext() {
    if (nextLocked) return;
    const item = nextItem();
    if (item) open(item.id);
    else view(token).status("Listede başka öğe kalmadı.");
  }

  function chatContext() {
    const base = session?.chatContext?.() || {};
    const fen = board.fen();
    // Engine lines always belong to startFen (the puzzle position); scores are
    // from the side to move there, as Stockfish reports them.
    const engine = base.engine
      ? base.engine.slice(0, 5).map((line) => ({
        rank: line.rank,
        ...(Number.isInteger(line.mate) ? { mate: line.mate } : { scoreCp: line.cp }),
        pv: line.pv.slice(0, 12),
      }))
      : null;
    return {
      fen,
      mode: base.mode || current?.type || null,
      itemId: current?.id || null,
      title: current?.title || null,
      moves: base.moves || [],
      ...(base.startFen && base.startFen !== fen ? { startFen: base.startFen } : {}),
      lastAttempt: base.lastAttempt || null,
      ...(engine ? { engine } : {}),
    };
  }

  // ---------- events ----------
  let renderPending = false;
  store.subscribe(() => {
    if (renderPending) return;
    renderPending = true;
    requestAnimationFrame(() => {
      renderPending = false;
      renderTop();
      renderQueue();
      notes.render();
      chat.render();
    });
  });

  store.init().then(() => {
    ready = true;
    if (coach.getData?.()) refreshData();
    renderTop();
    chat.render();
    ensureOpen();
  });

  window.addEventListener("coach:snapshot", () => {
    if (ready) refreshData();
  });
  window.addEventListener("coach:view", ({ detail }) => {
    visible = detail === "antrenman";
    if (visible) {
      if (ready && coach.getData?.() !== data) refreshData();
      ensureOpen();
    }
  });

  return {
    open,
    requestOpen,
    hasItem,
    store,

    current: () => current,
    board,
  };
}
