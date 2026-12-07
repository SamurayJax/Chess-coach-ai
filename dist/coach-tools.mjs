import { mountEnginePanel } from "./engine-panel.mjs";
import { mountTrainer } from "./trainer/ui.mjs";
import { mountArchiveMistakes } from "./archive-mistakes.mjs";

const coach = window.chessCoach;
const engine = mountEnginePanel(document.getElementById("local-engine"), coach.getArchivePosition, coach.setArchiveEngineMove);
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
