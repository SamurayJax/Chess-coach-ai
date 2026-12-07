import { createReplay } from "./replay.mjs";
import { MISTAKE_CP, userMoves } from "./trainer/queue.mjs";

const $ = (id) => document.getElementById(id);
const all = (selector) => [...document.querySelectorAll(selector)];
const labelResult = { win: "Galibiyet", loss: "Mağlubiyet", draw: "Beraberlik" };
const dates = new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const shortDates = new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "short", timeZone: "UTC" });
const dateLabel = (value, short = false) => (short ? shortDates : dates).format(new Date(value));
const sideLabel = (color) => color === "white" ? "Beyaz" : "Siyah";
const basePlan = [
  ["Savunmasız taşlar", "10 dk taşın boşta kaldığı bulmacalar, 10 dk ilk kritik pozisyonu tahtada tekrar et."],
  ["Rakibin en güçlü cevabı", "10 dk rakibin şah ve alışlarını tara, 10 dk ikinci pozisyonda alternatifleri hesapla."],
  ["Hangi hat açılıyor?", "10 dk kale, fil ve vezir hatlarını çalış, 10 dk hamle yapmadan önce açılan hatları sesli söyle."],
  ["Üstünken rakibin tehdidi", "10 dk önde olduğun bir pozisyon seç, 10 dk tehditleri gideren iki güvenli aday hamle bul."],
  ["Şah ve alışları karşılaştır", "10 dk kısa taktik çöz, 10 dk tekrar pozisyonlarında en güçlü cevabı yazıp çözümü aç."],
  ["Kontrolü maça taşı", "Bir 10+0 rapid maç oyna. Kritik hamlelerde rakibin şah çekişlerini, alışlarını ve tehditlerini sırayla kontrol et."],
  ["Haftayı gözden geçir", "10 dk son maçındaki iki kritik kararı incele, 10 dk aynı pozisyonları motor kapalıyken tekrar çöz."],
];

let data;
let dailyPlan = basePlan;
let features = [];
let featureIndex = 0;
let revealed = false;
let archiveId;
let archiveLoaded = null;
let lossReview = false;
let lastArchiveKey = "";
let pendingArchive = null;
let planDone = [];

function element(tag, className, content) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (content !== undefined) el.textContent = content;
  return el;
}

function dataLink(url) {
  return typeof url === "string" && /^https:\/\/www\.chess\.com\/game\/(?:live|daily)\/\d+$/.test(url) ? url : null;
}

function setLink(el, url) {
  el.hidden = !url;
  if (url) el.href = url;
  else el.removeAttribute("href");
}

function validMove(value) {
  return typeof value === "string" && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(value);
}

function validFen(value) {
  return typeof value === "string" && /^[prnbqkPRNBQK1-8]+(?:\/[prnbqkPRNBQK1-8]+){7}$/.test(value)
    && value.split("/").every((row) => [...row].reduce((n, piece) => n + (Number(piece) || 1), 0) === 8);
}

function validDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
}

function setSnapshot(snapshot) {
  if (!snapshot || typeof snapshot.username !== "string" || !/^[a-zA-Z0-9_-]{2,40}$/.test(snapshot.username)
      || !Array.isArray(snapshot.games) || !snapshot.games.length) throw new Error("Raporun kullanıcı adı veya maç listesi geçersiz.");
  const seen = new Set();
  for (const game of snapshot.games) {
    if (!game || typeof game.id !== "string" || seen.has(game.id) || typeof game.opponent !== "string"
        || !["white", "black"].includes(game.color) || !Object.hasOwn(labelResult, game.result)
        || !validDate(game.date) || !Array.isArray(game.frames) || game.frames.length < 2
        || !game.frames.every((frame, i) => Array.isArray(frame) && validFen(frame[0])
          && (i === game.frames.length - 1 ? frame[1] === null && frame[2] === null : typeof frame[1] === "string" && validMove(frame[2])))) {
      throw new Error("Raporun bir maç kaydında eksik veya geçersiz hamle var.");
    }
    seen.add(game.id);
  }
  data = { ...snapshot, games: [...snapshot.games].sort((a, b) => b.date.localeCompare(a.date)) };
  dailyPlan = Array.isArray(data.plan) && data.plan.length === 7
    && data.plan.every((day) => typeof day?.title === "string" && typeof day?.details === "string")
    ? data.plan.map((day) => [day.title, day.details, day.minutes >= 0 ? day.minutes : undefined, day.resource]) : basePlan;
  features = (Array.isArray(data.featured) ? data.featured : []).flatMap((feature) => {
    const game = data.games.find((item) => item.id === feature?.gameId);
    if (!game || !Number.isInteger(feature.ply) || feature.ply <= 0 || feature.ply >= game.frames.length
        || typeof feature.title !== "string" || typeof feature.note !== "string"
        || typeof feature.best !== "string" || !validMove(feature.bestUci)) return [];
    return [{ ...feature, game }];
  });
  featureIndex = 0;
  revealed = false;
  archiveId = data.games[0].id;
  archiveLoaded = null;
  lossReview = false;
  lastArchiveKey = "";
  pendingArchive = null;
  archivePlayer.reset();
  $("result-filter").value = "all";
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey()) || "[]");
    planDone = Array.isArray(saved) ? saved.filter((i) => Number.isInteger(i) && i >= 0 && i < dailyPlan.length) : [];
  } catch { planDone = []; }
}

function storageKey() {
  // A revised plan starts with a clean checklist. Reports without a coach record keep the old key.
  const version = Number.isInteger(data.coach?.planVersion) ? ":v" + data.coach.planVersion : "";
  return "chess-coach-plan:" + data.username.toLowerCase() + version;
}

function formatPly(ply, san) {
  return Math.ceil(ply / 2) + (ply % 2 ? "." : "…") + san;
}

// Badge for the user's mistakes (the frame class or the eval loss, like gameMistakes in trainer/queue.mjs).
const mistakeCache = new WeakMap();
function mistakeOf(game, ply) {
  if (!mistakeCache.has(game)) {
    const map = new Map();
    for (const move of userMoves(game)) {
      const counts = move.loss !== null ? move.loss >= MISTAKE_CP : ["mistake", "blunder"].includes(move.cls);
      if (!counts) continue;
      const big = move.cls === "blunder" || (move.cls !== "mistake" && move.loss >= 3 * MISTAKE_CP);
      map.set(move.ply, big ? { text: "Büyük hata", kind: "blunder" } : { text: "Hata", kind: "mistake" });
    }
    mistakeCache.set(game, map);
  }
  return mistakeCache.get(game).get(ply) || null;
}

function badgesAfter(game, index, lastMove, critical = null) {
  if (!index || !lastMove) return [];
  let badge = mistakeOf(game, index);
  // The critical move always gets a label: the report's class when it has one, else "Hata".
  if (critical && critical.game === game && critical.ply === index) {
    badge = game.frames[index - 1][3] === "blunder" ? { text: "Büyük hata", kind: "blunder" } : { text: "Hata", kind: "mistake" };
  }
  return badge ? [{ square: lastMove.slice(2, 4), ...badge }] : [];
}

const sameMove = (uci, best) => best.length > 4 ? uci === best : uci.slice(0, 4) === best;
const currentFeature = () => features[featureIndex] || null;

const featurePlayer = createReplay({
  host: $("feature-board"), mount: $("feature-replay"), card: $("feature-card"), label: "Kritik an tahtası",
  hooks: {
    hold: (s) => (!s.deneme && s.game === currentFeature()?.game && s.index === currentFeature().ply - 1 ? 2 : 1),
    judge(s, uci) {
      const feature = currentFeature();
      if (!feature || revealed || s.game !== feature.game || s.index !== feature.ply - 1) return null;
      if (!sameMove(uci, feature.bestUci)) return { verdict: "wrong", message: "Motorun önerisi bu değil. Yeniden dene ya da Çözümü göster." };
      revealed = true;
      renderFeatureSide();
      return { verdict: "right", message: "Doğru. Motorun önerisi de bu." };
    },
    decorate(s) {
      const feature = currentFeature();
      const atCritical = feature && s.game === feature.game && s.index === feature.ply - 1;
      return { badges: badgesAfter(s.game, s.index, s.lastMove, feature), best: atCritical && revealed ? feature.bestUci : null };
    },
    status(s) {
      const feature = currentFeature();
      if (!feature || s.deneme || s.game !== feature.game || s.index !== feature.ply - 1) return null;
      if (!revealed) return { text: "Kritik an. Sen olsan ne oynardın? Tahtada deneyebilirsin." };
      return { text: "Motorun önerisi " + formatPly(feature.ply, feature.best) + "." + (s.playing ? "" : " Oynat ile maça devam et.") };
    },
  },
});

const archivePlayer = createReplay({
  host: $("archive-position"), mount: $("archive-replay"), card: $("archive-card"), label: "Maç arşivi tahtası",
  hooks: {
    decorate: (s) => ({ badges: badgesAfter(s.game, s.index, s.lastMove) }),
    status(s) {
      if (!lossReview || s.deneme) return null;
      const losses = data.games.filter((game) => game.result === "loss");
      const at = losses.indexOf(s.game);
      if (at < 0) return null;
      if (s.index < s.last) return s.playing ? { text: "Kaybettiğin maçlar · " + (at + 1) + " / " + losses.length } : null;
      const next = losses[at + 1];
      return next
        ? { text: "Maç bitti.", action: { label: "Sonraki mağlubiyet", run: () => openLoss(next) } }
        : { text: "Maç bitti. İncelenecek başka mağlubiyet yok." };
    },
    onChange: renderArchivePosition,
  },
});

function renderOverview() {
  const games = data.games;
  $("profile-name").textContent = data.username;
  $("profile-link").textContent = data.username.slice(0, 2).toUpperCase();
  $("profile-link").setAttribute("aria-label", data.username + " Chess.com profili");
  setLink($("profile-link"), data.demo ? null : "https://www.chess.com/member/" + encodeURIComponent(data.username));
  document.title = $("brand-name").textContent + " · " + data.username;
  const formats = new Set(games.map((game) => game.timeControl));
  const timeControl = formats.size === 1 ? games[0].timeControl?.match?.(/^(\d+)(?:\+(\d+))?$/) : null;
  $("hero-time").hidden = !timeControl;
  if (timeControl) $("hero-time-value").textContent = Number(timeControl[1]) / 60 + "+" + (timeControl[2] || "0");
  $("date-range").textContent = dateLabel(games.at(-1).date, true) + " – " + dateLabel(games[0].date);
  $("snapshot").textContent = data.demo ? "Kurmaca örnek rapor" : "Chess.com arşivi · " + dateLabel(games[0].date);
  $("archive-description").textContent = games.length + " tamamlanmış puanlı rapid maç.";
  const record = games.reduce((counts, game) => ({ ...counts, [game.result]: counts[game.result] + 1 }), { win: 0, loss: 0, draw: 0 });
  const reached = data.winning?.games_reaching_winning_position;
  const notWon = data.winning?.of_which_not_won;
  const total = data.clock?.total;
  const ample = data.clock?.with_plenty_of_time;
  const showRating = Number.isFinite(data.rating);
  const showConversion = Number.isInteger(reached) && Number.isInteger(notWon);
  const showClock = Number.isInteger(total) && Number.isInteger(ample);
  const stats = [
    ["Rapid puanı", showRating ? data.rating : "—", data.demo ? "Kurmaca rapor" : "Arşivdeki son puan"],
    ["İncelenen maç", games.length, record.win + " G · " + record.draw + " B · " + record.loss + " M"],
    ["Üstünken kazanılamayan", showConversion ? notWon + " / " + reached : "—", "Belirgin üstünlük görülen maçlar"],
    ["Süre varken ağır hata", showClock ? ample + " / " + total : "—", "Başlangıç süresinin en az %25’i varken"],
  ];
  $("stats").replaceChildren(...stats.map(([name, value, details]) => {
    const card = element("div", "stat");
    card.append(element("span", "stat-label", name), element("strong", "stat-value", value), element("small", "", details));
    return card;
  }));
  const update = data.coachUpdate;
  $("coach-update").hidden = typeof update?.text !== "string" || !update.text.trim();
  if (!$("coach-update").hidden) {
    $("coach-update-text").textContent = update.text;
    const date = new Date(update.updatedAt);
    $("coach-update-meta").textContent = (["ai", "configured-command"].includes(update.provider) ? "Yapay zekâ yorumu" : "Otomatik analiz özeti")
      + (Number.isNaN(date.valueOf()) ? "" : " · " + date.toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" }));
  }
  $("focus-title").textContent = typeof data.focus?.title === "string" ? data.focus.title : "Üstünlüğü koru";
  $("focus-summary").textContent = typeof data.focus?.summary === "string" ? data.focus.summary : showConversion && reached
    ? "Analiz, belirgin üstünlük yakaladığın " + reached + " maçın " + notWon + "’unda galibiyet gelmediğini gösteriyor."
    : "Aşağıdaki pozisyonlarda hamle yapmadan önce rakibin cevabını hesapla.";
  renderFeatureOptions();
  selectFeature(0);
  renderLossButton();
  drawRating();
}

function renderFeatureOptions() {
  const choices = features.map((feature, idx) => {
    const btn = element("button", "feature-choice");
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(idx === featureIndex));
    btn.append(
      element("span", "move-code", formatPly(feature.ply, feature.game.frames[feature.ply - 1][1])),
      element("span", "feature-title", feature.title),
      element("span", "feature-side", sideLabel(feature.game.color)),
    );
    btn.addEventListener("click", () => {
      choices.forEach((choice, i) => choice.setAttribute("aria-pressed", String(i === idx)));
      selectFeature(idx);
    });
    return btn;
  });
  $("feature-select").replaceChildren(...choices);
}

// Plays the chosen critical moment from a short lead-in (up to 4 plies before it).
function selectFeature(idx) {
  featureIndex = idx;
  revealed = false;
  const feature = currentFeature();
  const game = feature?.game || data.games[0];
  $("feature-match").textContent = data.username + " · " + game.opponent;
  $("feature-meta").textContent = dateLabel(game.date, true) + " · " + sideLabel(game.color) + " · " + labelResult[game.result];
  setLink($("chess-link"), dataLink(game.link));
  featurePlayer.load(game, feature ? Math.max(0, feature.ply - 1 - 4) : 0);
  renderFeatureSide();
}

function renderFeatureSide() {
  const feature = currentFeature();
  $("played").textContent = feature ? formatPly(feature.ply, feature.game.frames[feature.ply - 1][1]) : "—";
  $("best").textContent = !feature ? "—" : revealed ? formatPly(feature.ply, feature.best) : "Gizli";
  $("best").classList.toggle("hidden-move", Boolean(feature) && !revealed);
  $("feature-note").textContent = !feature ? "Bu raporda açıklamalı kritik pozisyon yok."
    : revealed ? feature.note : "Açıklama, çözümle birlikte açılır.";
  $("feature-reveal").hidden = !feature;
  $("feature-reveal").textContent = revealed ? "Kritik ana dön" : "Çözümü göster";
}

function drawRating() {
  const canvas = $("rating-chart");
  if (!canvas.clientWidth) return;
  const games = [...data.games].reverse().filter((game) => Number.isFinite(game.rating));
  const cssWidth = canvas.clientWidth;
  const cssHeight = canvas.clientHeight;
  const scale = window.devicePixelRatio || 1;
  canvas.width = cssWidth * scale;
  canvas.height = cssHeight * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  if (!games.length) {
    canvas.setAttribute("aria-label", "Bu raporda sayısal puan geçmişi yok.");
    ctx.font = "14px sans-serif";
    ctx.fillStyle = "#aab8b2";
    ctx.fillText("Bu raporda puan geçmişi yok.", 2, 23);
    $("chart-start").textContent = "";
    $("chart-end").textContent = "";
    return;
  }
  const values = games.map((g) => g.rating);
  const low = Math.floor(Math.min(...values) / 25) * 25 - 5;
  const high = Math.ceil(Math.max(...values) / 25) * 25 + 5;
  const top = 8;
  const bottom = cssHeight - 11;
  const left = 31;
  const right = cssWidth - 7;
  const point = (value, i) => [left + (right - left) * (i / Math.max(1, values.length - 1)), top + (high - value) / (high - low) * (bottom - top)];
  ctx.font = "11px sans-serif";
  [high - 5, Math.round((high + low) / 2), low + 5].forEach((value) => {
    const [, y] = point(value, 0);
    ctx.strokeStyle = "#2f3c37";
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.fillStyle = "#aab8b2";
    ctx.fillText(String(value), 0, y + 4);
  });
  const points = values.map(point);
  ctx.beginPath();
  points.forEach(([x, y], index) => index ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
  const [lastX, lastY] = points.at(-1);
  ctx.lineTo(lastX, bottom);
  ctx.lineTo(left, bottom);
  ctx.closePath();
  const gradient = ctx.createLinearGradient(0, top, 0, bottom);
  gradient.addColorStop(0, "#aee8c73d");
  gradient.addColorStop(1, "#aee8c700");
  ctx.fillStyle = gradient;
  ctx.fill();
  ctx.beginPath();
  points.forEach(([x, y], index) => index ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
  ctx.strokeStyle = "#aee8c7";
  ctx.lineWidth = 2.4;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(lastX, lastY, 3.5, 0, 2 * Math.PI);
  ctx.fillStyle = "#aee8c7";
  ctx.fill();
  canvas.setAttribute("aria-label", "Rapid puanı " + values[0] + " ile başlayıp " + values.at(-1) + " ile biten puan grafiği.");
  $("chart-start").textContent = dateLabel(games[0].date, true);
  $("chart-end").textContent = dateLabel(games.at(-1).date, true);
}

function archiveGame() {
  return data.games.find((game) => game.id === archiveId);
}

// Loads a game on the archive board. A new game plays from its start unless autoplay is false.
function enterGame(game, step = 0, { autoplay = true, message = "" } = {}) {
  archiveId = game.id;
  archiveLoaded = game;
  lastArchiveKey = "";
  $("archive-match").textContent = data.username + " · " + game.opponent;
  $("archive-meta").textContent = [dateLabel(game.date, true), game.opening, labelResult[game.result]].filter(Boolean).join(" · ");
  setLink($("archive-link"), dataLink(game.link));
  const moveControls = game.frames.slice(0, -1).map((frame, index) => {
    const btn = element("button", frame[3] === "blunder" ? "blunder" : "", formatPly(index + 1, frame[1]));
    btn.type = "button";
    btn.addEventListener("click", () => archivePlayer.jump(index + 1));
    return btn;
  });
  $("move-list").replaceChildren(...moveControls);
  [...$("game-list").children].forEach((row) => row.setAttribute?.("aria-pressed", String(row.dataset.game === game.id)));
  archivePlayer.load(game, step, { autoplay, message });
}

// Draws the game list; loads the selected game when it changed (or always, with load options).
function renderArchive(load = null) {
  const filter = $("result-filter").value;
  const games = data.games.filter((item) => filter === "all" || item.result === filter);
  if (!games.length) {
    $("game-list").replaceChildren(element("p", "empty-message", "Bu sonuçla biten maç yok."));
    $("archive-card").hidden = true;
    archivePlayer.setVisible(false);
    window.dispatchEvent(new Event("coach:archive-position"));
    return;
  }
  $("archive-card").hidden = false;
  if (!games.some((game) => game.id === archiveId)) archiveId = games[0].id;
  const rows = games.map((game) => {
    const btn = element("button", "game-row");
    btn.type = "button";
    btn.dataset.game = game.id;
    btn.setAttribute("aria-pressed", String(game.id === archiveId));
    const summary = element("span");
    summary.append(element("b", "", game.opponent), element("small", "", dateLabel(game.date, true) + " · " + sideLabel(game.color)));
    btn.append(summary, element("span", "result-pill " + game.result, labelResult[game.result]));
    btn.addEventListener("click", () => {
      lossReview = false;
      enterGame(game);
      btn.focus({ preventScroll: true });
    });
    return btn;
  });
  $("game-list").replaceChildren(...rows);
  if (load) enterGame(archiveGame(), load.step, load);
  else if (archiveLoaded !== archiveGame()) enterGame(archiveGame());
  archivePlayer.setVisible(activeTab() === "maclar");
}

function renderLossButton() {
  const count = data.games.filter((game) => game.result === "loss").length;
  $("loss-review").disabled = !count;
  $("loss-review").textContent = count ? "Kaybettiğin maçları incele" : "Kaybettiğin maç yok";
  $("loss-review-note").textContent = count ? count + " mağlubiyet, en yeniden başlayarak oynatılır." : "Bu raporda mağlubiyet yok.";
}

function openLoss(game) {
  lossReview = true;
  $("result-filter").value = "loss";
  archiveId = game.id;
  renderArchive({ step: 0 });
}

function evaluationLabel(frame) {
  if (frame[5] === 0) return "Motor değerlendirmesi · Mat";
  if (Number.isInteger(frame[5])) return "Motor değerlendirmesi · " + (frame[5] > 0 ? "Beyaz" : "Siyah")
    + " " + Math.abs(frame[5]) + " hamlede mat";
  if (!Number.isFinite(frame[4])) return "Motor değerlendirmesi yok";
  const value = frame[4] / 100;
  const formatted = Math.abs(value).toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return "Beyaz açısından · " + (value < 0 ? "−" : "+") + formatted;
}

// Called by the archive player after every change of position or mode.
function renderArchivePosition(s) {
  if (!s.game || s.game !== archiveLoaded) return;
  $("evaluation").textContent = s.deneme ? "Deneme konumu · motor için Konumu analiz et" : evaluationLabel(s.game.frames[s.index]);
  const list = $("move-list");
  [...list.children].forEach((btn, idx) => {
    const active = idx + 1 === s.index;
    btn.classList.toggle("current", active);
    btn.setAttribute("aria-pressed", String(active));
    if (active) {
      // Scroll inside the list only, never the page.
      const box = list.getBoundingClientRect();
      const item = btn.getBoundingClientRect();
      if (item.top < box.top || item.bottom > box.bottom) list.scrollTop += item.top - box.top - 5;
    }
  });
  if (!s.index) list.scrollTop = 0;
  const key = s.game.id + ":" + s.index + ":" + s.fen;
  if (key !== lastArchiveKey) {
    lastArchiveKey = key;
    window.dispatchEvent(new Event("coach:archive-position"));
  }
}

function renderPlanProgress() {
  $("plan-count").textContent = new Set(planDone).size + " / " + dailyPlan.length + " gün";
  $("plan-progress").style.width = (new Set(planDone).size / dailyPlan.length * 100) + "%";
}

function renderPlan() {
  renderCoach();
  const days = dailyPlan.map(([title, hint, minutes, resource], index) => {
    const row = element("label", "day");
    const check = element("input");
    check.type = "checkbox";
    check.checked = planDone.includes(index);
    check.addEventListener("change", () => {
      planDone = check.checked ? [...planDone, index] : planDone.filter((value) => value !== index);
      try { localStorage.setItem(storageKey(), JSON.stringify(planDone)); } catch { /* The checklist still works for this session. */ }
      renderPlanProgress();
    });
    const note = element("span");
    note.append(element("strong", "", (index + 1) + ". gün · " + title), element("small", "", hint));
    const extra = [Number.isInteger(minutes) ? minutes + " dk" : "", typeof resource === "string" ? resource : ""].filter(Boolean);
    if (extra.length) note.append(element("small", "day-meta", extra.join(" · ")));
    row.append(check, note);
    return row;
  });
  $("plan-days").replaceChildren(...days);
  renderPlanProgress();
  $("puzzle-summary").textContent = Number.isFinite(data.puzzleBest)
    ? "Chess.com API bulmaca istatistiğinde kayıtlı en yüksek puan " + data.puzzleBest
      + ". Tamamladığın günler bu tarayıcıda saklanır."
    : "Tamamladığın günler bu tarayıcıda saklanır.";
}

function coachLine(label, value) {
  const row = element("p", "coach-line");
  row.append(element("b", "", label), document.createTextNode(" " + value));
  return row;
}

function renderCoach() {
  const coach = data.coach && typeof data.coach === "object" && !Array.isArray(data.coach) ? data.coach : null;
  const hasPlan = dailyPlan !== basePlan;
  const total = dailyPlan.reduce((sum, day) => sum + (Number.isInteger(day[2]) ? day[2] : 0), 0);
  $("plan-lead").textContent = total ? "Bu hafta toplam " + total + " dakika."
    : hasPlan ? "Rapordaki kişisel haftalık plan." : "Bir hafta boyunca, günde 20 dakika.";
  $("coach-plan").hidden = !coach;
  if (!coach) return;
  const tempos = { rapid: "Rapid", blitz: "Blitz", bullet: "Bullet", daily: "Günlük" };
  const goal = [Object.hasOwn(tempos, coach.tempo) ? tempos[coach.tempo] : "", Number.isInteger(coach.targetRating) ? "hedef " + coach.targetRating : "",
    Number.isInteger(coach.currentRating?.rating) ? "şu an " + coach.currentRating.rating
      + (validDate(coach.currentRating.date) ? " (" + dateLabel(coach.currentRating.date, true) + ")" : "") : "",
    Number.isInteger(coach.weeklyMinutes) ? "haftada " + coach.weeklyMinutes + " dk" : ""].filter(Boolean).join(" · ");
  $("coach-plan-meta").textContent = "Plan sürümü " + (Number.isInteger(coach.planVersion) ? coach.planVersion : "—")
    + (validDate(coach.planDate) ? " · " + dateLabel(coach.planDate) : "");
  const rows = [];
  if (typeof coach.note === "string") rows.push(element("p", "coach-note", coach.note));
  if (goal) rows.push(coachLine("Hedef", goal));
  if (typeof coach.reason === "string") rows.push(coachLine("Bu planın gerekçesi", coach.reason));
  if (typeof coach.estimate === "string") rows.push(coachLine("Tahmin", coach.estimate));
  if (typeof coach.nextStep === "string") rows.push(coachLine("Sonraki adım", coach.nextStep));
  const periods = (Array.isArray(coach.periods) ? coach.periods : []).filter((period) =>
    typeof period?.name === "string" && typeof period.goal === "string" && typeof period.criterion === "string"
    && validDate(period.from) && validDate(period.to));
  if (periods.length) {
    const list = element("ul", "coach-periods");
    periods.forEach((period) => {
      const item = element("li");
      item.append(element("b", "", period.name), element("small", "", dateLabel(period.from, true) + " – " + dateLabel(period.to)),
        element("span", "", period.goal), element("span", "coach-criterion", "Geçiş ölçütü · " + period.criterion));
      list.append(item);
    });
    rows.push(list);
  }
  $("coach-plan-body").replaceChildren(...rows);
}

function activeTab() {
  const hash = location.hash.slice(1);
  if (hash === "hatalar") return "antrenman";
  return ["genel", "maclar", "antrenman", "plan"].includes(hash) ? hash : "genel";
}

function showTab(scroll = false) {
  if (!data) return;
  const tab = activeTab();
  // The old puzzle anchor now lives in the Antrenman tab.
  if (location.hash === "#hatalar") history.replaceState(null, "", "#antrenman");
  all("[data-view]").forEach((section) => { section.hidden = section.id !== tab; });
  all("[data-tab]").forEach((link) => {
    if (link.dataset.tab === tab) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  featurePlayer.setVisible(tab === "genel");
  if (tab === "maclar") {
    if (pendingArchive) {
      const feature = pendingArchive;
      pendingArchive = null;
      lossReview = false;
      $("result-filter").value = "all";
      archiveId = feature.game.id;
      renderArchive({ step: feature.ply - 1, autoplay: false, message: "Kritik an. Oynat ile maçı buradan izle." });
    } else renderArchive();
  } else {
    archivePlayer.setVisible(false);
    if (tab === "plan") renderPlan();
    else drawRating();
  }
  window.dispatchEvent(new CustomEvent("coach:view", { detail: tab }));
  if (scroll) window.scrollTo(0, 0);
}

function prepare(snapshot) {
  setSnapshot(snapshot);
  window.dispatchEvent(new Event("coach:snapshot"));
  $("load-status").hidden = true;
  $("app").hidden = false;
  renderOverview();
  showTab();
}

$("feature-flip").addEventListener("click", () => featurePlayer.flip());
$("feature-reveal").addEventListener("click", () => {
  const feature = currentFeature();
  if (!feature) return;
  revealed = true;
  renderFeatureSide();
  featurePlayer.jump(feature.ply - 1);
});
$("feature-open").addEventListener("click", () => {
  pendingArchive = features[featureIndex] || { game: data.games[0], ply: 1 };
  if (location.hash === "#maclar") showTab(true);
  else location.hash = "maclar";
});
$("archive-flip").addEventListener("click", () => archivePlayer.flip());
$("result-filter").addEventListener("change", () => {
  lossReview = false;
  renderArchive();
});
$("loss-review").addEventListener("click", () => {
  const first = data?.games.find((game) => game.result === "loss");
  if (first) openLoss(first);
});
window.addEventListener("hashchange", () => showTab(true));
window.addEventListener("resize", () => { if (data && activeTab() === "genel") drawRating(); });
let selectedFile = false;
let refreshPending = false;
let lastRefresh = 0;

function sameReport(a, b) {
  return a?.username === b?.username
    && a?.coachUpdate?.updatedAt === b?.coachUpdate?.updatedAt
    && a?.coach?.updatedAt === b?.coach?.updatedAt
    && a?.games?.length === b?.games?.length
    && a?.games?.[0]?.id === b?.games?.[0]?.id;
}

async function refreshReport(quiet = false) {
  if (refreshPending || (quiet && (selectedFile || Date.now() - lastRefresh < 60000))) return;
  refreshPending = true;
  lastRefresh = Date.now();
  const feedback = $("refresh-note");
  if (!quiet) feedback.textContent = "Yerel rapor kontrol ediliyor…";
  try {
    const response = await fetch("data.json", { cache: "no-store" });
    if (!response.ok) {
      if (!quiet) feedback.textContent = "Yerel rapor bulunamadı. Rapor yükle ile bir JSON dosyası açabilirsin.";
      return;
    }
    const snapshot = await response.json();
    if (quiet && (!data || selectedFile || snapshot.username !== data.username)) return;
    if (!sameReport(data, snapshot)) {
      prepare(snapshot);
      selectedFile = false;
      if (!quiet) feedback.textContent = "Yeni rapor açıldı.";
    } else if (!quiet) feedback.textContent = "Açık olan rapor zaten güncel.";
  } catch {
    if (!quiet) feedback.textContent = "Rapor okunamadı. Biraz sonra yeniden dene.";
  } finally {
    refreshPending = false;
  }
}

$("copy-summary").addEventListener("click", async () => {
  if (!data) return;
  const text = [
    "Tamamlanmış rapid maçları: " + data.games.length,
    "Analiz dönemi: " + $("date-range").textContent,
    ...[...$("stats").children].filter((card) => card.querySelector(".stat-value").textContent !== "—")
      .map((card) => card.querySelector(".stat-label").textContent + ": " + card.querySelector(".stat-value").textContent),
    typeof data.coachUpdate?.text === "string" ? "Son özet: " + data.coachUpdate.text : "",
    (Number.isInteger(data.coach?.planVersion) ? "Plan sürümü " + data.coach.planVersion + ". " : "")
      + "Tamamlanan plan günleri: " + ([...new Set(planDone)].sort((a, b) => a - b).map((i) => i + 1).join(", ") || "yok"),
    "Bu verilere dayanarak önümüzdeki hafta için kısa bir çalışma planı yaz.",
  ].filter(Boolean).join("\n");
  try {
    await navigator.clipboard.writeText(text);
    $("summary-note").textContent = "Koçluk özeti panoya kopyalandı.";
  } catch {
    $("summary-note").textContent = "Panoya erişilemedi. İstatistikleri ekrandan seçip kopyalayabilirsin.";
  }
});

$("refresh-report").addEventListener("click", () => refreshReport());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshReport(true);
});
$("report-upload").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  selectedFile = true;
  try {
    prepare(JSON.parse(await file.text()));
    $("upload-message").textContent = "Rapor bu tarayıcıda açıldı.";
  } catch (error) {
    $("upload-message").textContent = error instanceof SyntaxError ? "Dosya geçerli JSON değil." : error.message;
  } finally {
    event.target.value = "";
  }
});

const archiveShown = () => Boolean(data) && archiveLoaded && archiveLoaded === archiveGame() && !$("archive-card").hidden;

window.chessCoach = {
  getData: () => data,
  // index is the game position on the board (where Deneme started while the user tries moves).
  getArchive: () => (archiveShown() ? { game: archiveLoaded, index: archivePlayer.state().index } : null),
  setArchiveStep: (step) => {
    if (!archiveShown() || !Number.isInteger(step) || step < 0 || step >= archiveLoaded.frames.length) return;
    archivePlayer.jump(step);
  },
  // For the engine panel: the position on the archive board, Deneme included.
  getArchivePosition: () => (archiveShown() && activeTab() === "maclar" ? archivePlayer.position() : null),
  setArchiveEngineMove: (uci, fen) => archivePlayer.setPreview(uci, fen),
};

async function start() {
  for (const path of ["data.json", "demo.json"]) {
    try {
      const response = await fetch(path);
      if (!response.ok) continue;
      const snapshot = await response.json();
      if (selectedFile) return;
      prepare(snapshot);
      return;
    } catch { /* Try the optional demo if no personal snapshot can be read. */ }
  }
  if (!data) $("load-status").textContent = "Başlamak için Rapor yükle seçeneğiyle bir analiz JSON’u seç.";
}
start();
