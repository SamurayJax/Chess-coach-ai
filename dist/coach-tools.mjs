import { mountBoardArrows } from "./board-arrows.mjs";
import { mountEnginePanel } from "./engine-panel.mjs";
import { positionFor } from "./engine/position.mjs";
import { createSearch } from "./engine/stockfish.mjs";
import { mountMistakePractice } from "./mistake-practice.mjs";

const coach = window.chessCoach;
const boardElements = document.querySelectorAll(".board:not(.puzzle-board)");
boardElements.forEach((board) => {
  mountBoardArrows(board);
  if (board.coachPosition) {
    board.dispatchEvent(new CustomEvent("coach:board-drawn", { detail: board.coachPosition }));
  }
});

const archiveBoard = document.getElementById("archive-position");
const engine = mountEnginePanel(document.getElementById("local-engine"), archiveBoard, coach.getArchive);
const practice = mountMistakePractice(document.getElementById("mistake-practice"), { ...coach, positionFor, createSearch });

window.addEventListener("coach:archive-position", () => engine.refresh());
window.addEventListener("coach:snapshot", () => {
  engine.stop();
  practice.reset();
});
window.addEventListener("coach:view", ({ detail }) => {
  if (detail !== "maclar") engine.stop();
  if (detail === "bulmaca") practice.open();
  else practice.pause();
});
// The report may load before this module; open the puzzle if its view is already showing.
if (coach.getData() && !document.getElementById("bulmaca").hidden) practice.open();
