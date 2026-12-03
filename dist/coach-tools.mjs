import { mountBoardArrows } from "./board-arrows.mjs";
import { mountEnginePanel } from "./engine-panel.mjs";
import { mountTrainer } from "./trainer/ui.mjs";
import { mountArchiveMistakes } from "./archive-mistakes.mjs";

const coach = window.chessCoach;
const boardElements = document.querySelectorAll(".board");
boardElements.forEach((board) => {
  mountBoardArrows(board);
  if (board.coachPosition) {
    board.dispatchEvent(new CustomEvent("coach:board-drawn", { detail: board.coachPosition }));
  }
});

const archiveBoard = document.getElementById("archive-position");
const engine = mountEnginePanel(document.getElementById("local-engine"), archiveBoard, coach.getArchive);
const trainer = mountTrainer(document.getElementById("trainer-root"), coach);
coach.trainer = trainer;
mountArchiveMistakes(document.getElementById("archive-mistakes"), coach);


window.addEventListener("coach:archive-position", () => engine.refresh());
window.addEventListener("coach:snapshot", () => engine.stop());
window.addEventListener("coach:view", ({ detail }) => {
  if (detail !== "maclar") engine.stop();
});
// The tab may already be visible when this module runs (deferred modules run after app.js).
if (coach.getData?.() && location.hash.slice(1) === "antrenman") {
  window.dispatchEvent(new CustomEvent("coach:view", { detail: "antrenman" }));
}
