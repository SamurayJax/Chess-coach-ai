// Sparring: a game against an engine opponent that makes punishable
// mistakes. Two models (item.opponent): "human" (default) picks every move from
// a rating-dependent quality distribution, "planted" plays the limited engine
// and plants a mistake every N moves. During the game nothing is judged on
// screen; after the game a review lists the opponent's punishable mistakes
// (punished or missed) and the user's own mistakes.
//
// Pacing: the forced opening plays at a brisk fixed pace; every engine reply
// waits for the "opponentWait" setting (counted from the user's move, engine
// time included) and then slides onto the board.
//
// Thresholds:
//  - User mistake: a user move that drops the evaluation by >= USER_MISTAKE_CP
//    (depth-EVAL_DEPTH search before and after the move).
//  - Punished: after a planted mistake the user "keeps most of the gain" when
//    the evaluation after their reply is at least PUNISH_KEEP (50%) of the gain
//    above the evaluation before the mistake, or they played the engine's
//    refutation move.
import { isAbort } from "./engine.mjs";
import { START_FEN, chessOrNull, colorCode, expandLine, pawns, plyLabel, sanOf, valueFor } from "./chess-util.mjs";
import { humanOpponent, sparringOpponent } from "./opponent.mjs";
import { BRISK_MS, createPacer } from "./pace.mjs";
import { button, h } from "./dom.mjs";

export const USER_MISTAKE_CP = 150;
export const PUNISH_KEEP = 0.5;
const EVAL_DEPTH = 10;

export function startSparring(ctx) {
  const { item, board, view } = ctx;
  const user = colorCode(item.color);
  const startFen = item.startFen || START_FEN;
  const rating = item.rating ?? ctx.rating;
  const opening = item.opening || [];
  const started = Date.now();
  const chess = chessOrNull(startFen);
  const fens = [chess.fen()];
  const moves = [];
  const planted = [];
  const userMistakes = [];
  let userMoves = 0;
  let finished = false;
  let reviewing = false;
  let pendingPlanted = null;
  let evalBefore = null;
  let bookkeeping = Promise.resolve();
  let lastAttempt = null;
  let landed = Date.now();
  const model = item.opponent === "planted" ? "planted" : "human";
  const provider = model === "planted"
    ? sparringOpponent({
      playEngine: ctx.engines.play, analysisEngine: ctx.engines.analysis,
      rating, mistakes: item.mistakes, opening,
    })
    // The human model searches on the play engine at full strength; the analysis engine stays free for the review.
    : humanOpponent({ engine: ctx.engines.play, rating, opening });
  const pacer = createPacer(view);

  const ply = () => moves.length;

  board.setOrientation(user);
  board.setPosition(startFen);
  board.setMovable(null);
  view.actions([{ id: "resign", label: "Maçı bitir", onClick: () => end("abandoned") }]);
  const who = model === "planted"
    ? "Rakip: bilerek hata yapan motor · " + provider.strength.label + " · yaklaşık her " + provider.plan.every + " hamlede bir hata."
    : "Rakip: insan gibi oynayan motor · " + provider.strength.label + ".";
  const help = model === "planted"
    ? "Hataları maç bitince göreceksin; şimdilik iyi oyna ve fırsatları kolla."
    : "Çoğu hamlesi iyi, ara sıra dikkatsizlik ya da hata yapar; ne zaman yapacağı belli olmaz. Hataları maç bitince göreceksin; şimdilik iyi oyna ve fırsatları kolla.";
  view.work(h("p", { class: "tr-strong tr-opponent" }, who), view.intro(item, help));
  progress();

  function progress() {
    view.progress("Hamlen " + userMoves + " / " + item.maxMoves);
  }

  // Updates the game; the board is moved by the caller (the user's own move is already on it).
  function apply(uci) {
    const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    moves.push(uci);
    fens.push(chess.fen());
    view.turn(chess.fen());
    return move;
  }

  // Slides a move that apply() already recorded; false when the session moved on meanwhile.
  async function show(uci) {
    const ok = await board.playMove(uci);
    if (!ctx.alive() || finished) return false;
    if (!ok || board.fen() !== chess.fen()) board.setPosition(chess.fen(), { lastMove: uci, keepMarks: true });
    landed = Date.now();
    return true;
  }

  function over() {
    if (chess.isCheckmate()) return chess.turn() === user ? "loss" : "win";
    if (chess.isDraw() || chess.isStalemate()) return "draw";
    return null;
  }

  function loop() {
    if (finished) return;
    const outcome = over();
    if (outcome) return end(outcome);
    if (ply() < opening.length) {
      playBook();
      return;
    }
    if (chess.turn() === user) {
      evalBefore = ctx.analyse(chess.fen(), { depth: EVAL_DEPTH, multiPv: 1 });
      evalBefore.catch(() => {});
      board.setMovable(user);
      view.status(ply() === opening.length && opening.length && !userMoves ? "Açılış bitti. Sıra sende." : "Sıra sende.");
    } else opponentTurn();
  }

  // Forced opening moves (both sides) at a brisk fixed pace.
  async function playBook() {
    board.setMovable(null);
    view.status("Açılış hamleleri oynanıyor…");
    const at = ply();
    try {
      await pacer.sleep(BRISK_MS);
    } catch {
      return;
    }
    if (!ctx.alive() || finished || ply() !== at) return;
    const uci = opening[at].move;
    apply(uci);
    if (await show(uci)) loop();
  }

  async function opponentTurn() {
    board.setMovable(null);
    view.status("Sıra rakipte.");
    const fen = chess.fen();
    let reply;
    try {
      reply = await pacer.wait(provider.reply(fen, ply(), { lastMove: moves.at(-1) || null }), { since: landed });
    } catch (error) {
      if (isAbort(error) || !ctx.alive() || finished) return;
      view.status("Motor hamle yapamadı: " + error.message, "problem");
      end("abandoned");
      return;
    }
    if (!ctx.alive() || finished || chess.fen() !== fen) return;
    const index = ply();
    apply(reply.uci);
    // A move with a refutation is a punishable mistake: planted on purpose, or drawn by the human model.
    if (reply.refutation) {
      const record = {
        ply: index + 1, move: reply.uci, san: sanOf(fen, reply.uci), loss: reply.loss, punished: null,
        fenBefore: fen, fenAfter: chess.fen(), bestUci: reply.bestUci, refutation: reply.refutation,
        userBefore: reply.userBefore, userAfter: reply.userAfter,
      };
      planted.push(record);
      pendingPlanted = record;
    } else pendingPlanted = null;
    if (await show(reply.uci)) loop();
  }

  function onMove(uci, info) {
    if (finished || chess.turn() !== user) return;
    landed = Date.now();
    const before = chess.fen();
    const index = ply();
    const move = apply(uci);
    userMoves++;
    progress();
    lastAttempt = { played: uci, playedSan: move.san };
    const beforePromise = evalBefore;
    const target = pendingPlanted;
    pendingPlanted = null;
    const after = chess.fen();
    bookkeeping = bookkeeping.then(async () => {
      if (!beforePromise) return;
      const [b, a] = await Promise.all([beforePromise, ctx.analyse(after, { depth: EVAL_DEPTH, multiPv: 1 })]);
      const bestLine = b.lines[0];
      const userBefore = valueFor(bestLine, before, user);
      const userAfter = chessOrNull(after).isCheckmate() ? 3000 : valueFor(a.lines[0], after, user);
      if (userBefore === null || userAfter === null) return;
      const loss = Math.round(userBefore - userAfter);
      const best = bestLine?.pv?.[0] || b.bestMove;
      if (loss >= USER_MISTAKE_CP && best && best !== uci) {
        userMistakes.push({ ply: index + 1, played: uci, best, loss, fenBefore: before, playedSan: move.san, bestSan: sanOf(before, best) });
      }
      if (target) {
        const gain = target.userAfter - target.userBefore;
        const kept = userAfter - target.userBefore;
        target.punished = uci === target.refutation?.[0] || (gain > 0 && kept >= PUNISH_KEEP * gain);
        target.reply = uci;
        target.replySan = move.san;
      }
    }).catch(() => { /* bookkeeping is best effort */ });
    void info;
    // The game stops right after the user's last allowed move, so a planted
    // mistake is never the final move of the game.
    if (userMoves >= item.maxMoves && !over()) {
      end("draw", "limit");
      return;
    }
    loop();
  }

  async function end(outcome, reason = "") {
    if (finished) return;
    finished = true;
    provider.cancel();
    pacer.cancel();
    board.setMovable(null);
    view.action("resign").disabled = true;
    view.status("Maç bitti. Değerlendiriliyor…");
    await Promise.race([bookkeeping, new Promise((resolve) => setTimeout(resolve, 20000))]);
    // Log even if the user already left (ctx.log accepts game/result then);
    // leaving cancels the pending analysis, so this runs right away.
    // A mistake the user never got to answer (game ended right after it) is not reported.
    dropUnanswered();
    ctx.log("game", {
      color: item.color, rating, opponent: model, outcome, moves: [...moves],
      ...(item.startFen ? { startFen } : {}),
      planted: planted.map(({ ply: p, move, loss, punished }) => ({ ply: p, move, loss, punished })),
      userMistakes: userMistakes.map(({ ply: p, played, best, loss }) => ({ ply: p, played, best, loss })),
    });
    ctx.log("result", {
      solved: outcome === "win", tries: 1, revealed: false,
      seconds: Math.round((Date.now() - started) / 1000), review: false,
      ...(item.theme ? { theme: item.theme } : {}),
    });
    if (!ctx.alive()) return;
    reviewing = true;

    showReview(outcome, reason);
    ctx.complete({ clean: true, fen: startFen, noNote: true });
  }

  function dropUnanswered() {
    for (let i = planted.length - 1; i >= 0; i--) {
      if (planted[i].punished === null) planted.splice(i, 1);
    }
  }

  const badge = (uci, loss) => ({ square: uci.slice(2, 4), text: loss >= 300 ? "Gaf" : "Hata", kind: loss >= 300 ? "blunder" : "mistake" });

  function showPosition(fen, overlay) {
    board.setPosition(fen, { keepMarks: true });
    board.setOverlay(overlay);
  }

  function showReview(outcome, reason) {
    const labels = { win: "Kazandın", loss: "Kaybettin", draw: reason === "limit" ? "Hamle sınırına ulaşıldı" : "Berabere", abandoned: "Maç yarıda bitti" };
    const parts = [h("p", { class: "tr-strong" }, labels[outcome] + " · " + userMoves + " hamle oynadın.")];
    const punished = planted.filter((p) => p.punished).length;
    parts.push(h("h3", { class: "tr-h3" }, model === "planted" ? "Rakibin bilerek yaptığı hatalar" : "Rakibin cezalandırılabilir hataları"));
    if (!planted.length) {
      parts.push(h("p", { class: "tr-muted tr-small" }, model === "planted"
        ? "Bu maçta rakip bilerek hata yapmadı ya da uygun hata bulamadı."
        : "Bu maçta rakip net bir cezası olan hata yapmadı."));
    }
    else {
      parts.push(h("p", { class: "tr-small" }, planted.length + " hatanın " + punished + " tanesini cezalandırdın."));
      const list = h("ul", { class: "tr-review" });
      for (const p of planted) {
        const index = p.ply - 1;
        const label = plyLabel(expandLine(p.fenBefore, [p.move], 1)[0], 0);
        const refSan = sanOf(p.fenAfter, p.refutation?.[0]);
        const text = p.punished
          ? "Cezalandırdın" + (p.replySan ? " (" + p.replySan + ")" : "") + "."
          : "Kaçırdın. Doğru cevap " + (refSan || "?") + (p.replySan ? ", sen " + p.replySan + " oynadın." : ".");
        list.append(h("li", { class: p.punished ? "good" : "bad" },
          button(label + " · −" + pawns(p.loss), () => showPosition(fens[index + 1], {
            lastMove: p.move, best: p.refutation?.[0], wrong: !p.punished && p.reply ? p.reply : null,
            badges: [badge(p.move, p.loss)],
          }), "tr-chip"),
          h("span", {}, text)));
      }
      parts.push(list);
    }
    parts.push(h("h3", { class: "tr-h3" }, "Senin hataların"));
    if (!userMistakes.length) parts.push(h("p", { class: "tr-muted tr-small" }, "Değerlendirmeyi " + pawns(USER_MISTAKE_CP) + " piyondan fazla düşüren hamlen olmadı."));
    else {
      const list = h("ul", { class: "tr-review" });
      for (const m of userMistakes) {
        const label = plyLabel(expandLine(m.fenBefore, [m.played], 1)[0], 0);
        list.append(h("li", { class: "bad" },
          button(label, () => showPosition(m.fenBefore, { wrong: m.played, best: m.best, badges: [badge(m.played, m.loss)] }), "tr-chip"),
          h("span", {}, "Daha iyisi " + m.bestSan + " · yaklaşık " + pawns(m.loss) + " piyon kaybı.")));
      }
      parts.push(list);
    }
    const all = expandLine(startFen, moves, 400);
    const moveList = h("div", { class: "tr-movelist", role: "group", "aria-label": "Maçın hamleleri" },
      all.map((p, i) => button(plyLabel(p, i), () => showPosition(p.after, { lastMove: p.uci, previewMove: p.uci }), "tr-chip")));
    parts.push(h("h3", { class: "tr-h3" }, "Hamleler"), moveList,
      h("div", { class: "tr-stepper-controls" }, button("Son konum", () => showPosition(fens.at(-1), { lastMove: moves.at(-1) }))));
    if (item.explanation) parts.push(h("p", { class: "tr-note-text" }, item.explanation));
    view.work(h("div", { class: "tr-explain" }, parts));
    view.status(labels[outcome] + ". Maç incelemesi hazır.", outcome === "win" ? "good" : "");
    view.progress("Maç bitti");
  }

  loop();

  return {
    onMove,
    destroy() {
      provider.cancel();
      pacer.cancel();
      if (!finished && userMoves > 0) {
        finished = true;
        dropUnanswered();
        ctx.log("game", {
          color: item.color, rating, opponent: model, outcome: "abandoned", moves: [...moves],
          ...(item.startFen ? { startFen } : {}),
          planted: planted.map(({ ply: p, move, loss, punished }) => ({ ply: p, move, loss, punished })),
          userMistakes: userMistakes.map(({ ply: p, played, best, loss }) => ({ ply: p, played, best, loss })),
        });
      }
    },
    chatContext() {
      return {
        mode: "sparring",
        moves: expandLine(startFen, moves, 400).map((p) => p.san),
        lastAttempt,
        engine: null,
        startFen,
        reviewing,
      };
    },
  };
}
