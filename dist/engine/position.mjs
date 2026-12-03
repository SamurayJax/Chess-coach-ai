import { Chess } from "./vendor/chess.mjs";

export function moveFromUci(uci) {
  if (typeof uci !== "string" || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) {
    throw new Error("Hamle biçimi geçersiz.");
  }
  const move = { from: uci.slice(0, 2), to: uci.slice(2, 4) };
  if (uci[4]) move.promotion = uci[4];
  return move;
}

export function positionFor(game, index) {
  if (!Number.isInteger(index) || index < 0 || index >= game.frames.length) {
    throw new Error("Maçta bu konum yok.");
  }

  const board = game.startFen ? new Chess(game.startFen) : new Chess();
  const start = game.startFen ? "fen " + board.fen() : "startpos";
  const moves = [];
  for (let cursor = 0; cursor <= index; cursor++) {
    const frame = game.frames[cursor];
    if (board.fen().split(" ")[0] !== frame[0]) {
      throw new Error("Hamle geçmişi tahtayla eşleşmiyor.");
    }
    if (cursor < index) {
      board.move(moveFromUci(frame[2]));
      moves.push(frame[2]);
    }
  }
  return {
    fen: board.fen(),
    command: "position " + start + (moves.length ? " moves " + moves.join(" ") : ""),
  };
}

export function variation(fen, moves, limit = 8) {
  const board = new Chess(fen);
  const tokens = [];
  for (const uci of moves.slice(0, limit)) {
    const turn = board.turn();
    const fullMove = board.moveNumber();
    try {
      const { san } = board.move(moveFromUci(uci));
      if (turn === "w") tokens.push(fullMove + "." + san);
      else tokens.push(tokens.length ? san : fullMove + "…" + san);
    } catch {
      break;
    }
  }
  return tokens.join(" ");
}
