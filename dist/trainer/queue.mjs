// Builds the item list: the training set (validated) and puzzles generated
// from the user's own mistakes in the loaded report.
import { positionFor } from "../engine/position.mjs";
import { UCI_RE, chessOrNull, playUci, sanOf, validateLine } from "./chess-util.mjs";

const ID_RE = /^[a-zA-Z0-9_.:-]{1,80}$/;
export const TYPE_LABELS = { puzzle: "Bulmaca", lesson: "Açılış dersi", sparring: "Analiz maçı" };

// Cut by code points: a UTF-16 cut can leave a lone surrogate the server cannot store.
const text = (value, max = 4000) => typeof value === "string" && value.trim() ? Array.from(value.trim()).slice(0, max).join("") : null;
const fullFen = (value) => typeof value === "string" && value.trim().split(/\s+/).length === 6 && chessOrNull(value.trim());

function checkItem(raw) {
  const item = {
    id: raw.id, type: raw.type, title: text(raw.title, 200), theme: text(raw.theme, 80),
    origin: "set", raw,
  };
  if (!["puzzle", "lesson", "sparring"].includes(raw.type)) return { ...item, broken: "Bilinmeyen öğe türü: " + String(raw.type) };
  if (!item.title) return { ...item, title: raw.id, broken: "Başlık (title) eksik." };
  if (raw.type === "puzzle") {
    const chess = fullFen(raw.fen);
    if (!chess) return { ...item, broken: "Bulmacanın FEN alanı geçerli, altı bölümlü bir FEN değil." };
    if (!chess.moves().length) return { ...item, broken: "Bu konumda oynanabilir hamle yok." };
    const solution = Array.isArray(raw.solution) ? raw.solution : null;
    if (raw.solution !== undefined && (!solution || !solution.length)) return { ...item, broken: "solution boş olmayan bir hamle listesi olmalı." };
    if (solution) {
      const bad = solution.find((uci) => !UCI_RE.test(uci) || !playUci(chessOrNull(chess.fen()), uci));
      if (bad) return { ...item, broken: "Çözümdeki " + String(bad) + " hamlesi bu konumda yasal değil." };
    }
    const source = raw.source && typeof raw.source === "object" && typeof raw.source.gameId === "string"
      && Number.isInteger(raw.source.ply) ? { gameId: raw.source.gameId, ply: raw.source.ply } : null;
    return {
      ...item, fen: chess.fen(), solution, source,
      prompt: text(raw.prompt, 400), explanation: text(raw.explanation),
    };
  }
  const color = raw.color === "white" || raw.color === "black" ? raw.color : null;
  if (!color) return { ...item, broken: "Kullanıcının rengi (color) white ya da black olmalı." };
  let startFen = null;
  if (raw.startFen !== undefined) {
    const chess = fullFen(raw.startFen);
    if (!chess) return { ...item, color, broken: "Başlangıç konumu (startFen) geçerli bir FEN değil." };
    startFen = chess.fen();
  }
  if (raw.type === "lesson") {
    const steps = Array.isArray(raw.line) ? raw.line : null;
    if (!steps || steps.length < 1 || steps.length > 60) return { ...item, color, broken: "Ders hattı (line) 1–60 adım içermeli." };
    const clean = [];
    for (const [index, step] of steps.entries()) {
      if (!step || !UCI_RE.test(step.move || "")) return { ...item, color, broken: (index + 1) + ". adımın hamlesi UCI biçiminde değil." };
      const accept = Array.isArray(step.accept) ? step.accept.filter((uci) => UCI_RE.test(uci)) : [];
      clean.push({ move: step.move, comment: text(step.comment, 600), accept });
    }
    const checked = validateLine(startFen || undefined, clean);
    if (checked.error) return { ...item, color, broken: "Ders hattı geçersiz: " + checked.error };
    const continueMoves = Number.isInteger(raw.continueMoves) ? Math.min(40, Math.max(1, raw.continueMoves)) : 8;
    return {
      ...item, color, startFen, plies: checked.plies, opening: text(raw.opening, 120),
      then: raw.then === "engine" ? "engine" : "stop", continueMoves, explanation: text(raw.explanation),
    };
  }
  const opening = Array.isArray(raw.opening) ? raw.opening.slice(0, 40) : [];
  if (opening.some((uci) => !UCI_RE.test(uci))) return { ...item, color, broken: "Açılış hamleleri UCI biçiminde olmalı." };
  const checked = validateLine(startFen || undefined, opening.map((move) => ({ move })));
  if (checked.error) return { ...item, color, broken: "Açılış hamleleri geçersiz: " + checked.error };
  // Opponent model: "human" (default) or "planted" (deliberate mistakes driven by `mistakes`).
  const opponent = raw.opponent === undefined ? "human" : raw.opponent;
  if (opponent !== "human" && opponent !== "planted") return { ...item, color, broken: "Rakip modeli (opponent) human ya da planted olmalı." };
  const rating = Number.isFinite(raw.rating) ? Math.min(2800, Math.max(400, Math.round(raw.rating))) : null;
  const m = raw.mistakes && typeof raw.mistakes === "object" ? raw.mistakes : null;
  const mistakes = m ? {
    every: Number.isInteger(m.every) && m.every > 0 ? m.every : null,
    minLoss: Number.isFinite(m.minLoss) ? m.minLoss : null,
    maxLoss: Number.isFinite(m.maxLoss) ? m.maxLoss : null,
  } : null;
  const maxMoves = Number.isInteger(raw.maxMoves) ? Math.min(200, Math.max(10, raw.maxMoves)) : 60;
  return { ...item, color, startFen, opening: checked.plies, opponent, rating, mistakes, maxMoves, explanation: text(raw.explanation) };
}

/** Validates antrenman.json. Returns { set, items, problem } — never throws. */
export function normalizeTraining(training, username) {
  if (!training) return { set: null, items: [], problem: null };
  if (typeof training !== "object" || training.version !== 1 || !Array.isArray(training.items)) {
    return { set: null, items: [], problem: "Antrenman seti okunamadı: version 1 ve items listesi bekleniyor." };
  }
  if (username && String(training.username || "").toLowerCase() !== String(username).toLowerCase()) {
    return { set: null, items: [], problem: null, ignored: true };
  }
  const seen = new Set();
  const items = [];
  for (const raw of training.items.slice(0, 200)) {
    if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !ID_RE.test(raw.id) || seen.has(raw.id)) continue;
    seen.add(raw.id);
    try {
      items.push(checkItem(raw));
    } catch {
      items.push({ id: raw.id, type: raw.type, title: text(raw.title) || raw.id, origin: "set", broken: "Öğe okunamadı." });
    }
  }
  const rating = Number.isFinite(training.level?.rating) ? Math.round(training.level.rating) : null;
  return {
    set: { title: text(training.title, 200) || "Antrenman seti", note: text(training.note, 1000), rating, createdAt: text(training.createdAt, 40) },
    items,
    problem: null,
  };
}

export const RESULT_LABELS = { win: "Galibiyet", draw: "Beraberlik", loss: "Mağlubiyet" };
const MATE_CP = 3000;
// A move counts as a mistake in the archive list from this eval loss on.
export const MISTAKE_CP = 100;

/**
 * Loss of every move the user played in a report game, from frames[i] (before
 * the move) to frames[i + 1] (after it). Frame evals are from White's point of
 * view; mates count as ±MATE_CP. loss is null when either eval is missing.
 */
export function userMoves(game) {
  const frames = Array.isArray(game?.frames) ? game.frames : [];
  const whiteFirst = !game?.startFen || String(game.startFen).split(/\s+/)[1] !== "b";
  const whiteToMove = (i) => (i % 2 === 0) === whiteFirst;
  const userWhite = game?.color === "white";
  const value = (i) => {
    const frame = frames[i];
    const mate = frame?.[5];
    // mate 0: the side to move is mated.
    if (Number.isInteger(mate)) return (mate === 0 ? (whiteToMove(i) ? -1 : 1) : Math.sign(mate)) * MATE_CP;
    return Number.isFinite(frame?.[4]) ? Math.max(1 - MATE_CP, Math.min(MATE_CP - 1, frame[4])) : null;
  };
  const moves = [];
  for (let i = 0; i < frames.length - 1; i++) {
    if (whiteToMove(i) !== userWhite || typeof frames[i]?.[2] !== "string") continue;
    const before = value(i);
    const after = value(i + 1);
    const sign = userWhite ? 1 : -1;
    moves.push({
      ply: i + 1, san: frames[i][1], uci: frames[i][2], cls: frames[i][3] || null,
      loss: before === null || after === null ? null : Math.max(0, Math.round(sign * (before - after))),
      mate: Number.isInteger(frames[i][5]) || Number.isInteger(frames[i + 1]?.[5]),
    });
  }
  return moves;
}

const classRank = (move) => (move.cls === "blunder" ? 2 : move.cls === "mistake" ? 1 : 0);
// Bigger measured loss first, then moves known only by class, then game order.
const bySize = (a, b) => (a.loss === null) - (b.loss === null) || (b.loss ?? 0) - (a.loss ?? 0)
  || classRank(b) - classRank(a) || a.ply - b.ply;

/** The user's largest mistakes in one game (eval loss, or the frame class when evals are missing). */
export function gameMistakes(game, limit = 5) {
  return userMoves(game)
    .filter((move) => move.loss !== null ? move.loss >= MISTAKE_CP : classRank(move) > 0)
    .sort(bySize).slice(0, limit);
}

/**
 * Puzzles from the user's blunders and mistakes (frame class) in every game:
 * losses first, then draws, then wins; within a group the biggest eval loss
 * first, moves without evals after them in game order.
 */
export function autoPuzzles(data) {
  const groups = { loss: [], draw: [], win: [] };
  (data?.games ?? []).forEach((game, gameIndex) => {
    if (!groups[game?.result] || !Array.isArray(game.frames)) return;
    for (const move of userMoves(game)) {
      if (!classRank(move)) continue;
      const index = move.ply - 1;
      const id = "oto:" + game.id + ":" + move.ply;
      if (!ID_RE.test(id)) continue;
      try {
        const position = positionFor(game, index);
        const chess = chessOrNull(position.fen);
        const own = game.color === "white" ? "w" : "b";
        if (!chess || chess.turn() !== own || !chess.moves().length) continue;
        groups[game.result].push({
          id, type: "puzzle", origin: "auto",
          title: game.opponent + " maçı · " + Math.ceil(move.ply / 2) + ". hamle",
          theme: move.cls === "blunder" ? "Büyük hata" : "Hata",
          subtitle: RESULT_LABELS[game.result],
          fen: position.fen, solution: null,
          source: { gameId: game.id, ply: move.ply },
          prompt: "Maçta burada " + move.san + " oynadın. Daha iyisini bul.",
          explanation: null,
          game, loss: move.loss, order: gameIndex,
        });
      } catch { /* A position that cannot be replayed is skipped. */ }
    }
  });
  const sort = (list) => list.sort((a, b) => (a.loss === null) - (b.loss === null) || (b.loss ?? 0) - (a.loss ?? 0)
    || a.order - b.order || a.source.ply - b.source.ply);
  return [...sort(groups.loss), ...sort(groups.draw), ...sort(groups.win)];
}


/** The move played in the real game for a source reference, when the report has it. */
export function gameMoveFor(data, source, fen) {
  const game = data?.games?.find((g) => g.id === source?.gameId);
  const frame = game?.frames?.[source.ply - 1];
  if (!frame || typeof frame[1] !== "string") return null;
  if (fen && frame[0] !== fen.split(" ")[0]) return null;
  return { san: frame[1], uci: frame[2], game };
}

export { sanOf };
