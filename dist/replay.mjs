// Game replay player for the "Kritik anlar" and "Maç arşivi" boards.
//
// A trainer board (createBoard) that plays a report game by itself, one move
// per "replayPace" seconds, with sliding pieces. Controls: Geri, Oynat/Durdur,
// İleri, a pace select and a thin bar showing the time left to the next move.
// Playback pauses while the view or the document is hidden and resumes after.
//
// Deneme (try-it): when the user moves a piece of the side to move, playback
// pauses and the board leaves the game. The local engine answers for the other
// side after the "opponentWait" setting; Geri al takes a move pair back and
// Maça dön returns to the game position where Deneme started.
//
// The page plugs in through hooks:
//   hold(state) -> factor for the wait before the next move (default 1)
//   judge(state, uci) -> null (free play) or { verdict: "right" | "wrong", message }
//   decorate(state) -> { badges, best } overlay extras for the shown position
//   status(state) -> null or { text, action: { label, run } } to override the status line
//   onChange(state) -> after every position or mode change
//   onEnd(state) -> when playback reaches the last position
import { createBoard } from "./trainer/board.mjs";
import { Chess, playUci, turnOf } from "./trainer/chess-util.mjs";
import { h } from "./trainer/dom.mjs";
import { createEngine, isAbort } from "./trainer/engine.mjs";
import { PACE_OPTIONS, getSetting, onSettingsChange, setSetting, slideMs } from "./trainer/settings.mjs";

// Full strength, short search: replies stay well under two seconds.
const REPLY_SEARCH = { depth: 12, movetime: 700 };
let sharedEngine = null;
const engine = () => (sharedEngine ||= createEngine());

const plyText = (ply, san) => Math.ceil(ply / 2) + (ply % 2 ? "." : "…") + san;

/** Full FENs and UCI moves of a report game; stops at the first move that cannot be replayed. */
function gameLine(game) {
  let chess;
  try { chess = game.startFen ? new Chess(game.startFen) : new Chess(); } catch { chess = new Chess(); }
  const fens = [chess.fen()];
  const moves = [];
  const sans = [];
  for (let i = 0; i < game.frames.length - 1; i++) {
    const move = playUci(chess, game.frames[i][2]);
    if (!move) break;
    moves.push(move.from + move.to + (move.promotion ?? ""));
    sans.push(move.san);
    fens.push(chess.fen());
  }
  return { fens, moves, sans };
}

function gameOverText(fen) {
  let chess;
  try { chess = new Chess(fen); } catch { return ""; }
  if (chess.isCheckmate()) return "Mat.";
  if (chess.isStalemate()) return "Pat. Oyun berabere.";
  if (chess.isDraw()) return "Konum berabere.";
  return "";
}

export function createReplay({ host, mount, card, label, hooks = {} }) {
  const board = createBoard(host, { label, onMove: userMove });
  host.classList.add("rp-board");

  const backButton = h("button", { type: "button", class: "small-btn", onclick: () => step(-1) }, "Geri");
  const toggleIcon = h("span", { class: "rp-icon", "aria-hidden": "true" });
  const toggleText = h("span");
  const toggle = h("button", { type: "button", class: "small-btn rp-toggle", onclick: () => (playing ? pause() : play()) }, toggleIcon, toggleText);
  const forwardButton = h("button", { type: "button", class: "small-btn", onclick: () => step(1) }, "İleri");
  const position = h("span", { class: "rp-pos" });
  const paceId = "rp-pace-" + Math.random().toString(36).slice(2, 8);
  const pace = h("select", { id: paceId, class: "rp-pace" },
    PACE_OPTIONS.map((seconds) => h("option", { value: String(seconds) }, "Hamle başına " + seconds + " sn")));
  pace.value = String(getSetting("replayPace"));
  pace.addEventListener("change", () => setSetting("replayPace", pace.value));
  const bar = h("span");
  const timerTrack = h("div", { class: "rp-timer", "aria-hidden": "true" }, bar);
  const tryText = h("span", { class: "rp-try-text" });
  const undoButton = h("button", { type: "button", class: "small-btn", onclick: () => undo() }, "Geri al");
  const returnButton = h("button", { type: "button", class: "small-btn", onclick: () => backToGame(true) }, "Maça dön");
  const tryBox = h("div", { class: "rp-try", hidden: true },
    h("span", { class: "rp-try-tag" }, "Deneme modu"), tryText, h("span", { class: "rp-try-actions" }, undoButton, returnButton));
  const statusText = h("span");
  const statusAction = h("button", { type: "button", class: "small-btn", hidden: true });
  const status = h("p", { class: "rp-status", role: "status" }, statusText, statusAction);
  mount.replaceChildren(
    timerTrack,
    h("div", { class: "rp-controls", role: "group", "aria-label": "Maç oynatıcı" },
      h("span", { class: "rp-buttons" }, backButton, toggle, forwardButton), position,
      h("label", { class: "visually-hidden", for: paceId }, "Oynatma hızı"), pace),
    tryBox, status,
  );

  let game = null;
  let line = { fens: [], moves: [], sans: [] };
  let index = 0;
  let startIndex = 0;
  let playing = false;
  let visible = false;
  let timer = 0;
  let bars = null;
  let token = 0;
  let message = "";
  let deneme = null; // { base, color, plies: [{ uci, fen, by }], search, replyTimer, thinking, engineDown, lastUserAt }
  let preview = null; // { uci, fen } from the archive engine panel

  const last = () => line.fens.length - 1;
  const active = () => Boolean(game) && visible && !document.hidden;
  const shownFen = () => board.fen();

  function state() {
    return {
      game, index, last: last(), playing, deneme: Boolean(deneme), denemePlies: deneme?.plies.length ?? 0,
      fen: shownFen(), lastMove: line.moves[index - 1] ?? null, line,
    };
  }

  // Timer for the next move.
  function stopTimer() {
    clearTimeout(timer);
    timer = 0;
    bars?.cancel();
    bars = null;
    timerTrack.classList.remove("running");
  }

  function schedule() {
    stopTimer();
    if (!playing || !active() || deneme) return;
    if (index >= last()) {
      finish();
      return;
    }
    const factor = Number(hooks.hold?.(state())) || 1;
    const delay = getSetting("replayPace") * 1000 * factor;
    timer = setTimeout(advance, delay);
    timerTrack.classList.add("running");
    bars = bar.animate?.([{ transform: "scaleX(1)" }, { transform: "scaleX(0)" }], { duration: delay, easing: "linear", fill: "forwards" }) ?? null;
  }

  function advance() {
    timer = 0;
    if (!playing || deneme) return;
    show(index + 1, "forward");
    if (index >= last()) finish();
    else schedule();
  }

  function finish() {
    playing = false;
    stopTimer();
    update();
    hooks.onEnd?.(state());
    update();
  }

  // Shows game position i. how: "forward" | "back" | "set".
  function show(i, how = "set") {
    i = Math.max(0, Math.min(last(), i));
    const t = ++token;
    index = i;
    message = "";
    const fen = line.fens[i];
    let shown;
    if (how === "forward" && line.moves[i - 1]) shown = board.animateTo(fen, { lastMove: line.moves[i - 1] });
    else if (how === "back" && line.moves[i]) shown = board.animateTo(fen, { lastMove: line.moves[i], reverse: true, highlight: line.moves[i - 1] ?? null });
    else {
      board.setPosition(fen, { lastMove: line.moves[i - 1] ?? null });
      shown = Promise.resolve(true);
    }
    board.setMovable(turnOf(fen));
    shown.then((ok) => { if (ok && t === token) decorate(); });
    update();
  }

  function decorate() {
    const extra = (!deneme && hooks.decorate?.(state())) || {};
    const fen = shownFen();
    board.setOverlay({
      badges: extra.badges || [],
      best: extra.best || null,
      preview: preview && preview.fen === fen ? preview.uci : null,
    });
  }

  function update() {
    const end = last();
    const atStart = deneme ? false : index === 0;
    backButton.disabled = !game || atStart;
    forwardButton.disabled = !game || (!deneme && index >= end);
    toggle.disabled = !game;
    toggleIcon.textContent = playing ? "❚❚" : "▶";
    toggleText.textContent = playing ? "Durdur" : "Oynat";
    // Announce positions only while the user steps; autoplay would talk every few seconds.
    position.setAttribute("aria-live", playing ? "off" : "polite");
    position.textContent = !game ? "" : index === 0
      ? "Başlangıç konumu · " + end + " hamle"
      : index + ". hamle / " + end + " · " + plyText(index, line.sans[index - 1]) + " sonrası";
    tryBox.hidden = !deneme;
    if (deneme) {
      undoButton.disabled = !deneme.plies.length;
      const over = gameOverText(shownFen());
      tryText.textContent = deneme.plies.length + " hamle denendi"
        + (over ? " · " + over : deneme.thinking ? " · Rakip düşünüyor…" : deneme.engineDown ? " · Motor yok, iki taraf için de sen oynarsın" : "");
    }
    host.closest(".board-card")?.classList.toggle("rp-trying", Boolean(deneme));
    const custom = hooks.status?.(state());
    let text = message;
    if (!text && custom) text = custom.text;
    if (!text) {
      if (deneme) {
        const over = gameOverText(shownFen());
        text = over || (deneme.engineDown ? "Motor yüklenemedi. Hamleleri iki taraf için de sen yapabilirsin."
          : deneme.thinking ? "Rakip düşünüyor…" : "Sıra sende. Geri al ya da Maça dön.");
      } else if (game && index >= end) text = "Maç bitti." + (gameOverText(shownFen()) ? " " + gameOverText(shownFen()) : "");
      else if (game && !playing) text = "Duraklatıldı. Oynat ile devam et ya da tahtada bir hamle dene.";
      else text = "";
    }
    if (statusText.textContent !== text) statusText.textContent = text;
    const action = !message && custom?.action;
    statusAction.hidden = !action;
    if (action) {
      statusAction.textContent = action.label;
      statusAction.onclick = () => action.run();
    } else statusAction.onclick = null;
    hooks.onChange?.(state());
  }

  // Playback.
  function play() {
    if (!game) return;
    if (deneme) leaveDeneme();
    if (index >= last()) show(startIndex >= last() ? 0 : startIndex);
    playing = true;
    message = "";
    update();
    schedule();
  }

  function pause() {
    playing = false;
    stopTimer();
    update();
  }

  function step(delta) {
    if (!game) return;
    pause();
    if (deneme) {
      leaveDeneme();
      if (delta < 0) return;
    }
    const target = Math.max(0, Math.min(last(), index + delta));
    if (target === index) return;
    show(target, Math.abs(delta) === 1 ? (delta > 0 ? "forward" : "back") : "set");
  }

  function jump(i) {
    if (!game || !Number.isInteger(i)) return;
    pause();
    if (deneme) leaveDeneme();
    if (i === index) {
      decorate();
      update();
      return;
    }
    show(i, i === index + 1 ? "forward" : i === index - 1 ? "back" : "set");
  }

  // Deneme.
  function userMove(uci, { move }) {
    if (!game) return;
    pause();
    if (!deneme) {
      const verdict = hooks.judge?.(state(), uci);
      if (verdict?.verdict === "wrong") {
        const t = ++token;
        board.animateTo(line.fens[index], { lastMove: uci, reverse: true, highlight: line.moves[index - 1] ?? null })
          .then((ok) => { if (ok && t === token) decorate(); });
        message = verdict.message || "";
        update();
        return;
      }
      deneme = { base: index, color: move.color, plies: [], engineDown: Boolean(engine().failed()) };
      message = verdict?.message || "";
    } else message = "";
    token++;
    deneme.plies.push({ uci, fen: shownFen(), by: "user" });
    deneme.lastUserAt = performance.now();
    afterTryMove();
  }

  function afterTryMove() {
    const fen = shownFen();
    if (gameOverText(fen)) board.setMovable(null);
    else if (deneme.engineDown) board.setMovable(turnOf(fen));
    else if (turnOf(fen) === deneme.color) board.setMovable(deneme.color);
    else {
      board.setMovable(null);
      requestReply();
    }
    decorate();
    update();
  }

  function cancelReply() {
    if (!deneme) return;
    clearTimeout(deneme.replyTimer);
    deneme.search?.cancel();
    deneme.search = null;
    deneme.thinking = false;
  }

  async function requestReply() {
    const current = deneme;
    if (!current || current.engineDown || current.search || current.thinking || !active()) return;
    const fen = shownFen();
    if (turnOf(fen) === current.color || gameOverText(fen)) return;
    const count = current.plies.length;
    const stale = () => deneme !== current || current.plies.length !== count;
    current.thinking = true;
    update();
    const handle = engine().search(fen, REPLY_SEARCH);
    current.search = handle;
    let result;
    try {
      result = await handle.promise;
    } catch (error) {
      if (current.search === handle) current.search = null;
      if (stale() || isAbort(error)) return;
      current.thinking = false;
      current.engineDown = true;
      board.setMovable(turnOf(fen));
      update();
      return;
    }
    if (current.search === handle) current.search = null;
    if (stale()) return;
    const reply = result.bestMove;
    if (!reply) {
      current.thinking = false;
      update();
      return;
    }
    const wait = getSetting("opponentWait") * 1000;
    current.replyTimer = setTimeout(async () => {
      if (stale() || !current.thinking) return;
      current.thinking = false;
      const t = ++token;
      const played = board.playMove(reply);
      current.plies.push({ uci: reply, fen: shownFen(), by: "engine" });
      afterTryMove();
      if ((await played) && t === token) decorate();
    }, Math.max(0, current.lastUserAt + wait - performance.now()));
  }

  async function undo() {
    if (!deneme || !deneme.plies.length) return;
    cancelReply();
    const all = [...deneme.plies];
    const drop = all.at(-1).by === "engine" && all.at(-2)?.by === "user" ? 2 : 1;
    deneme.plies = all.slice(0, all.length - drop);
    const { base } = deneme;
    const t = ++token;
    message = "";
    board.setMovable(null);
    update();
    // Slide the newest ply back first.
    for (let j = all.length - 1; j >= all.length - drop; j--) {
      const fenBefore = j === 0 ? line.fens[base] : all[j - 1].fen;
      const highlight = j === 0 ? line.moves[base - 1] ?? null : all[j - 1].uci;
      const ok = await board.animateTo(fenBefore, { lastMove: all[j].uci, reverse: true, highlight, ms: Math.round(slideMs() * .6) });
      if (!ok || t !== token) return;
    }
    if (!deneme.plies.length) {
      deneme = null;
      index = base;
      board.setMovable(turnOf(line.fens[base]));
      decorate();
      update();
        return;
    }
    afterTryMove();
  }

  // Leaves Deneme at once and shows the game position where it started.
  function leaveDeneme() {
    if (!deneme) return;
    cancelReply();
    const base = deneme.base;
    deneme = null;
    token++;
    index = base;
    board.setPosition(line.fens[base], { lastMove: line.moves[base - 1] ?? null });
    board.setMovable(turnOf(line.fens[base]));
    decorate();
  }

  function backToGame(slide) {
    if (!deneme) return;
    pause();
    const { plies, base } = deneme;
    if (slide && plies.length === 1) {
      cancelReply();
      deneme = null;
      index = base;
      const t = ++token;
      board.animateTo(line.fens[base], { lastMove: plies[0].uci, reverse: true, highlight: line.moves[base - 1] ?? null })
        .then((ok) => { if (ok && t === token) decorate(); });
      board.setMovable(turnOf(line.fens[base]));
    } else leaveDeneme();
    message = "Maça dönüldü. Oynat ile devam et.";
    update();
  }

  function refresh() {
    if (!active()) {
      stopTimer();
      if (deneme?.thinking || deneme?.search) cancelReply();
      update();
      return;
    }
    if (deneme) requestReply();
    else if (playing && !timer) schedule();
  }

  // Pause when the user picks up a piece or starts marking the board during playback.
  function pauseForBoard(marking) {
    queueMicrotask(() => {
      if (playing && (marking || host.querySelector(".tb-sq.selected"))) {
        pause();
        message = "Duraklatıldı. Hamleni yap.";
        update();
      }
    });
  }
  host.addEventListener("pointerdown", (event) => pauseForBoard(event.button === 2));
  host.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") pauseForBoard(false);
  });

  // Space toggles, Left/Right step while focus is in the board card (not in fields or on the board itself).
  card?.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || !game) return;
    const target = event.target;
    if (target === host || host.contains(target) || target.closest?.("input, select, textarea, [contenteditable]")) return;
    if (event.key === " ") {
      // Space keeps its usual meaning on buttons and links outside the player controls.
      if (target.closest?.("a, button") && !mount.contains(target)) return;
      event.preventDefault();
      if (playing) pause();
      else play();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      step(event.key === "ArrowLeft" ? -1 : 1);
    }
  });

  document.addEventListener("visibilitychange", refresh);
  onSettingsChange((name, value) => {
    if (name !== "replayPace") return;
    pace.value = String(value);
    if (playing && timer) schedule();
  });
  update();

  return {
    board,
    /** Loads a game at position start. autoplay starts playback (when the board is visible). */
    load(nextGame, start = 0, { autoplay = true, message: note = "" } = {}) {
      stopTimer();
      cancelReply();
      deneme = null;
      preview = null;
      token++;
      game = nextGame;
      line = gameLine(game);
      startIndex = Math.max(0, Math.min(last(), start));
      index = startIndex;
      board.setOrientation(game.color === "black" ? "b" : "w");
      board.setPosition(line.fens[index], { lastMove: line.moves[index - 1] ?? null });
      board.setMovable(turnOf(line.fens[index]));
      playing = autoplay && index < last();
      decorate();
      message = note;
      update();
      refresh();
    },
    /** Stops everything (timers, engine search) and forgets the game. */
    reset() {
      stopTimer();
      cancelReply();
      deneme = null;
      playing = false;
      game = null;
      preview = null;
      token++;
      line = { fens: [], moves: [], sans: [] };
      index = 0;
      update();
    },
    setVisible(value) {
      visible = Boolean(value);
      refresh();
    },
    play, pause, step, jump,
    leaveDeneme() { if (deneme) { leaveDeneme(); update(); } },
    flip: () => board.flip(),
    redraw() { decorate(); update(); },
    setMessage(text) { message = text || ""; update(); },
    setPreview(uci, fen) {
      preview = uci ? { uci, fen } : null;
      decorate();
    },
    state,
    /** Engine-ready position of the board: { key, fen, command }. */
    position() {
      if (!game) return null;
      const fen = shownFen();
      if (deneme) return { key: "deneme:" + fen, fen, command: "position fen " + fen };
      const start = line.fens[0];
      const moves = line.moves.slice(0, index);
      return {
        key: game.id + ":" + index, fen,
        command: "position " + (game.startFen ? "fen " + start : "startpos") + (moves.length ? " moves " + moves.join(" ") : ""),
      };
    },
  };
}
