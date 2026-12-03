// Opening lesson: a scripted line for both sides. The trainer plays the
// opponent's steps; the user must find their own steps. With then:"engine"
// the game continues against the engine for continueMoves user moves.
import { isAbort } from "./engine.mjs";
import { START_FEN, chessOrNull, colorCode, expandLine, plyLabel } from "./chess-util.mjs";
import { engineOpponent } from "./opponent.mjs";
import { createStepper } from "./explain.mjs";
import { h } from "./dom.mjs";

const OPPONENT_DELAY = 650;

export function startLesson(ctx) {
  const { item, board, view } = ctx;
  const user = colorCode(item.color);
  const startFen = item.startFen || START_FEN;
  const plies = item.plies;
  const userSteps = plies.filter((ply) => ply.color === user).length;
  const started = Date.now();
  const played = [];
  const timers = new Set();
  let index = 0;
  let misses = 0;
  let totalMisses = 0;
  let hinted = false;
  let revealed = false;
  let phase = "script";
  let finished = false;
  let engineLeft = 0;
  let opponent = null;
  let lastAttempt = null;
  let doneUserSteps = 0;
  let hintSquare = null;
  let resultLogged = false;
  const comments = h("ol", { class: "tr-comments", "aria-label": "Ders notları" });

  const later = (fn, ms) => {
    const id = setTimeout(() => { timers.delete(id); if (ctx.alive()) fn(); }, ms);
    timers.add(id);
  };

  board.setOrientation(user);
  board.setPosition(startFen);
  board.setMovable(null);
  view.actions([
    { id: "hint", label: "İpucu", onClick: hint, hidden: true },
    { id: "show", label: "Hamleyi göster", onClick: show, hidden: true },
  ]);
  view.work(view.intro(item, (item.opening ? item.opening + ". " : "") + "Rakibin hamlelerini site oynar, sen kendi hamlelerini tahtada bul."), comments);

  function progress() {
    if (phase === "script") view.progress("Adım " + Math.min(doneUserSteps + 1, userSteps) + " / " + userSteps);
    else if (phase === "engine") view.progress("Motora karşı: " + (item.continueMoves - engineLeft) + " / " + item.continueMoves);
    else view.progress("Ders tamamlandı");
  }

  function addComment(ply, text, who) {
    if (!text) return;
    comments.append(h("li", { class: who === "user" ? "mine" : "" }, h("b", {}, plyLabel(ply, 0) + " "), text));
    view.scrollWork();
  }

  function logResult(solved) {
    if (resultLogged) return;
    resultLogged = true;
    ctx.log("result", {
      solved, tries: 1 + totalMisses + (hinted ? 1 : 0), revealed,
      seconds: Math.round((Date.now() - started) / 1000), review: ctx.isReview,
      ...(item.theme ? { theme: item.theme } : {}),
    });
  }

  // Called when a user step is done (played or shown): help is offered per step.
  function stepDone() {
    misses = 0;
    hintSquare = null;
    doneUserSteps++;
    index++;
  }

  function helpButtons() {
    const offer = phase === "script" && misses >= 2;
    view.action("hint").hidden = !offer;
    view.action("show").hidden = !offer;
  }

  function advance() {
    progress();
    helpButtons();
    if (index >= plies.length) {
      scriptDone();
      return;
    }
    const step = plies[index];
    view.turn(step.before);
    if (step.color !== user) {
      board.setMovable(null);
      view.status("Rakip oynuyor…");
      later(() => {
        board.setPosition(step.after, { lastMove: step.move, keepMarks: true });
        played.push(step.move);
        addComment(step, step.comment, "opponent");
        index++;
        advance();
      }, OPPONENT_DELAY);
    } else {
      misses = 0;
      board.setMovable(user);
      view.status(index === 0 ? "Sıra sende. Dersin ilk hamlesini oyna." : "Sıra sende.");
    }
  }

  function onMove(uci, info) {
    if (phase === "engine") return onEngineMove(uci, info);
    if (phase !== "script" || finished) return;
    const step = plies[index];
    if (!step || step.color !== user) return;
    const ok = uci === step.move || step.accept.includes(uci);
    lastAttempt = { played: uci, playedSan: info.san, correct: ok, expected: step.san };
    ctx.log("attempt", {
      fen: step.before, played: uci, playedSan: info.san, best: step.move, bestSan: step.san,
      loss: null, correct: ok, try: misses + 1,
    });
    if (ok) {
      if (uci !== step.move) {
        board.setPosition(step.after, { lastMove: step.move, keepMarks: true });
        view.status(info.san + " de kabul edilir. Ders ana hatla (" + step.san + ") devam ediyor.", "good");
      } else view.status("Doğru: " + step.san + ".", "good");
      played.push(step.move);
      addComment(step, step.comment, "user");
      stepDone();
      advance();
      return;
    }
    misses++;
    totalMisses++;
    board.setMovable(null);
    board.setOverlay({ wrong: uci });
    view.status("Bu derste beklenen hamle bu değil. Tekrar dene." + (misses >= 2 ? " İstersen ipucu al ya da hamleyi göster." : ""), "problem");
    helpButtons();
    const at = index;
    later(() => {
      // "Hamleyi göster" may have moved the lesson on in the meantime.
      if (index !== at || phase !== "script" || finished) return;
      board.setPosition(step.before, { keepMarks: true, lastMove: plies[index - 1]?.move || null });
      board.setOverlay({ wrong: uci, hint: hintSquare });
      board.setMovable(user);
    }, 900);
  }

  function hint() {
    const step = plies[index];
    if (!step || step.color !== user) return;
    hinted = true;
    hintSquare = step.move.slice(0, 2);
    board.setOverlay({ hint: hintSquare });
    view.status("İpucu: işaretli taşı oynat.");
  }

  function show() {
    const step = plies[index];
    if (!step || step.color !== user) return;
    revealed = true;
    board.setPosition(step.after, { lastMove: step.move, keepMarks: true });
    board.setOverlay({ best: step.move });
    view.status("Doğru hamle " + step.san + ".");
    played.push(step.move);
    addComment(step, step.comment, "user");
    stepDone();
    board.setMovable(null);
    helpButtons();
    later(advance, 500);
  }

  function scriptDone() {
    if (item.then === "engine") {
      phase = "engine";
      engineLeft = item.continueMoves;
      helpButtons();
      // The engine continuation is not graded: the scripted part is the result.
      logResult(true);

      opponent = engineOpponent(ctx.engines.play, ctx.rating);
      progress();
      const intro = "Senaryo bitti. Şimdi motora karşı " + item.continueMoves + " hamle oyna (rakip " + opponent.strength.label + ").";
      comments.append(h("li", { class: "phase" }, intro));
      const chess = chessOrNull(board.fen());
      if (chess.turn() === user) {
        board.setMovable(user);
        view.status(intro + " Sıra sende.");
      } else opponentTurn(intro);
      return;
    }
    finish();
  }

  function onEngineMove(uci) {
    played.push(uci);
    engineLeft--;
    progress();
    view.turn(board.fen());
    const chess = chessOrNull(board.fen());
    if (engineLeft <= 0 || chess.isGameOver()) {
      finish();
      return;
    }
    opponentTurn();
  }

  async function opponentTurn(prefix = "") {
    board.setMovable(null);
    view.status((prefix ? prefix + " " : "") + "Rakip düşünüyor…");
    const fen = board.fen();
    try {
      const reply = await opponent.reply(fen);
      if (!ctx.alive() || finished) return;
      const after = chessOrNull(fen);
      const move = after.move({ from: reply.uci.slice(0, 2), to: reply.uci.slice(2, 4), promotion: reply.uci[4] });
      board.setPosition(after.fen(), { lastMove: reply.uci, keepMarks: true });
      played.push(reply.uci);
      view.turn(after.fen());
      if (after.isGameOver()) {
        finish();
        return;
      }
      board.setMovable(user);
      view.status((prefix ? prefix + " " : "") + "Rakip " + move.san + " oynadı. Sıra sende.");
    } catch (error) {
      if (isAbort(error) || !ctx.alive()) return;
      view.status("Motor hamle yapamadı: " + error.message + " Ders burada bitiyor.", "problem");
      finish();
    }
  }

  function finish() {
    if (finished) return;
    finished = true;
    phase = "done";
    board.setMovable(null);
    progress();
    helpButtons();
    logResult(true);
    const line = expandLine(startFen, played, 200);
    const stepper = createStepper(board, startFen, line, { label: "Dersin hamleleri" });
    const parts = [
      h("p", { class: "tr-strong" }, totalMisses === 0 && !revealed
        ? "Dersi hatasız tamamladın."
        : "Ders tamamlandı · " + totalMisses + " yanlış deneme" + (revealed ? " · gösterilen hamle var" : "") + "."),
    ];
    if (item.explanation) parts.push(h("p", { class: "tr-note-text" }, item.explanation));
    if (comments.children.length) parts.push(h("p", { class: "tr-muted tr-small" }, "Ders notları"), comments);
    parts.push(h("p", { class: "tr-muted tr-small" }, "Oynanan hat (tahtada adım adım izle):"), stepper.node);
    view.work(h("div", { class: "tr-explain" }, parts));
    view.status("Ders tamamlandı.", "good");
    stepper.go(line.length - 1);
    ctx.complete({ clean: totalMisses === 0 && !revealed && !hinted, fen: startFen });
  }

  advance();

  return {
    onMove,
    destroy() {
      timers.forEach(clearTimeout);
      opponent?.cancel();
      if (!finished && (totalMisses > 0 || doneUserSteps > 0)) logResult(false);

    },
    chatContext() {
      return {
        mode: "lesson",
        moves: expandLine(startFen, played, 200).map((ply) => ply.san),
        lastAttempt,
        engine: null,
        startFen,
      };
    },
  };
}
