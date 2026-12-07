// Opponent providers. All share one interface:
//   provider.reply(fen, ply, { lastMove }) → Promise<{ uci, kind, ...extra }>
//   provider.cancel()                      → stops any running search
// A reply that carries `refutation` is a punishable mistake (loss, bestUci,
// userBefore, userAfter, refutation, materialGain); sparring records it.
//
// Two sparring models: humanOpponent (default, "human") picks every move from
// a rating-dependent quality distribution; sparringOpponent ("planted") plays
// the strength-limited engine and plants a mistake every N moves.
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
    model: "planted",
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

// ---------- human-like opponent ----------
//
// Every move: one full-strength MultiPV search, plus a searchmoves probe of
// other legal moves when a worse move is wanted. Then a quality class is drawn
// from rating-dependent odds and a candidate inside that class's loss band is
// played, so mistakes come at irregular moments. On top of the odds:
// obvious moves (recapture, a piece that can simply be taken, the only move
// that does not lose) are usually found, mate in one with a probability that
// rises with the rating; the first moves after the opening are calmer; a
// blunder is rarely followed by another; a clearly winning side plays more
// accurately so games end. Mistakes (120+ cp) are only played when the user
// has a concrete refutation (the same test as planted mistakes); otherwise the
// move falls back to a small inaccuracy.
//
// The odds are an approximation tuned by measurement with this browser engine
// (see docs/antrenman-formati.md), not a rating calibrated against human games.
export const MOVE_CLASSES = ["best", "good", "inaccuracy", "mistake", "blunder"];
export const CLASS_LABELS = { best: "en iyi", good: "iyi", inaccuracy: "dikkatsizlik", mistake: "hata", blunder: "büyük hata" };
// Loss bands in centipawns relative to the best move: (low, high]. The top of
// the blunder band depends on the rating (blunderCap): about a queen for strong
// players, a queen and a piece for weak ones. Walking into mate or giving up
// everything is self-destruction, not a human slip, so it is never drawn.
const BANDS = { best: [-Infinity, 15], good: [15, 50], inaccuracy: [50, 120], mistake: [120, 300], blunder: [300, Infinity] };
// Class odds [best, good, inaccuracy, mistake, blunder] at anchor ratings; linear in between.
const CLASS_ODDS = [
  [600, [0.01, 0.03, 0.13, 0.34, 0.49]],
  [800, [0.01, 0.04, 0.14, 0.34, 0.47]],
  [1100, [0.03, 0.09, 0.22, 0.31, 0.35]],
  [1400, [0.05, 0.12, 0.28, 0.29, 0.26]],
  [1700, [0.28, 0.26, 0.20, 0.15, 0.11]],
  [2000, [0.50, 0.27, 0.11, 0.07, 0.05]],
  [2400, [0.68, 0.22, 0.05, 0.03, 0.02]],
];
const HUMAN_BUDGET_MS = 2500;
const HUMAN_DEPTH = 10;
const HUMAN_MULTIPV = 10;
const HUMAN_MAIN_MS = 900;
const HUMAN_PROBE_MS = 700;
const HUMAN_CHECK_MS = 500;
// Losing candidates checked for a refutation per move.
const HUMAN_TRIES = 6;
// Own moves after the forced opening that are played calmly.
const CALM_MOVES = 3;
// The side to move counts as clearly winning from here on.
const WINNING_CP = 400;
// A loss from here on is recorded as a punishable mistake (when it has a refutation).
export const HUMAN_RECORD_CP = 150;

const clampRating = (rating) => Math.round(Math.min(2800, Math.max(400, Number(rating) || 1200)));
const ramp = (r, from, to, low, high) => low + (high - low) * Math.min(1, Math.max(0, (r - from) / (to - from)));

/** Class odds for a rating, linear between the anchors. */
export function classOdds(rating) {
  const r = clampRating(rating);
  if (r <= CLASS_ODDS[0][0]) return [...CLASS_ODDS[0][1]];
  for (let i = 1; i < CLASS_ODDS.length; i++) {
    const [r1, odds1] = CLASS_ODDS[i];
    if (r > r1) continue;
    const [r0, odds0] = CLASS_ODDS[i - 1];
    const t = (r - r0) / (r1 - r0);
    return odds0.map((p, k) => p + (odds1[k] - p) * t);
  }
  return [...CLASS_ODDS.at(-1)[1]];
}

// Chance to find an obvious move (recapture, free piece, only move) and a mate in one.
export const obviousOdds = (rating) => ramp(clampRating(rating), 600, 2000, 0.4, 0.95);
export const mateOdds = (rating) => ramp(clampRating(rating), 600, 2100, 0.4, 0.98);

// winning: 0 (not winning) to 1. Weaker players convert less cleanly, so the bias grows with the rating.
function adjustOdds(odds, { calm, afterBlunder, winning }) {
  const scale = [1, 1, 1, 1, 1];
  if (calm) { scale[2] *= 0.7; scale[3] *= 0.3; scale[4] *= 0.2; }
  if (afterBlunder) { scale[3] *= 0.6; scale[4] *= 0.3; }
  if (winning) { scale[2] *= 1 - 0.4 * winning; scale[3] *= 1 - 0.6 * winning; scale[4] *= 1 - 0.75 * winning; }
  const out = odds.map((p, i) => p * scale[i]);
  // What the error classes lose goes to "best".
  out[0] += 1 - out.reduce((sum, p) => sum + p, 0);
  return out;
}

function drawClass(odds, random) {
  let x = random();
  for (let i = 0; i < odds.length; i++) {
    x -= odds[i];
    if (x < 0) return MOVE_CLASSES[i];
  }
  return "best";
}

const classOf = (loss) => MOVE_CLASSES.find((name) => loss <= BANDS[name][1]) || "blunder";
const inBand = (candidate, name, cap = Infinity) => candidate.rel > BANDS[name][0] && candidate.rel <= Math.min(cap, BANDS[name][1]);
export const blunderCap = (rating) => ramp(clampRating(rating), 800, 1500, 1500, 1000);

/** A move a human of almost any level finds: recapture, a free piece, or the only move that does not lose. */
function obviousMove(chess, candidates, lastMove) {
  const near = candidates.filter((c) => c.rel <= 60);
  if (candidates.length >= 2 && candidates[1].rel >= 200) return candidates[0];
  const other = chess.turn() === "w" ? "b" : "w";
  const square = typeof lastMove === "string" ? lastMove.slice(2, 4) : null;
  const takes = near.filter((c) => {
    const move = c.move;
    if (!move?.captured) return false;
    if (move.to === square) return true;
    const victim = VALUES[move.captured];
    return victim >= 300 && (victim > VALUES[move.piece] || !chess.isAttacked(move.to, other));
  });
  return takes[0] || null;
}

/** How "human" a losing move looks: leaving something en prise or missing a threat, not walking the king into trouble. */
function errorScore(fen, candidate, random) {
  let score = random() * 0.5;
  if (grabAfter(fen, candidate.uci) >= REFUTATION_MIN_MATERIAL) score += 2;
  const move = candidate.move;
  if (move?.captured) score += 0.5;
  if (move?.piece === "k" && !/[kq]/.test(move.flags)) score -= 2;
  return score;
}

/**
 * Human-like sparring opponent ("human" model). Uses `engine` at full
 * strength. Replies carry cls (the move's class), loss (centipawns), and for
 * a punishable mistake the refutation fields listed at the top of the file.
 */
export function humanOpponent({ engine, rating, opening = [], random = Math.random }) {
  const r = clampRating(rating);
  const handles = new Set();
  let cancelled = false;
  let moved = 0;
  let lastLoss = 0;

  async function search(fen, options) {
    const result = await track(handles, engine.search(fen, options));
    if (cancelled) throw abortError();
    return result;
  }

  async function choose(fen, lastMove) {
    const chess = chessOrNull(fen);
    const legal = chess ? chess.moves({ verbose: true }) : [];
    if (!legal.length) throw new Error("Rakibin oynayacak hamlesi yok.");
    if (legal.length === 1) return { uci: uciOf(legal[0]), cls: "best", reason: "forced", loss: 0 };
    const deadline = Date.now() + HUMAN_BUDGET_MS;
    const verbose = new Map(legal.map((move) => [uciOf(move), move]));
    const multi = await search(fen, { depth: HUMAN_DEPTH, movetime: HUMAN_MAIN_MS, multiPv: Math.min(HUMAN_MULTIPV, legal.length) });
    const lines = multi.lines.filter((line) => verbose.has(line.pv?.[0]) && lineValue(line) !== null);
    if (!lines.length) {
      if (multi.bestMove) return { uci: multi.bestMove, cls: "best", reason: "engine", loss: 0 };
      throw new Error("Motor hamle bulamadı.");
    }
    const best = lines[0];
    const bestValue = lineValue(best);
    let drawn = null;
    const done = (c, cls, reason, refuted = null) => ({ uci: c.uci, loss: c.loss, cls, reason, refuted, bestUci: best.pv[0], bestValue, drawn });
    const candidate = (line, value) => ({ uci: line.pv[0], line, value, loss: Math.max(0, bestValue - value), move: verbose.get(line.pv[0]) });
    let all = lines.map((line) => candidate(line, lineValue(line)));
    // Mate in one is found with a rating-dependent chance; otherwise the mating moves go unseen.
    let unseen = new Set();
    if (best.mate === 1) {
      if (random() < mateOdds(r)) return done(all[0], "best", "mate");
      unseen = new Set(all.filter((c) => c.line.mate === 1).map((c) => c.uci));
    }
    let base = bestValue;
    const seen = () => all.filter((c) => !unseen.has(c.uci));
    const rebase = () => {
      const list = seen();
      base = list.length ? Math.max(...list.map((c) => c.value)) : bestValue;
      for (const c of all) c.rel = base - c.value;
      return list.sort((a, b) => a.rel - b.rel);
    };
    let pool = rebase();
    if (!pool.length) return done(all[0], "best", "mate");

    const obvious = obviousMove(chess, pool, lastMove);
    if (obvious && random() < obviousOdds(r)) return done(obvious, classOf(obvious.rel), "obvious");

    const odds = adjustOdds(classOdds(r), {
      calm: moved < CALM_MOVES, afterBlunder: lastLoss >= 300,
      winning: base >= WINNING_CP ? ramp(r, 800, 2000, 0.1, 1) : 0,
    });
    let cls = drawClass(odds, random);
    drawn = cls;

    // Worse moves usually sit outside the top lines: score other legal moves in one searchmoves probe.
    let probed = false;
    async function probe() {
      if (probed) return;
      probed = true;
      const moves = probeMoves(fen, new Set(all.map((c) => c.uci)));
      const time = Math.min(HUMAN_PROBE_MS, Math.round((deadline - Date.now()) / 2));
      if (!moves.length || time < 150) return;
      const scored = await search(fen, { depth: PROBE_DEPTH, movetime: time, multiPv: moves.length + 1, searchMoves: [best.pv[0], ...moves] });
      // Scores are shifted so the best move keeps the value of the main search.
      const top = lineValue(scored.lines.find((line) => line.pv?.[0] === best.pv[0]));
      if (top === null) return;
      for (const line of scored.lines) {
        const value = lineValue(line);
        if (line.pv?.[0] === best.pv[0] || value === null || !verbose.has(line.pv?.[0])) continue;
        all.push(candidate(line, value - top + bestValue));
      }
      pool = rebase();
    }

    const order = ["blunder", "mistake", "inaccuracy", "good", "best"];
    const cap = blunderCap(r);
    for (let step = order.indexOf(cls); step < order.length; step++) {
      cls = order[step];
      // Punishable mistakes mostly come from the probe (pieces left en prise), so it always runs for them.
      if (cls === "mistake" || cls === "blunder" || (cls === "inaccuracy" && !pool.some((c) => inBand(c, cls)))) await probe();
      const band = pool.filter((c) => inBand(c, cls, cap));
      if (!band.length) continue;
      if (cls === "best" || cls === "good") {
        // A clearly winning side heads for the cleanest win instead of shuffling.
        if (base >= 2000) return done(pool[0], "best", "band");
        return done(band[Math.floor(random() * band.length)], cls, "band");
      }
      if (cls === "inaccuracy") return done(band[Math.floor(random() * band.length)], cls, "band");
      // hata / büyük hata: only with a refutation the user can find.
      const ranked = band.map((c) => ({ c, score: errorScore(fen, c, random) })).sort((a, b) => b.score - a.score);
      for (const { c } of ranked.slice(0, HUMAN_TRIES)) {
        if (deadline - Date.now() < 200) break;
        const refuted = await refutation(fen, c.uci, Math.min(HUMAN_CHECK_MS, deadline - Date.now()));
        if (refuted) return done(c, cls, "band", refuted);
      }
      // No punishable mistake in time: a blunder tries the mistake band next, a mistake falls back to an inaccuracy or a good move.
    }
    return done(pool[0], "best", "band");
  }

  async function refutation(fen, uci, movetime) {
    const after = fenAfter(fen, uci);
    if (!after || chessOrNull(after).isGameOver()) return null;
    const check = await search(after, { depth: PLANT_DEPTH, movetime, multiPv: 1 });
    const line = check.lines[0];
    if (!line?.pv?.length) return null;
    const mates = Number.isInteger(line.mate) && line.mate > 0;
    const swing = materialSwing(after, line.pv, 6);
    if (!mates && swing < REFUTATION_MIN_MATERIAL) return null;
    return { line, swing };
  }

  return {
    model: "human",
    strength: { label: "yaklaşık " + r + " puan", rating: r },
    async reply(fen, ply = Infinity, { lastMove = null } = {}) {
      cancelled = false;
      if (ply < opening.length) return { uci: opening[ply].move, kind: "book" };
      const choice = await choose(fen, lastMove);
      if (cancelled) throw abortError();
      moved++;
      lastLoss = choice.loss;
      // drawn: the class the odds asked for (cls can be better when no fitting move exists).
      const reply = { uci: choice.uci, kind: "human", cls: choice.cls, drawn: choice.drawn ?? choice.cls, reason: choice.reason, loss: Math.round(choice.loss) };
      if (choice.refuted && choice.loss >= HUMAN_RECORD_CP) {
        const { line, swing } = choice.refuted;
        Object.assign(reply, {
          bestUci: choice.bestUci,
          userBefore: -choice.bestValue,
          userAfter: lineValue(line),
          refutation: line.pv.slice(0, 6),
          materialGain: swing,
        });
      }
      return reply;
    },
    cancel() {
      cancelled = true;
      handles.forEach((handle) => handle.cancel());
    },
  };
}
