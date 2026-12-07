// Puzzle mode: find the best move in a position.
import { isAbort, lineValue } from "./engine.mjs";
import { describeReply, expandLine, fenAfter, pawns, sanOf, turnOf, valueFor } from "./chess-util.mjs";
import { puzzleExplanation } from "./explain.mjs";
import { gameMoveFor } from "./queue.mjs";
import { BRISK_MS, HOLD_MS, createPacer } from "./pace.mjs";

export const PUZZLE_DEPTH = 15;
const REFUTE_DEPTH = 13;
// A move counts as "also good" when it is within this many centipawns of the
// engine's first choice, and does not miss a mate.
export const ALSO_GOOD_CP = 30;

export function startPuzzle(ctx) {
  const { item, board, view } = ctx;
  const pov = turnOf(item.fen);
  const started = Date.now();
  let tries = 0;
  let hinted = false;
  let revealed = false;
  let finished = false;
  let busy = false;
  let lastAttempt = null;
  let engineLines = null;
  let hintSquare = null;
  const timers = new Set();
  const pacer = createPacer(view);
  const later = (fn, ms) => {
    const id = setTimeout(() => { timers.delete(id); if (ctx.alive()) fn(); }, ms);
    timers.add(id);
  };

  const analysis = ctx.analyse(item.fen, { depth: PUZZLE_DEPTH, multiPv: 3 });
  analysis.then((result) => { engineLines = result.lines; }, () => {});

  board.setOrientation(pov);
  board.setPosition(item.fen);
  board.setMovable(pov);
  view.turn(item.fen);
  view.status("Sıra sende. Bu konumdaki en iyi hamleyi bul.");
  view.actions([
    { id: "hint", label: "İpucu", onClick: hint },
    { id: "reveal", label: "Çözümü göster", onClick: reveal },
  ]);
  view.work(view.intro(item, "Hamleni tahtada oyna: taşı sürükle ya da önce taşa, sonra hedef kareye tıkla. Sağ tıkla kare işaretle, sağ tuşla sürükleyerek ok çiz."));

  async function engineResult() {
    try {
      return await analysis;
    } catch (error) {
      if (isAbort(error)) throw error;
      return null;
    }
  }

  async function bestMove() {
    if (item.solution?.length) return item.solution[0];
    return (await engineResult())?.lines?.[0]?.pv?.[0] || null;
  }

  function setButtons() {
    view.action("hint").disabled = finished || busy;
    view.action("reveal").disabled = finished || busy;
  }

  async function onMove(uci, info) {
    if (finished || busy) {
      // The board is locked while busy; if a move slipped through anyway, undo it.
      if (!finished) board.setPosition(item.fen, { keepMarks: true });
      return;
    }
    busy = true;
    tries++;
    const since = Date.now();
    board.setMovable(null);
    setButtons();
    view.status("Hamlen değerlendiriliyor…");
    try {
      const result = await engineResult();
      if (!ctx.alive()) return;
      const lines = result?.lines || null;
      if (!lines && !item.solution) {
        tries--;
        takeBack(0);
        view.status("Motor çalışmadığı için bu bulmaca denetlenemiyor. " + (ctx.engineFailed()?.message || ""), "problem");
        return;
      }
      const best = item.solution?.[0] || lines[0].pv[0];
      let moveLine = lines?.find((line) => line.pv?.[0] === uci) || null;
      if (lines && !moveLine) {
        try {
          const single = await ctx.analyse(item.fen, { depth: REFUTE_DEPTH, multiPv: 1, searchMoves: [uci] });
          moveLine = single.lines[0] || null;
        } catch (error) {
          if (isAbort(error)) return;
        }
        if (!ctx.alive()) return;
      }
      const bestLine = lines?.find((line) => line.pv?.[0] === best) || lines?.[0] || null;
      const bestValue = lineValue(bestLine);
      const moveValue = lineValue(moveLine);
      const loss = bestValue !== null && moveValue !== null ? Math.max(0, Math.round(bestValue - moveValue)) : null;
      const bestMates = Number.isInteger(bestLine?.mate) && bestLine.mate > 0;
      const moveMates = Number.isInteger(moveLine?.mate) && moveLine.mate > 0;
      const missedMate = bestMates && !moveMates;
      const longerMate = bestMates && moveMates && moveLine.mate > bestLine.mate;
      let correct;
      let alsoGood = false;
      if (item.solution) correct = item.solution.includes(uci);
      else {
        correct = uci === best;
        // With a mate on the board any forced mate counts; otherwise the loss decides.
        if (!correct && (bestMates ? moveMates : loss !== null && loss <= ALSO_GOOD_CP)) correct = alsoGood = true;
      }
      lastAttempt = { played: uci, playedSan: info.san, correct, loss };
      ctx.log("attempt", {
        fen: item.fen, played: uci, playedSan: info.san, best, bestSan: sanOf(item.fen, best),
        loss, correct, try: tries,
      });
      if (correct) solved(uci, info.san, alsoGood, best, longerMate);
      else wrong(uci, info, moveLine, loss, missedMate, since);
    } catch (error) {
      if (isAbort(error) || !ctx.alive()) return;
      tries--;
      takeBack(0);
      view.status("Hamle değerlendirilemedi. Tekrar dene.", "problem");
    }
  }

  // A wrong move slides back; without one (engine trouble) the position is restored at once.
  function takeBack(ms, wrongUci) {
    later(async () => {
      if (wrongUci && board.fen() === fenAfter(item.fen, wrongUci)) {
        await board.animateTo(item.fen, { lastMove: wrongUci, reverse: true, keepMarks: true });
        if (!ctx.alive()) return;
      }
      if (board.fen() !== item.fen) board.setPosition(item.fen, { keepMarks: true });
      unlock(wrongUci);
    }, ms);
  }

  function unlock(wrongUci) {
    if (wrongUci || hintSquare) board.setOverlay({ wrong: wrongUci || null, hint: hintSquare });
    board.setMovable(pov);
    busy = false;
    setButtons();
  }

  // The opponent answers a wrong move like in a game: it waits ("opponentWait",
  // counted from the user's move), slides its refutation in, and after a
  // moment both moves slide back.
  async function wrong(uci, info, moveLine, loss, missedMate, since) {
    board.setOverlay({ wrong: uci, lastMove: null });
    const sentences = ["Bu hamle doğru değil."];
    if (missedMate) sentences.push("Burada mat vardı.");
    else if (loss !== null && loss >= 50) sentences.push("Motora göre yaklaşık " + pawns(loss) + " piyon kaybettiriyor.");
    const reply = moveLine?.pv?.[1];
    if (!reply || !fenAfter(info.after, reply)) {
      view.status(sentences.join(" ") + " Tekrar dene.", "problem");
      takeBack(1300, uci);
      return;
    }
    view.status(sentences.join(" ") + " Rakibin cevabını bekle.", "problem");
    try {
      await pacer.wait(reply, { since });
    } catch {
      return;
    }
    if (!ctx.alive()) return;
    await board.playMove(reply);
    if (!ctx.alive()) return;
    board.setOverlay({ wrong: uci });
    const text = describeReply(info.after, reply, uci.slice(2, 4));
    const value = valueFor(moveLine, item.fen, pov);
    const evalText = value === null ? "" : Math.abs(value) >= 2900
      ? (value > 0 ? " Yine de mat sende." : " Devamında mat oluyorsun.")
      : " Konum senin açından " + pawns(value, true) + ".";
    view.status(sentences.join(" ") + " " + text + evalText + " Tekrar dene.", "problem");
    try {
      await pacer.sleep(HOLD_MS);
    } catch {
      return;
    }
    if (!ctx.alive()) return;
    await board.animateTo(info.after, { lastMove: reply, reverse: true, keepMarks: true, highlight: uci });
    if (!ctx.alive()) return;
    board.setOverlay({ wrong: uci });
    await board.animateTo(item.fen, { lastMove: uci, reverse: true, keepMarks: true });
    if (!ctx.alive()) return;
    if (board.fen() !== item.fen) board.setPosition(item.fen, { keepMarks: true });
    unlock(uci);
  }

  function solved(uci, san, alsoGood, best, longerMate = false) {
    finished = true;
    busy = false;
    board.setMovable(null);
    board.setOverlay({ lastMove: uci, hint: null });
    setButtons();
    const bestSan
 = sanOf(item.fen, best);
    view.status(longerMate
      ? "İyi hamle! " + san + " de mat ediyor. Daha kısa mat: " + bestSan + "."
      : alsoGood
      ? "İyi hamle! " + san + " de işe yarıyor. Motorun ilk tercihi " + bestSan + "."
      : tries === 1 && !hinted ? "Doğru! " + san + " ilk denemede." : "Doğru! " + san + ".", "good");
    complete(true, uci);
  }

  async function hint() {
    if (finished || busy) return;
    busy = true;
    board.setMovable(null);
    setButtons();
    view.status("İpucu hazırlanıyor…");
    const best = await bestMove().catch(() => null);
    busy = false;
    if (!ctx.alive()) return;
    board.setMovable(pov);
    setButtons();
    if (!best) {
      view.status("İpucu için motor gerekiyor ama motor çalışmıyor.", "problem");
      return;
    }
    hinted = true;
    hintSquare = best.slice(0, 2);
    board.setOverlay({ hint: hintSquare });
    view.status("İpucu: işaretli taşı oynat.");
  }

  async function reveal() {
    if (finished || busy) return;
    busy = true;
    board.setMovable(null);
    setButtons();
    view.status("Çözüm hazırlanıyor…");
    const best = await bestMove().catch(() => null);
    await engineResult().catch(() => null);
    if (!ctx.alive()) return;
    busy = false;
    if (!best) {
      board.setMovable(pov);
      setButtons();
      view.status("Çözüm için motor gerekiyor ama motor çalışmıyor.", "problem");
      return;
    }
    finished = true;
    revealed = true;
    board.setMovable(null);
    setButtons();
    view.status("Çözüm: " + sanOf(item.fen, best) + ". Ana hat tahtada oynanıyor.");
    const panel = complete(false, null);
    // Play the principal line on the board, one ply at a time.
    const stepper = panel?.stepper;
    if (stepper) {
      let i = 0;
      const step = () => {
        // Stop once the user steps the line or opens an alternative.
        if (!stepper.node.isConnected || stepper.index() !== i - 1) return;

        stepper.go(i);
        i++;
        if (i < stepper.length) later(step, BRISK_MS);
      };
      later(step, 300);
    }
  }

  function complete(solvedNow, played) {
    const shownTries = tries + (hinted ? 1 : 0);
    ctx.log("result", {
      solved: solvedNow, tries: Math.max(shownTries, solvedNow ? 1 : 0), revealed,
      seconds: Math.round((Date.now() - started) / 1000), review: ctx.isReview,
      ...(item.theme ? { theme: item.theme } : {}),
    });
    const gameMove = item.source ? gameMoveFor(ctx.data, item.source, item.fen)?.san : null;
    const panel = puzzleExplanation({
      board, fen: item.fen, pov, lines: engineLines, solution: item.solution,
      played: played ? sanOf(item.fen, played) : null,
      gameMove, explanation: item.explanation,
      onHome: () => {
        const best = item.solution?.[0] || engineLines?.[0]?.pv?.[0];
        board.setOverlay(best ? { best } : {});
      },
    });
    view.work(panel);
    const clean = solvedNow && shownTries === 1 && !revealed;
    ctx.complete({ clean, fen: item.fen });
    return panel;
  }

  return {
    onMove,
    destroy() {
      timers.forEach(clearTimeout);
      timers.clear();
      pacer.cancel();
      if (!finished && tries > 0) {
        ctx.log("result", {
          solved: false, tries: tries + (hinted ? 1 : 0), revealed: false,
          seconds: Math.round((Date.now() - started) / 1000), review: ctx.isReview,
          ...(item.theme ? { theme: item.theme } : {}),
        });
      }
    },
    chatContext() {
      const after = lastAttempt && fenAfter(item.fen, lastAttempt.played);
      return {
        mode: "puzzle",
        // SAN moves from the puzzle position to the position on the board, when known.
        moves: after && after === board.fen() ? [lastAttempt.playedSan] : [],
        lastAttempt,
        engine: engineLines,
        startFen: item.fen,
      };
    },
  };
}
