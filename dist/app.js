"use strict";

const $ = (id) => document.getElementById(id);
const all = (selector) => [...document.querySelectorAll(selector)];
const labelResult = { win: "Galibiyet", loss: "Mağlubiyet", draw: "Beraberlik" };
const pieceNames = { k: "şah", q: "vezir", r: "kale", b: "fil", n: "at", p: "piyon" };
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
let practiceIndex = 0;
let featureStep = 0;
let featureFlip = false;
let archiveId;
let archiveStep = 0;
let archiveFlip = false;
let pendingArchive = null;
let planDone = [];
let coach = null;
let coachSource = "";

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
  if (coach?.username && coach.username.toLowerCase() !== data.username.toLowerCase()) coach = null;
  features = (Array.isArray(data.featured) ? data.featured : []).flatMap((feature) => {
    const game = data.games.find((item) => item.id === feature?.gameId);
    if (!game || !Number.isInteger(feature.ply) || feature.ply <= 0 || feature.ply >= game.frames.length
        || typeof feature.title !== "string" || typeof feature.note !== "string"
        || typeof feature.best !== "string" || !validMove(feature.bestUci)) return [];
    return [{ ...feature, game }];
  });
  featureIndex = 0;
  featureStep = features.length ? features[0].ply - 1 : 0;
  featureFlip = features[0]?.game.color === "black";
  practiceIndex = 0;
  archiveId = data.games[0].id;
  archiveStep = 0;
  archiveFlip = data.games[0].color === "black";
  pendingArchive = null;
  $("result-filter").value = "all";
  choosePlan();
}

// ---------- study plan: coach.json first, then the report's plan, then the built-in week ----------
const cleanText = (value, max = 600) => typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

function readCoach(raw) {
  if (!raw || raw.schema !== 1 || !Array.isArray(raw.week?.days) || !raw.week.days.length || raw.week.days.length > 7) {
    throw new Error("Koçluk dosyası geçersiz. schema 1 ve 1–7 günlük week.days gerekli.");
  }
  const days = raw.week.days.map((day, index) => {
    if (!cleanText(day?.title)) throw new Error("Koçluk dosyasında " + (index + 1) + ". günün başlığı eksik.");
    return {
      title: cleanText(day.title, 120),
      details: cleanText(day.goal) || "",
      minutes: Number.isInteger(day.minutes) && day.minutes > 0 && day.minutes <= 600 ? day.minutes : null,
      resource: cleanText(day.resource, 200),
      tasks: Array.isArray(day.tasks) ? day.tasks.map((task) => cleanText(task, 300)).filter(Boolean).slice(0, 12) : [],
    };
  });
  return { ...raw, week: { ...raw.week, start: validDate(raw.week.start) ? raw.week.start : null, days } };
}

function choosePlan() {
  if (coach) dailyPlan = coach.week.days;
  else if (Array.isArray(data.plan) && data.plan.length === 7
    && data.plan.every((day) => typeof day?.title === "string" && typeof day?.details === "string")) {
    dailyPlan = data.plan.map((day) => ({ title: day.title, details: day.details, minutes: null, resource: null, tasks: [] }));
  } else dailyPlan = basePlan.map(([title, details]) => ({ title, details, minutes: 20, resource: null, tasks: [] }));
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey()) || "[]");
    // Older versions stored day numbers; tasks are stored as "day.task".
    planDone = Array.isArray(saved) ? saved.map(String).filter((key) => /^\d+(?:\.\d+)?$/.test(key)) : [];
  } catch { planDone = []; }
}

function storageKey() {
  return "chess-coach-plan:" + data.username.toLowerCase() + (coach?.week.start ? ":" + coach.week.start : "");
}

function dayDone(day, index) {
  return day.tasks.length ? day.tasks.every((_, task) => planDone.includes(index + "." + task)) : planDone.includes(String(index));
}

function applyCoach(raw, source) {
  const parsed = readCoach(raw);
  if (data && cleanText(parsed.username) && parsed.username.toLowerCase() !== data.username.toLowerCase()) {
    throw new Error("Koçluk dosyası " + parsed.username + " kullanıcısına ait, açık rapor " + data.username + ".");
  }
  coach = parsed;
  coachSource = source;
  if (!data) return;
  choosePlan();
  renderCoachAction();
  if (activeTab() === "plan") renderPlan();
}

async function loadCoach() {
  try {
    const response = await fetch("coach.json", { cache: "no-store" });
    if (!response.ok) return;
    applyCoach(await response.json(), "Yerel coach.json");
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof TypeError)) $("export-note").textContent = error.message;
  }
}

function weekMinutes() {
  const known = dailyPlan.filter((day) => day.minutes);
  return known.length === dailyPlan.length ? known.reduce((sum, day) => sum + day.minutes, 0) : null;
}

function renderCoachAction() {
  const total = weekMinutes();
  const focus = coach?.week.focus;
  $("action-meta").textContent = dailyPlan.length + " gün · " + (coach ? (total ? "Haftada " + total + " dakika" : "Kişisel plan") : "Günde 20 dakika");
  $("action-title").textContent = cleanText(focus?.title, 120) || cleanText(data.focus?.title, 120) || "Taş güvenliği çalış";
  $("action-text").textContent = cleanText(focus?.summary) || "Rakibin şah çekişlerini, alışlarını ve tehditlerini kontrol etmeyi kendi maçlarında çalış.";
}

function renderCoachProfile() {
  $("coach-profile").hidden = !coach;
  $("coach-log-box").hidden = !coach?.log?.length;
  $("plan-source").textContent = coach ? coachSource : (Array.isArray(data.plan) ? "Rapordaki plan" : "Yerleşik plan");
  const total = weekMinutes();
  $("plan-hero-text").textContent = coach
    ? (coach.week.start ? dateLabel(coach.week.start) + " haftası · " : "") + dailyPlan.length + " gün" + (total ? ", toplam " + total + " dakika." : ".")
    : "Bir hafta boyunca, günde 20 dakika.";
  if (!coach) return;
  const profile = coach.profile || {};
  $("coach-goal-title").textContent = cleanText(profile.goal, 160) || "Kişisel hedef";
  $("coach-goal-text").textContent = cleanText(profile.history) || "";
  const ratings = (Array.isArray(profile.ratings) ? profile.ratings : [])
    .filter((item) => Number.isInteger(item?.rating) && validDate(item.date)).sort((a, b) => a.date.localeCompare(b.date));
  const last = ratings.at(-1);
  const budget = profile.budget || {};
  const facts = [
    ["Şu anki puan", last ? last.rating + " · " + (cleanText(last.timeControl, 30) || "") + " · " + dateLabel(last.date, true) : null],
    ["Hedef", Number.isInteger(profile.targetRating) ? profile.targetRating + " · " + (cleanText(profile.timeControl, 30) || "") : null],
    ["Zaman bütçesi", Number.isInteger(budget.daysPerWeek) && Number.isInteger(budget.minutesPerDay)
      ? "Haftada " + budget.daysPerWeek + " gün × " + budget.minutesPerDay + " dk" + (cleanText(budget.notes, 120) ? " · " + budget.notes : "") : null],
    ["Kaynaklar", Array.isArray(profile.resources) && profile.resources.length
      ? profile.resources.map((item) => cleanText(item?.name, 80)).filter(Boolean).join(", ") : null],
  ].filter(([, value]) => value);
  $("coach-facts").replaceChildren(...facts.flatMap(([name, value]) => [element("dt", "", name), element("dd", "", value)]));
  const estimate = coach.estimate;
  $("coach-estimate").textContent = cleanText(estimate?.text)
    ? "Tahmin: " + estimate.text + (cleanText(estimate.range, 60) ? " (" + estimate.range + ")" : "") : "";
  const today = new Date().toISOString().slice(0, 10);
  const periods = Array.isArray(coach.periods) ? coach.periods.filter((item) => cleanText(item?.title)) : [];
  $("coach-period-list").replaceChildren(...periods.map((period) => {
    const current = period.status === "active" || (validDate(period.start) && validDate(period.end) && period.start <= today && today <= period.end);
    const item = element("li", "period" + (current ? " current" : "") + (period.status === "done" ? " done" : ""));
    const range = validDate(period.start) ? dateLabel(period.start, true) + (validDate(period.end) ? " – " + dateLabel(period.end, true) : "") : "";
    item.append(element("strong", "", period.title), element("small", "", [range, current ? "Şu anki dönem" : period.status === "done" ? "Tamamlandı" : ""].filter(Boolean).join(" · ")));
    if (cleanText(period.goal)) item.append(element("p", "", period.goal));
    const criteria = Array.isArray(period.exitCriteria) ? period.exitCriteria.map((c) => cleanText(c, 200)).filter(Boolean) : [];
    if (criteria.length) item.append(element("p", "period-exit", "Geçiş ölçütü: " + criteria.join("; ")));
    return item;
  }));
  $("coach-next").textContent = cleanText(coach.nextStep) ? "Sıradaki adım: " + coach.nextStep : "";
  const log = (Array.isArray(coach.log) ? coach.log : []).filter((entry) => validDate(entry?.date) && cleanText(entry.text))
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12);
  $("coach-log").replaceChildren(...log.map((entry) => {
    const item = element("li");
    item.append(element("small", "", dateLabel(entry.date, true) + (cleanText(entry.type, 20) ? " · " + entry.type : "")), element("span", "", entry.text));
    if (cleanText(entry.reason)) item.append(element("small", "", "Gerekçe: " + entry.reason));
    return item;
  }));
}

function exportProgress() {
  let puzzles = {};
  try { puzzles = JSON.parse(localStorage.getItem("chess-coach-puzzles:" + data.username.toLowerCase()) || "{}"); } catch { /* none */ }
  const report = {
    schema: 1,
    kind: "chess-coach-progress",
    username: data.username,
    exportedAt: new Date().toISOString(),
    weekStart: coach?.week.start || null,
    days: dailyPlan.map((day, index) => ({
      title: day.title,
      done: dayDone(day, index),
      tasks: day.tasks.map((task, number) => ({ text: task, done: planDone.includes(index + "." + number) })),
    })),
    puzzles,
  };
  const link = element("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
  link.download = "satranc-ilerleme-" + new Date().toISOString().slice(0, 10) + ".json";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  $("export-note").textContent = "İlerleme dosyası indirildi. Asistana vererek coach.json içindeki kayda eklemesini isteyebilirsin.";
}

function formatPly(ply, san) {
  return Math.ceil(ply / 2) + (ply % 2 ? "." : "…") + san;
}

function drawBoard(host, game, index, flip, marks = {}) {
  const position = game.frames[index];
  const rows = position[0].split("/").map((rank) => Array.from(rank).flatMap((ch) => Number(ch) ? Array(Number(ch)).fill(null) : [ch]));
  const cells = document.createDocumentFragment();
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const boardRow = flip ? 7 - row : row;
      const boardCol = flip ? 7 - col : col;
      const file = "abcdefgh"[boardCol];
      const rank = 8 - boardRow;
      const square = file + rank;
      const squareEl = element("div", "square" + ((row + col) % 2 ? " dark" : ""));
      squareEl.dataset.square = square;
      Object.entries(marks).forEach(([name, move]) => {
        if (validMove(move) && [move.slice(0, 2), move.slice(2, 4)].includes(square)) squareEl.classList.add(name);
      });
      const piece = rows[boardRow][boardCol];
      if (piece) {
        const isWhite = piece === piece.toUpperCase();
        const img = element("img");
        img.src = "assets/" + (isWhite ? "w" : "b") + piece.toLowerCase() + ".png";
        img.alt = (isWhite ? "Beyaz " : "Siyah ") + pieceNames[piece.toLowerCase()];
        img.draggable = false;
        squareEl.append(img);
      }
      if (row === 7) squareEl.append(element("span", "coord file", file));
      if (col === 0) squareEl.append(element("span", "coord rank", rank));
      cells.append(squareEl);
    }
  }
  const pieces = rows.flatMap((rank, row) => rank.flatMap((piece, col) => {
    if (!piece) return [];
    const color = piece === piece.toUpperCase() ? "Beyaz" : "Siyah";
    return color + " " + pieceNames[piece.toLowerCase()] + " " + "abcdefgh"[col] + (8 - row);
  }));
  host.setAttribute("aria-label", "Satranç tahtası. " + pieces.join(", "));
  host.replaceChildren(cells);
  host.coachPosition = { game, index, flip, marks };
  host.dispatchEvent(new CustomEvent("coach:board-drawn", { bubbles: true, detail: host.coachPosition }));
}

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
  renderCoachAction();
  renderFeatureOptions();
  renderFeature();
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
      featureIndex = idx;
      featureStep = feature.ply - 1;
      featureFlip = feature.game.color === "black";
      choices.forEach((choice, i) => choice.setAttribute("aria-pressed", String(i === idx)));
      renderFeature();
    });
    return btn;
  });
  $("feature-select").replaceChildren(...choices);
}

function renderFeature() {
  const feature = features[featureIndex];
  const game = feature?.game || data.games[0];
  const step = featureStep;
  const current = game.frames[step];
  const isCritical = !!feature && step === feature.ply - 1;
  const marks = isCritical ? { actual: current[2], best: feature.bestUci } : { last: game.frames[step - 1]?.[2] };
  drawBoard($("feature-board"), game, step, featureFlip, marks);
  $("feature-match").textContent = data.username + " · " + game.opponent;
  $("feature-meta").textContent = dateLabel(game.date, true) + " · " + sideLabel(game.color) + " · " + labelResult[game.result];
  $("feature-position").textContent = isCritical ? "Hamle öncesi · " + formatPly(feature.ply, current[1])
    : (step ? formatPly(step, game.frames[step - 1][1]) + " sonrası" : "Başlangıç konumu");
  $("feature-prev").disabled = step === 0;
  $("feature-next").disabled = step === game.frames.length - 1;
  $("played").textContent = feature ? formatPly(feature.ply, game.frames[feature.ply - 1][1]) : "—";
  $("best").textContent = feature ? formatPly(feature.ply, feature.best) : "—";
  $("feature-note").textContent = feature?.note || "Bu raporda açıklamalı kritik pozisyon yok.";
  setLink($("chess-link"), dataLink(game.link));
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

function enterGame(game, step = 0) {
  archiveId = game.id;
  archiveStep = step;
  archiveFlip = game.color === "black";
  renderArchive();
}

function renderArchive() {
  const filter = $("result-filter").value;
  const games = data.games.filter((item) => filter === "all" || item.result === filter);
  if (!games.length) {
    $("game-list").replaceChildren(element("p", "empty-message", "Bu sonuçla biten maç yok."));
    $("archive-position").closest(".archive-board").hidden = true;
    window.dispatchEvent(new Event("coach:archive-position"));
    return;
  }
  $("archive-position").closest(".archive-board").hidden = false;
  if (!games.some((game) => game.id === archiveId)) {
    archiveId = games[0].id;
    archiveStep = 0;
    archiveFlip = games[0].color === "black";
  }
  const rows = games.map((game) => {
    const btn = element("button", "game-row");
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(game.id === archiveId));
    const summary = element("span");
    summary.append(element("b", "", game.opponent), element("small", "", dateLabel(game.date, true) + " · " + sideLabel(game.color)));
    btn.append(summary, element("span", "result-pill " + game.result, labelResult[game.result]));
    btn.addEventListener("click", () => {
      enterGame(game);
      [...$("game-list").children].find((row) => row.getAttribute("aria-pressed") === "true")?.focus({ preventScroll: true });
    });
    return btn;
  });
  $("game-list").replaceChildren(...rows);
  const game = archiveGame();
  $("archive-match").textContent = data.username + " · " + game.opponent;
  $("archive-meta").textContent = [dateLabel(game.date, true), game.opening, labelResult[game.result]].filter(Boolean).join(" · ");
  setLink($("archive-link"), dataLink(game.link));
  const moveControls = game.frames.slice(0, -1).map((frame, index) => {
    const btn = element("button", frame[3] === "blunder" ? "blunder" : "", formatPly(index + 1, frame[1]));
    btn.type = "button";
    btn.addEventListener("click", () => {
      archiveStep = index + 1;
      renderArchivePosition();
    });
    return btn;
  });
  $("move-list").replaceChildren(...moveControls);
  renderArchivePosition();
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

function renderArchivePosition() {
  const game = archiveGame();
  const last = game.frames[archiveStep - 1];
  drawBoard($("archive-position"), game, archiveStep, archiveFlip, { last: last?.[2] });
  $("archive-current").textContent = last ? formatPly(archiveStep, last[1]) + " sonrası" : "Başlangıç konumu";
  $("archive-prev").disabled = archiveStep === 0;
  $("archive-next").disabled = archiveStep === game.frames.length - 1;
  $("evaluation").textContent = evaluationLabel(game.frames[archiveStep]);
  window.dispatchEvent(new Event("coach:archive-position"));
  [...$("move-list").children].forEach((btn, idx) => {
    const active = idx + 1 === archiveStep;
    btn.classList.toggle("current", active);
    btn.setAttribute("aria-pressed", String(active));
    if (active) {
      const host = $("move-list");
      if (btn.offsetTop >= host.offsetTop + host.scrollTop + host.clientHeight || btn.offsetTop < host.offsetTop + host.scrollTop) {
        host.scrollTop = Math.max(0, btn.offsetTop - host.offsetTop - 5);
      }
    }
  });
}

function renderPlanProgress() {
  const done = dailyPlan.filter(dayDone).length;
  $("plan-count").textContent = done + " / " + dailyPlan.length + " gün";
  $("plan-progress").style.width = (done / dailyPlan.length * 100) + "%";
}

function planCheck(key, label) {
  const check = element("input");
  check.type = "checkbox";
  check.checked = planDone.includes(key);
  if (label) check.setAttribute("aria-label", label);
  check.addEventListener("change", () => {
    planDone = check.checked ? [...new Set([...planDone, key])] : planDone.filter((value) => value !== key);
    try { localStorage.setItem(storageKey(), JSON.stringify(planDone)); } catch { /* The checklist still works for this session. */ }
    renderPlanProgress();
  });
  return check;
}

function renderPlan() {
  renderCoachProfile();
  const days = dailyPlan.map((day, index) => {
    const heading = (index + 1) + ". gün · " + day.title + (day.minutes ? " · " + day.minutes + " dk" : "");
    if (!day.tasks.length) {
      const row = element("label", "day");
      const note = element("span");
      note.append(element("strong", "", heading), element("small", "", day.details));
      if (day.resource) note.append(element("small", "day-resource", "Kaynak: " + day.resource));
      row.append(planCheck(String(index)), note);
      return row;
    }
    const row = element("div", "day day-tasks");
    const note = element("div");
    note.append(element("strong", "", heading));
    if (day.details) note.append(element("small", "", "Amaç: " + day.details));
    if (day.resource) note.append(element("small", "day-resource", "Kaynak: " + day.resource));
    const list = element("ul", "task-list");
    day.tasks.forEach((task, number) => {
      const item = element("li");
      const label = element("label");
      label.append(planCheck(index + "." + number), element("span", "", task));
      item.append(label);
      list.append(item);
    });
    note.append(list);
    row.append(element("span", "day-index", String(index + 1)), note);
    return row;
  });
  $("plan-days").replaceChildren(...days);
  renderPlanProgress();
  $("puzzle-summary").textContent = Number.isFinite(data.puzzleBest)
    ? "Chess.com API bulmaca istatistiğinde kayıtlı en yüksek puan " + data.puzzleBest
      + ". Tahta alıştırmaları kendi maçlarından seçildi."
    : "Tahta alıştırmaları rapordaki maçlardan seçildi. Tamamladığın günler bu tarayıcıda saklanır.";
  renderPractice();
}

function renderPractice(revealed = false) {
  const feature = features[practiceIndex];
  $("practice-reveal").disabled = !feature;
  $("practice-next").disabled = features.length < 2;
  $("practice-board").parentElement.hidden = !feature;
  $("practice-solution").hidden = !feature || !revealed;
  $("practice-reveal").setAttribute("aria-expanded", String(!!feature && revealed));
  $("practice-reveal").textContent = revealed ? "Çözümü gizle" : "Çözümü göster";
  if (!feature) {
    $("practice-timing").textContent = "Bu raporda alıştırmaya dönüştürülmüş pozisyon yok.";
    return;
  }
  $("practice-timing").textContent = Math.ceil(feature.ply / 2) + ". hamle · " + sideLabel(feature.game.color)
    + " oynar · " + (practiceIndex + 1) + " / " + features.length;
  drawBoard($("practice-board"), feature.game, feature.ply - 1, feature.game.color === "black", revealed ? { best: feature.bestUci } : {});
  $("practice-solution").textContent = formatPly(feature.ply, feature.best) + " · " + feature.note;
}

function activeTab() {
  const hash = location.hash.slice(1);
  if (hash === "hatalar") return "bulmaca";
  return ["genel", "maclar", "bulmaca", "plan"].includes(hash) ? hash : "genel";
}

function showTab(scroll = false) {
  if (!data) return;
  const tab = activeTab();
  all("[data-view]").forEach((section) => { section.hidden = section.id !== tab; });
  all("[data-tab]").forEach((link) => {
    if (link.dataset.tab === tab) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  if (tab === "maclar") {
    if (pendingArchive) {
      const feature = pendingArchive;
      pendingArchive = null;
      $("result-filter").value = "all";
      enterGame(feature.game, feature.ply - 1);
    } else renderArchive();
  } else if (tab === "plan") renderPlan();
  else if (tab === "genel") drawRating();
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

$("feature-prev").addEventListener("click", () => { featureStep--; renderFeature(); });
$("feature-next").addEventListener("click", () => { featureStep++; renderFeature(); });
$("feature-flip").addEventListener("click", () => { featureFlip = !featureFlip; renderFeature(); });
$("feature-open").addEventListener("click", () => {
  pendingArchive = features[featureIndex] || { game: data.games[0], ply: 1 };
  location.hash = "maclar";
});
$("archive-prev").addEventListener("click", () => { archiveStep--; renderArchivePosition(); });
$("archive-next").addEventListener("click", () => { archiveStep++; renderArchivePosition(); });
$("archive-flip").addEventListener("click", () => { archiveFlip = !archiveFlip; renderArchivePosition(); });
$("result-filter").addEventListener("change", renderArchive);
$("practice-next").addEventListener("click", () => { practiceIndex = (practiceIndex + 1) % features.length; renderPractice(); });
$("practice-reveal").addEventListener("click", () => renderPractice($("practice-solution").hidden));
window.addEventListener("hashchange", () => showTab(true));
window.addEventListener("resize", () => { if (data && activeTab() === "genel") drawRating(); });
let selectedFile = false;
let refreshPending = false;
let lastRefresh = 0;

function sameReport(a, b) {
  return a?.username === b?.username
    && a?.coachUpdate?.updatedAt === b?.coachUpdate?.updatedAt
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
      await loadCoach();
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
$("export-progress").addEventListener("click", () => { if (data) exportProgress(); });
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshReport(true);
});
$("report-upload").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (parsed?.schema === 1 && parsed.week) {
      applyCoach(parsed, "Yüklenen " + file.name);
      $("upload-message").textContent = "Koçluk planı bu tarayıcıda açıldı.";
    } else {
      selectedFile = true;
      prepare(parsed);
      $("upload-message").textContent = "Rapor bu tarayıcıda açıldı.";
    }
  } catch (error) {
    $("upload-message").textContent = error instanceof SyntaxError ? "Dosya geçerli JSON değil." : error.message;
  } finally {
    event.target.value = "";
  }
});

window.chessCoach = {
  getData: () => data,
  drawBoard,
  getArchive: () => {
    const game = data && archiveGame();
    return game && !$("archive-position").closest(".archive-board").hidden ? { game, index: archiveStep } : null;
  },
};

async function start() {
  for (const path of ["data.json", "demo.json"]) {
    try {
      const response = await fetch(path);
      if (!response.ok) continue;
      const snapshot = await response.json();
      if (selectedFile) return;
      prepare(snapshot);
      await loadCoach();
      return;
    } catch { /* Try the optional demo if no personal snapshot can be read. */ }
  }
  if (!data) $("load-status").textContent = "Başlamak için Rapor yükle seçeneğiyle bir analiz JSON’u seç.";
}
start();
