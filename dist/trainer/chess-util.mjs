import { Chess } from "../engine/vendor/chess.mjs";
import { lineValue } from "./engine.mjs";

export { Chess };

export const UCI_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
export const PIECE_NAMES = { k: "şah", q: "vezir", r: "kale", b: "fil", n: "at", p: "piyon" };
const ACCUSATIVE = { q: "veziri", r: "kaleyi", b: "fili", n: "atı", p: "piyonu", k: "şahı" };
export const VALUES = { p: 100, n: 300, b: 300, r: 500, q: 900, k: 0 };


export const uciOf = (move) => move.from + move.to + (move.promotion ?? "");
export const turnOf = (fen) => fen.split(" ")[1] === "b" ? "b" : "w";
export const colorCode = (color) => color === "black" ? "b" : "w";
export const colorName = (code) => code === "b" ? "Siyah" : "Beyaz";

export function chessOrNull(fen) {
  try { return new Chess(fen); } catch { return null; }
}

/** Plays a UCI move on a chess.js instance. Returns the verbose move or null. */
export function playUci(chess, uci) {
  if (typeof uci !== "string" || !UCI_RE.test(uci)) return null;
  try {
    return chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    return null;
  }
}

export function sanOf(fen, uci) {
  const chess = chessOrNull(fen);
  return chess ? playUci(chess, uci)?.san ?? null : null;
}

export function fenAfter(fen, uci) {
  const chess = chessOrNull(fen);
  return chess && playUci(chess, uci) ? chess.fen() : null;
}

/** Expands a UCI list into plies with SAN and the FEN before/after each. Stops at the first illegal move. */
export function expandLine(fen, ucis, limit = 99) {
  const chess = chessOrNull(fen);
  const plies = [];
  if (!chess) return plies;
  for (const uci of (ucis || []).slice(0, limit)) {
    const before = chess.fen();
    const number = chess.moveNumber();
    const move = playUci(chess, uci);
    if (!move) break;
    plies.push({ uci, san: move.san, before, after: chess.fen(), color: move.color, number, move });
  }
  return plies;
}

export function plyLabel(ply, index) {
  return ply.color === "w" ? ply.number + "." + ply.san : (index === 0 ? ply.number + "…" + ply.san : ply.san);
}

export function lineText(fen, ucis, limit = 8) {
  return expandLine(fen, ucis, limit).map(plyLabel).join(" ");
}

/** Material balance in centipawns from White's point of view. */
export function material(chess) {
  let total = 0;
  for (const row of chess.board()) {
    for (const piece of row) {
      if (piece) total += (piece.color === "w" ? 1 : -1) * VALUES[piece.type];
    }
  }
  return total;
}

/**
 * Material won by the side to move along a principal variation, in centipawns.
 * Measured after completed exchanges (even plies) so a capture that is simply
 * recaptured does not count.
 */
export function materialSwing(fen, pv, plies = 6) {
  const chess = chessOrNull(fen);
  if (!chess) return 0;
  const sign = chess.turn() === "w" ? 1 : -1;
  const start = material(chess) * sign;
  let best = -Infinity;
  const line = expandLine(fen, pv, plies);
  line.forEach((ply, index) => {
    if (index % 2 === 1 || index === line.length - 1) {
      best = Math.max(best, material(new Chess(ply.after)) * sign - start);
    }
  });
  return Number.isFinite(best) ? best : 0;
}

/** Formats a line's score (Stockfish reports it for the side to move in `fen`) from `pov` ("w"/"b"). */
export function formatScore(line, fen, pov) {
  if (!line) return "—";
  const moverSign = turnOf(fen) === pov ? 1 : -1;
  if (Number.isInteger(line.mate)) {
    const m = line.mate * moverSign;
    if (m === 0) return moverSign > 0 ? "Mat oldu" : "Mat";
    return (m > 0 ? "+" : "−") + "M" + Math.abs(m);
  }
  return pawns(line.cp * moverSign, true);
}

export function pawns(cp, signed = false) {
  const text = Math.abs(cp / 100).toLocaleString("tr-TR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  if (!signed) return text;
  return (cp > 0 ? "+" : cp < 0 ? "−" : "±") + text;
}

/** Value of a line from `pov` ("w"/"b") given the FEN it was searched in. */
export function valueFor(line, fen, pov) {
  const value = lineValue(line);
  if (value === null) return null;
  return turnOf(fen) === pov ? value : -value;
}

/**
 * Builds a short Turkish sentence about the opponent's reply, using only facts
 * chess.js can verify: capture, check, mate, promotion, and whether the captured
 * piece is the one the user just moved.
 */
export function describeReply(fenAfterUser, replyUci, userMoveTo) {
  const chess = chessOrNull(fenAfterUser);
  const move = chess && playUci(chess, replyUci);
  if (!move) return "";
  const san = move.san;
  if (chess.isCheckmate()) return "Rakip " + san + " ile mat eder.";
  const parts = [];
  if (move.captured) {
    parts.push(move.to === userMoveTo
      ? "az önce oynadığın " + ACCUSATIVE[move.captured] + " alır"
      : ACCUSATIVE[move.captured] + " alır");
  }
  if (move.promotion) parts.push("piyonunu " + PIECE_NAMES[move.promotion] + " olarak terfi ettirir");
  if (chess.inCheck()) parts.push("şah çeker");
  if (!parts.length) return "Rakibin en güçlü cevabı " + san + ".";
  return "Rakip " + san + " ile " + joinTr(parts) + ".";
}

export function joinTr(parts) {
  if (parts.length < 2) return parts[0] || "";
  return parts.slice(0, -1).join(", ") + " ve " + parts.at(-1);
}

export function pieceListLabel(chess) {
  const names = [];
  for (const row of chess.board()) {
    for (const piece of row) {
      if (piece) names.push((piece.color === "w" ? "Beyaz " : "Siyah ") + PIECE_NAMES[piece.type] + " " + piece.square);
    }
  }
  return names.join(", ");
}

/** Validates a scripted line. Returns { plies } or { error } with a Turkish message. */
export function validateLine(startFen, steps) {
  const chess = chessOrNull(startFen);
  if (!chess) return { error: "Başlangıç konumu (startFen) geçerli bir FEN değil." };
  const plies = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const before = chess.fen();
    for (const alt of step.accept || []) {
      const probe = new Chess(before);
      if (!playUci(probe, alt)) return { error: (i + 1) + ". adımdaki kabul edilen hamle (" + alt + ") yasal değil." };
    }
    const number = chess.moveNumber();
    const move = playUci(chess, step.move);
    if (!move) return { error: (i + 1) + ". adımdaki hamle (" + step.move + ") bu konumda yasal değil." };
    plies.push({ ...step, san: move.san, color: move.color, number, before, after: chess.fen() });
  }
  return { plies };
}
