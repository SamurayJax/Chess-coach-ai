// Opponent providers. All share one interface:
//   provider.reply(fen) → Promise<{ uci, kind, ...extra }>
//   provider.cancel()   → stops any running search
//
// Strength (Stockfish 19 Lite WASM, checked with "uci" in the worker):
//   UCI_LimitStrength + UCI_Elo works from 1320 up to 3190 Elo.
//   Below 1320 there is no Elo option, so "Skill Level" 0–3 is combined with a
//   very shallow depth (1–4 plies). Above 1320 the depth is also capped so the
//   reply comes quickly. The Elo numbers are Stockfish's own calibration at
//   longer time controls; at these depths the engine is somewhat weaker than
//   the label, which suits training.
import { abortError, lineValue } from "./engine.mjs";
import { VALUES, chessOrNull, fenAfter, materialSwing, playUci, turnOf, uciOf } from "./chess-util.mjs";

export function strengthFor(rating) {
  const r = Math.min(2800, Math.max(400, Number(rating) || 1200));
  if (r >= 1320) {
    const depth = Math.max(5, Math.min(14, Math.round(5 + (r - 1320) / 160)));
    return { limit: { elo: Math.round(r) }, depth, movetime: 700, label: "yaklaşık " + Math.round(r) + " puan" };
  }
  const t = (r - 400) / 920;
  return { limit: { skill: Math.round(t * 3) }, depth: 1 + Math.round(t * 3), movetime: 400, label: "yaklaşık " + Math.round(r) + " puan" };
}

/**
 * Defaults for planted mistakes when the set gives none: lower rating → more
 * frequent and larger mistakes.
 */
export function mistakeDefaults(rating, given) {
  const r = Number(rating) || 1200;
  const every = r < 800 ? 3 : r < 1200 ? 4 : r < 1600 ? 6 : r < 2000 ? 8 : 10;
  const minLoss = r < 1000 ? 200 : 150;
  const maxLoss = r < 1000 ? 700 : r < 1400 ? 500 : r < 1800 ? 400 : 300;
  const out = {
    every: given?.every ?? every,
    minLoss: given?.minLoss ?? minLoss,
    maxLoss: given?.maxLoss ?? maxLoss,
  };
  if (out.maxLoss < out.minLoss) out.maxLoss = out.minLoss + 100;
  return out;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function track(handles, handle) {
  handles.add(handle);
  return handle.promise.finally(() => handles.delete(handle));
}

/** Plain engine opponent at a given rating. */
export function engineOpponent(engine, rating) {
  const strength = strengthFor(rating);
  const handles = new Set();
  let cancelled = false;
  return {
    strength,
    async reply(fen) {
      cancelled = false;
      const result = await track(handles, engine.search(fen, {
        depth: strength.depth, movetime: strength.movetime, multiPv: 1, limit: strength.limit,
      }));
      if (cancelled) throw abortError();
      if (!result.bestMove) throw new Error("Motor hamle bulamadı.");
      return { uci: result.bestMove, kind: "engine" };
    },
    cancel() {
      cancelled = true;
      handles.forEach((handle) => handle.cancel());
    },
  };
}

// A planted mistake needs a refutation the user can find: after the mistake,
// the user's best line must win at least this much material (after completed
// exchanges), or mate.
export const REFUTATION_MIN_MATERIAL = 200;
const PLANT_DEPTH = 10;
const PLANT_MULTIPV = 10;
// Moves outside the top lines are scored in one extra searchmoves search.
// Quiet positions rarely have a mistake of the right size among the 10 best
// moves, so this is where most planted mistakes come from.
const PROBE_MOVES = 24;
const PROBE_DEPTH = 8;
// Time for the whole mistake search; the engine's reply must stay quick.
const PLANT_BUDGET_MS = 2500;

/** Best immediate capture for the side to move: victim minus capturer when the square is defended. */
function bestGrab(chess) {
  const other = chess.turn() === "w" ? "b" : "w";
  let best = 0;
  for (const move of chess.moves({ verbose: true })) {
    if (!move.captured) continue;
    best = Math.max(best, VALUES[move.captured] - (chess.isAttacked(move.to, other) ? VALUES[move.piece] : 0));
  }
  return best;
}

/**
 * Legal moves outside `skip`, the ones that leave something to grab (a piece
 * en prise, or a threat left unanswered) first, the rest in random order.
 */
function grabAfter(fen, uci) {
  const after = chessOrNull(fen);
  return after && playUci(after, uci) && !after.isGameOver() ? bestGrab(after) : -1000;
}

function probeMoves(fen, skip) {
  const chess = chessOrNull(fen);
  if (!chess) return [];
  return chess.moves({ verbose: true }).map(uciOf).filter((uci) => !skip.has(uci))
    .map((uci) => ({ uci, score: grabAfter(fen, uci) + Math.random() * 50 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, PROBE_MOVES)
    .map((entry) => entry.uci);
}

/**
 * Sparring opponent: forced opening moves first, then the engine at the given
 * rating; every `mistakes.every` engine moves it tries to play a deliberate
 * mistake whose loss is within [minLoss, maxLoss] and that has a concrete
 * refutation. Uses `analysisEngine` (full strength) for the mistake search.
 */
export function sparringOpponent({ playEngine, analysisEngine, rating, mistakes, opening = [] }) {
  const base = engineOpponent(playEngine, rating);
  const plan = mistakeDefaults(rating, mistakes);
  const handles = new Set();
  let sinceMistake = 0;
  let cancelled = false;

  async function findMistake(fen) {
    const opp = turnOf(fen);
    const deadline = Date.now() + PLANT_BUDGET_MS;
    const multi = await track(handles, analysisEngine.search(fen, { depth: PLANT_DEPTH, movetime: PLANT_BUDGET_MS / 2, multiPv: PLANT_MULTIPV }));
    if (cancelled) throw abortError();
    const best = multi.lines[0];
    const bestValue = lineValue(best);
    if (!best?.pv?.length || bestValue === null) return null;
    const inWindow = (line, loss) => line?.pv?.[0] && loss >= plan.minLoss && loss <= plan.maxLoss;
    const candidates = multi.lines.slice(1).map((line) => ({ line, loss: bestValue - lineValue(line) }))
      .filter(({ line, loss }) => inWindow(line, loss));
    const probe = probeMoves(fen, new Set(multi.lines.map((line) => line.pv?.[0])));
    if (probe.length && deadline - Date.now() > 400) {
      // The best move is searched again so the losses come from one search.
      const scored = await track(handles, analysisEngine.search(fen, {
        depth: PROBE_DEPTH, movetime: Math.round((deadline - Date.now()) / 2),
        multiPv: probe.length + 1, searchMoves: [best.pv[0], ...probe],
      }));
      if (cancelled) throw abortError();
      const top = lineValue(scored.lines.find((line) => line.pv?.[0] === best.pv[0])) ?? bestValue;
      for (const line of scored.lines) {
        const value = lineValue(line);
        if (line.pv?.[0] === best.pv[0] || value === null) continue;
        if (inWindow(line, top - value)) candidates.push({ line, loss: top - value });
      }
    }
    // Shuffle so the same position does not always produce the same mistake,
    // then check first the moves that leave material to grab: those are the
    // ones most likely to pass the refutation test below.
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
    const grabs = new Map(candidates.map((c) => [c, grabAfter(fen, c.line.pv[0]) >= REFUTATION_MIN_MATERIAL]));
    candidates.sort((a, b) => grabs.get(b) - grabs.get(a));

    for (const candidate of candidates.slice(0, 4)) {
      if (Date.now() > deadline) break;
      const uci = candidate.line.pv[0];
      const after = fenAfter(fen, uci);
      if (!after || chessOrNull(after).isGameOver()) continue;
      const check = await track(handles, analysisEngine.search(after, { depth: PLANT_DEPTH, movetime: 800, multiPv: 1 }));

      if (cancelled) throw abortError();
      const refutation = check.lines[0];
      if (!refutation?.pv?.length) continue;
      const mates = Number.isInteger(refutation.mate) && refutation.mate > 0;
      const swing = materialSwing(after, refutation.pv, 6);
      if (!mates && swing < REFUTATION_MIN_MATERIAL) continue;
      return {
        uci, kind: "planted",
        loss: Math.round(candidate.loss),
        bestUci: best.pv[0],
        // Values from the user's point of view (the side not moving now).
        userBefore: -bestValue,
        userAfter: lineValue(refutation),
        refutation: refutation.pv.slice(0, 6),
        materialGain: swing,
        opponent: opp,
      };
    }
    return null;
  }

  return {
    plan,
    strength: base.strength,
    async reply(fen, ply) {
      cancelled = false;
      if (ply < opening.length) {
        await delay(350);
        if (cancelled) throw abortError();
        return { uci: opening[ply].move, kind: "book" };
      }
      sinceMistake++;
      if (plan.every > 0 && sinceMistake >= plan.every) {
        try {
          const planted = await findMistake(fen);
          if (planted) {
            sinceMistake = 0;
            return planted;
          }
        } catch (error) {
          if (cancelled) throw error;
          // Analysis failed: play normally, try again next move.
        }
      }
      if (cancelled) throw abortError();
      return base.reply(fen);
    },
    cancel() {
      cancelled = true;
      handles.forEach((handle) => handle.cancel());
      base.cancel();
    },
  };
}
