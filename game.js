const canvas = document.querySelector('#drawing');
const ctx = canvas.getContext('2d');
const prompt = document.querySelector('#prompt');
const promptLabel = document.querySelector('#prompt-label');
const hint = document.querySelector('#hint');
const paperIdle = document.querySelector('#paper-idle');
const roomTools = document.querySelector('#room-tools');
const result = document.querySelector('#result');
const feedback = document.querySelector('#feedback');
const absenceNotice = document.querySelector('#absence-notice');
const undo = document.querySelector('#undo');
const redo = document.querySelector('#redo');
const clear = document.querySelector('#clear');
const touchScroll = document.querySelector('#touch-scroll');
const next = document.querySelector('#next');
const nextSettings = document.querySelector('#next-settings');
const lobbyModes = document.querySelector('#lobby-modes');
const lobbyChoices = [...lobbyModes.querySelectorAll('[data-lobby-mode]')];
const lobbyStatus = document.querySelector('#lobby-status');
const end = document.querySelector('#end-match');
const rotations = document.querySelector('#rotations');
const strategy = document.querySelector('#end-strategy');
const gameMode = document.querySelector('#game-mode');
const gamePreset = document.querySelector('#game-preset');
const presetOptions = document.querySelector('#custom-preset-options');
const presetName = document.querySelector('#custom-preset-name');
const savePreset = document.querySelector('#save-custom-preset');
const deletePreset = document.querySelector('#delete-custom-preset');
const presetStatus = document.querySelector('#custom-preset-status');
const turnSounds = document.querySelector('#turn-sounds');
const autoNext = document.querySelector('#auto-next');
const autoNextControls = document.querySelector('#auto-next-controls');
const autoNextCountdown = document.querySelector('#auto-next-countdown');
const pauseNext = document.querySelector('#pause-next');
const darkTheme = document.querySelector('#dark-theme');
const earlyOutline = document.querySelector('#early-outline');
const strategyOption = document.querySelector('#strategy-option');
const limitedOption = document.querySelector('#limited-option');
const spectatorOption = document.querySelector('#spectator-option');
const hostSpectates = document.querySelector('#host-spectates');
const categoryOnlyOption = document.querySelector('#category-only-option');
const categoryOnly = document.querySelector('#only-category');
const postGamePrompt = document.querySelector('#post-game-prompt');
const undercoverOption = document.querySelector('#undercover-option');
const relaySeedOption = document.querySelector('#relay-seed-option');
const playerSeeds = document.querySelector('#player-seeds');
const relayTransfers = document.querySelector('#relay-transfers');
const relayLengthOption = document.querySelector('#relay-length-option');
const randomSeedButton = document.querySelector('#relay-random-seed');
const activitySkip = document.querySelector('#activity-skip');
const drawingPanel = canvas.closest('.board');
const undercoverRounds = document.querySelector('#undercover-rounds');
const target = document.querySelector('#target-score');
const fixedOption = document.querySelector('#fixed-option');
const targetOption = document.querySelector('#target-option');
const theme = document.querySelector('#theme');
const secondaryTheme = document.querySelector('#secondary-theme');
const secondaryThemeOption = document.querySelector('#secondary-theme-option');
const questionHint = document.querySelector('#question-hint');
const limited = document.querySelector('#limited');
const limitedStrokes = document.querySelector('#limited-strokes');
const limitedAuction = document.querySelector('#limited-auction');
const auctionOption = document.querySelector('#auction-option');
const bidForm = document.querySelector('#bid-form');
const bidAmount = document.querySelector('#bid-amount');
const bidSubmit = document.querySelector('#submit-bid');
const bidPass = document.querySelector('#pass-bid');
const bidResult = document.querySelector('#bid-result');
const limitedStrokesOption = document.querySelector('#limited-strokes-option');
const finishStroke = document.querySelector('#finish-stroke');
const completeDrawing = document.querySelector('#complete-drawing');
const sendFirstFrame = document.querySelector('#send-first-frame');
const strokeBudget = document.querySelector('#stroke-budget');
const brushes = document.querySelector('#brushes');
const ranking = document.querySelector('#ranking');
const rankingSummary = document.querySelector('#ranking-summary');
const rankingRule = document.querySelector('#ranking-rule');
const matchReportActions = document.querySelector('#match-report-actions');
const matchReportStatus = document.querySelector('#match-report-status');
const saveMatchReport = document.querySelector('#save-match-report');
const skip = document.querySelector('#skip-round');
const changePrompt = document.querySelector('#change-prompt');
const focusCanvas = document.querySelector('#focus-canvas');
const gameSurface = document.querySelector('.game');
const clock = document.querySelector('#draw-clock');
const clockPanel = clock.parentElement;
const phaseClockLabels = { relay_seed: '起手词剩余', relay_draw: '本棒作画剩余', relay_text: '本棒猜词剩余',
  undercover_draw: '补画剩余', undercover_discuss: '讨论剩余', undercover_vote: '密投剩余', undercover_guess: '反猜剩余' };
const clockLabel = document.querySelector('#clock-label');
const roundStatus = document.querySelector('#round-status');
const gameError = document.querySelector('#game-error');
const roomGuesses = document.querySelector('#room-guesses');
const durationInput = document.querySelector('#round-duration');
const guessSecondsInput = document.querySelector('#guess-seconds');
const guessSecondsOption = document.querySelector('#guess-seconds-option');
const guessAttemptsInput = document.querySelector('#guess-attempts');
const guessAttemptsOption = document.querySelector('#guess-attempts-option');
const autoSealOption = document.querySelector('#auto-seal-option');
const autoSealAgent = document.querySelector('#auto-seal-agent');
const form = document.querySelector('#human-guess-form');
const guessLabel = document.querySelector('#human-guess-label');
const guessInput = document.querySelector('#human-guess');
const guessFeedback = document.querySelector('#guess-feedback');
const submit = document.querySelector('#submit-human-guess');
const activityForm = document.querySelector('#activity-form');
const activityLabel = document.querySelector('#activity-label');
const activityText = document.querySelector('#activity-text');
const activityVote = document.querySelector('#activity-vote');
const activitySubmit = document.querySelector('#activity-submit');
const activityLog = document.querySelector('#activity-log');
const replay = document.querySelector('#relay-replay');
const relaySteps = document.querySelector('#relay-steps');
const openRelayReplay = document.querySelector('#open-relay-replay');
const shareRelayReplay = document.querySelector('#share-relay-replay');
const relayReplayDialog = document.querySelector('#relay-replay-dialog');
const relayReplayTitle = document.querySelector('#relay-replay-title');
const relayReplayStatus = document.querySelector('#relay-replay-status');
const relayReplayChains = document.querySelector('#relay-replay-chains');
const relayReplayToChat = document.querySelector('#relay-replay-to-chat');
const relayVoteRequests = new Set();
const openClassicReplay = document.querySelector('#open-classic-replay');
const classicReplay = document.querySelector('#classic-replay');
const classicReplayTitle = document.querySelector('#classic-replay-title');
const classicReplayStatus = document.querySelector('#classic-replay-status');
const retryClassicReplay = document.querySelector('#retry-classic-replay');
const classicReplayContent = document.querySelector('#classic-replay-content');
const classicReplayPicture = document.querySelector('#classic-replay-picture');
const replayFramePicker = document.querySelector('#replay-frame-picker');
const viewedClassicFrames = new Map();
let viewedClassicRound;
let classicReplayRequest = 0;
const classicReplayCaption = document.querySelector('#classic-replay-caption');
const classicReplayScoring = document.querySelector('#classic-replay-scoring');
const classicReplayGuesses = document.querySelector('#classic-replay-guesses');
const replayToChat = document.querySelector('#replay-to-chat');
const saveReplayPicture = document.querySelector('#save-replay-picture');
const saveReplayReport = document.querySelector('#save-replay-report');
const drawingHistory = document.querySelector('#drawing-history');
const historyPasses = document.querySelector('#drawing-history-passes');
const historyShared = document.querySelector('#drawing-history-shared');
const historyWithContext = document.querySelector('#drawing-history-context');
const historyHome = document.querySelector('#drawing-history-home');
const historyOverlay = document.querySelector('#drawing-history-overlay');
const historyOverlayLabel = document.querySelector('#drawing-history-overlay-label');
const jumpUndercoverHistory = document.querySelector('#jump-undercover-history');
const historyNote = document.querySelector('#drawing-history-note');
const historyCanvas = document.querySelector('#drawing-history-preview');
const boardPanel = canvas.closest('.board');
const historyContext = historyCanvas.getContext('2d');
const undercoverReplay = document.querySelector('#undercover-replay-dialog');
const undercoverReplayTitle = document.querySelector('#undercover-replay-title');
const undercoverReplayNote = document.querySelector('#undercover-replay-note');
const undercoverReplayContent = document.querySelector('#undercover-replay-content');
const undercoverReplayTurn = document.querySelector('#undercover-replay-turn');
const undercoverReplayStack = document.querySelector('#undercover-replay-stack');
const undercoverReplayCanvas = document.querySelector('#undercover-replay-picture');
const undercoverReplayVotes = document.querySelector('#undercover-replay-votes');
const undercoverReplayToChat = document.querySelector('#undercover-replay-to-chat');
const saveUndercoverPicture = document.querySelector('#save-undercover-picture');
const undercoverReplayContext = undercoverReplayCanvas.getContext('2d');

const { defaultSeconds, minSeconds, maxSeconds, defaultLimitedStrokes, maxLimitedPoints, relayTransferOptions,
  inkQuietMs, sampleDelayMs, brush, guessGraceMs, minGuessSeconds, maxGuessSeconds, guessPoints, classicEndings: endings, undercoverOutcomes } = globalThis.doodleRoundSettings;
const maxGuessAttempts = guessPoints.length;
const strokes = [];
const inkDraftKey = 'doodle.inkDraft';
const inkDraftWriteMs = 250;
const setupKey = 'doodle.lastSetup';
const turnSoundsKey = 'doodle.turnSounds';
const autoNextKey = 'doodle.autoNext';
const autoNextDelayMs = 8_000;
const darkThemeKey = 'doodle.darkTheme';
const customPresetsKey = 'doodle.customSetups';
const customPresets = new Map();
const maxCustomPresets = 8;
const earlyOutlineKey = 'doodle.earlyOutline';
const minimumByMode = { classic: 2, relay: 3, undercover: 4 };
const modeInstructions = {
  classic: '按入房顺序轮流作画。',
  relay: '每条链交替作画和猜词。',
  undercover: '共享画布补画两圈，然后讨论和密投。',
};
const fastSetups = {
  warmup: { mode: 'classic', theme: 'mixed', seconds: 45, guessSeconds: 30 },
  scenes: { mode: 'classic', theme: 'scenes', bookName: '场景挑战', seconds: 90, guessSeconds: 60 },
  actions: { mode: 'classic', theme: 'actions', bookName: '生活动作', seconds: 60, guessSeconds: 45 },
  professions: { mode: 'classic', theme: 'professions', bookName: '职业现场', seconds: 75, guessSeconds: 45 },
  seasons: { mode: 'classic', theme: 'seasons', bookName: '四季节庆', seconds: 75, guessSeconds: 45 },
  partners: { mode: 'classic', theme: 'partners', bookName: '双人互动', seconds: 75, guessSeconds: 45 },
  'small-things': { mode: 'classic', theme: 'small-things', bookName: '身边小物', seconds: 45, guessSeconds: 30 },
  relay: { mode: 'relay', theme: 'mixed', seconds: defaultSeconds },
  'odd-relay': { mode: 'relay', theme: 'odd-relay', bookName: '荒诞接龙', seconds: defaultSeconds },
  undercover: { mode: 'undercover', theme: 'mixed', seconds: defaultSeconds },
};
let pointer = null;
let tapVertex = null;
let currentStroke = null;
let brushInk = 'ink';
let brushWidth = 'fine';
let status = null;
let board = null;
let changingRound = false;
let autoNextRound;
let autoNextAt;
let autoNextTimer;
let configuredMatch = null;
let rememberedTheme;
let rememberedSecondary;
let savedSetups = {};
let historyRoundId = null;
let drawingTurns = [];
let historyReview = false;
let historyTurn = null;
let relayReplayRetryAt = 0;
let archivedUndercover = null;
let turnAudio;
let clockTimer;
let clockAt;
let inkDraftTimer;

ctx.lineCap = ctx.lineJoin = 'round';
historyContext.lineCap = historyContext.lineJoin = 'round';
undercoverReplayContext.lineCap = undercoverReplayContext.lineJoin = 'round';
durationInput.min = minSeconds;
durationInput.max = maxSeconds;
durationInput.value = defaultSeconds;
guessSecondsInput.min = minGuessSeconds;
guessSecondsInput.max = maxGuessSeconds;
guessSecondsInput.value = guessGraceMs / 1000;
guessAttemptsInput.append(...guessPoints.map((_, index) => new Option((index + 1) + ' 次', index + 1)));
guessAttemptsInput.value = maxGuessAttempts;
secondaryTheme.append(...[...theme.options].map(option => option.cloneNode(true)));
restoreSetup();
restoreCustomPresets();
try {
  turnSounds.checked = localStorage.getItem(turnSoundsKey) === 'on';
  autoNext.checked = localStorage.getItem(autoNextKey) === 'on';
  darkTheme.checked = localStorage.getItem(darkThemeKey) === 'on';
  earlyOutline.checked = localStorage.getItem(earlyOutlineKey) !== 'off';
} catch {
  // Sound can still be chosen for this visit.
}
turnSounds.closest('label').hidden = typeof AudioContext !== 'function';
function applyTheme() {
  if (darkTheme.checked) document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
}
applyTheme();
darkTheme.addEventListener('change', () => {
  applyTheme();
  try {
    localStorage.setItem(darkThemeKey, darkTheme.checked ? 'on' : 'off');
  } catch {
    // The appearance can still be changed for this visit.
  }
});

earlyOutline.addEventListener('change', () => {
  try {
    localStorage.setItem(earlyOutlineKey, earlyOutline.checked ? 'on' : 'off');
  } catch {
    // The current visit can still use the chosen timing.
  }
});

function prepareTurnAudio() {
  if (!turnSounds.checked || typeof AudioContext !== 'function') return;
  try {
    turnAudio ??= new AudioContext();
    if (turnAudio.state === 'suspended') void turnAudio.resume().catch(() => {});
  } catch {
    // Game controls remain usable while audio is unavailable.
  }
}

turnSounds.addEventListener('change', () => {
  try {
    localStorage.setItem(turnSoundsKey, turnSounds.checked ? 'on' : 'off');
  } catch {
    // Sound can still be chosen for this visit.
  }
  prepareTurnAudio();
});
document.addEventListener('pointerdown', prepareTurnAudio, { capture: true, passive: true });
document.addEventListener('keydown', prepareTurnAudio, { capture: true });

function playTurnCue(round, drawing) {
  if (!turnSounds.checked || turnAudio?.state !== 'running' || !round || !board) return;
  const task = round.mode === 'classic' ? (drawing ? 'draw' : canGuess() ? 'guess' : null) : round.task?.taskId;
  if (!task || board.soundedTask === task) return;
  board.soundedTask = task;
  const start = turnAudio.currentTime;
  for (const [index, frequency] of [554, 740].entries()) {
    const time = start + index * .08;
    const tone = turnAudio.createOscillator();
    const volume = turnAudio.createGain();
    tone.frequency.value = frequency;
    volume.gain.setValueAtTime(.04, time);
    volume.gain.exponentialRampToValueAtTime(.001, time + .08);
    tone.connect(volume);
    volume.connect(turnAudio.destination);
    tone.start(time);
    tone.stop(time + .09);
  }
}

function applySetup(saved) {
  if ([...gameMode.options].some(option => option.value === saved.mode)) gameMode.value = saved.mode;
  if ([...strategy.options].some(option => option.value === saved.strategy)) strategy.value = saved.strategy;
  if (Number.isInteger(saved.guessSeconds) && saved.guessSeconds >= minGuessSeconds && saved.guessSeconds <= maxGuessSeconds) guessSecondsInput.value = saved.guessSeconds;
  if (Number.isFinite(saved.durationSeconds)) durationInput.value = Math.max(minSeconds, Math.min(maxSeconds, saved.durationSeconds));
  if (Number.isInteger(saved.rotations) && saved.rotations >= 1 && saved.rotations <= 20) rotations.value = saved.rotations;
  if (Number.isInteger(saved.target) && saved.target >= 1 && saved.target <= 999) target.value = saved.target;
  if (Number.isInteger(saved.modeRounds) && saved.modeRounds >= 1 && saved.modeRounds <= 12) undercoverRounds.value = saved.modeRounds;
  if (typeof saved.limited === 'boolean') limited.checked = saved.limited;
  postGamePrompt.checked = saved.postGamePrompt ?? saved.mode === 'relay';
  if (saved.mode === 'classic') {
    guessAttemptsInput.value = guessPoints[saved.guessAttempts - 1] ? saved.guessAttempts : maxGuessAttempts;
    hostSpectates.checked = saved.hostSpectates === true;
    autoSealAgent.checked = saved.autoSealAgent === true;
    categoryOnly.checked = saved.onlyCategory === true;
    limitedAuction.checked = saved.limitedAuction === true;
    limitedStrokes.value = [...limitedStrokes.options].some(option => Number(option.value) === saved.limitedStrokes)
      ? saved.limitedStrokes : defaultLimitedStrokes;
    const alternate = saved.secondaryTheme ?? '';
    const available = [...secondaryTheme.options].some(option => option.value === alternate);
    secondaryTheme.value = available ? alternate : '';
    rememberedSecondary = available ? undefined : alternate;
  }
  if (saved.mode === 'relay') {
    playerSeeds.checked = saved.playerSeeds === true;
    relayTransfers.value = relayTransferOptions.includes(saved.relayTransfers) ? saved.relayTransfers : relayTransferOptions[0];
  }
  if (typeof saved.theme === 'string') {
    const available = [...theme.options].some(option => option.value === saved.theme);
    theme.value = available ? saved.theme : 'mixed';
    rememberedTheme = available ? undefined : saved.theme;
  }
}

function restoreSetup() {
  try {
    const saved = JSON.parse(localStorage.getItem(setupKey));
    if (!saved) return;
    for (const mode of Object.keys(minimumByMode)) {
      const modeSetup = saved.byMode?.[mode];
      if (modeSetup?.mode === mode) savedSetups[mode] = modeSetup;
    }
    if (Object.hasOwn(minimumByMode, saved.mode)) {
      const { byMode, ...latest } = saved;
      savedSetups[saved.mode] = latest;
    }
    applySetup(saved);
  } catch {
    // Browser storage may be disabled.
  }
}

function rememberSetup(settings) {
  savedSetups[settings.mode] = settings;
  try {
    localStorage.setItem(setupKey, JSON.stringify({ ...settings, byMode: savedSetups }));
  } catch {
    // The last settings can still be used until this page is closed.
  }
}

function restoreCustomPresets() {
  try {
    const saved = JSON.parse(localStorage.getItem(customPresetsKey));
    if (!Array.isArray(saved)) return;
    for (const entry of saved.slice(0, maxCustomPresets)) {
      if (typeof entry?.name === 'string' && entry.name.length > 0 && entry.name.length <= 24
        && Object.hasOwn(minimumByMode, entry.settings?.mode)) customPresets.set(entry.name, entry.settings);
    }
    renderPresetOptions();
  } catch {
    // The game can start without saved presets.
  }
}

function renderPresetOptions(name) {
  presetOptions.replaceChildren(...[...customPresets.keys()].map(title => new Option(title, 'saved:' + title)));
  presetOptions.hidden = customPresets.size === 0;
  gamePreset.value = customPresets.has(name) ? 'saved:' + name : '';
  deletePreset.disabled = gamePreset.disabled || !gamePreset.value.startsWith('saved:');
}

function storeCustomPresets(message) {
  try {
    const entries = [...customPresets].map(([name, settings]) => ({ name, settings }));
    localStorage.setItem(customPresetsKey, JSON.stringify(entries));
    writeText(presetStatus, message);
  } catch {
    writeText(presetStatus, '设置已在当前页面更新。浏览器未能写入本地存储。');
  }
}

function durationSeconds() {
  const value = durationInput.valueAsNumber;
  return Number.isFinite(value) ? Math.max(minSeconds, Math.min(maxSeconds, Math.round(value))) : defaultSeconds;
}

function canOpenGame() {
  const watching = gameMode.value === 'classic' && hostSpectates.checked;
  const eligible = status?.players.filter(player => !watching || player.kind === 'agent').length ?? 0;
  return Boolean(status?.canStart && (status.match?.state === 'playing' || eligible >= minimumByMode[gameMode.value]));
}

function writeText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

function isDrawingTask(task) {
  return task?.state === 'relay_draw' || task?.state === 'undercover_draw';
}

function canDraw() {
  const round = status?.round;
  if (round && round.mode !== 'classic') return isDrawingTask(round.task) && !changingRound
    && !board?.activityBusy && !board?.activitySubmitted && Date.now() < round.deadline;
  return round?.artistKind === 'human' && !changingRound && !board?.completingDrawing
    && (round.state === 'preparing' || (round.state === 'playing' && Date.now() < round.deadline));
}

function canGuess() {
  const round = status?.round;
  if (round?.artistKind !== 'agent' || !strokes.length || changingRound || !currentGuess()?.nextAttempt) return false;
  if (round.state === 'playing') return Date.now() < round.deadline;
  return round.state === 'sealing' && (!round.guessDeadline || Date.now() < round.guessDeadline);
}

function currentGuess() {
  const fromStatus = status?.round?.yourGuess;
  const fromReply = board?.guessProgress;
  if (!fromReply || fromStatus?.remainingAttempts < fromReply.remainingAttempts) return fromStatus;
  return fromReply;
}

function paint(stroke, context = ctx, tint) {
  const [first, ...rest] = stroke.points;
  context.strokeStyle = context.fillStyle = tint ?? brush.colors[stroke.color];
  context.lineWidth = stroke.width;
  context.beginPath();
  if (!rest.length) {
    context.arc(first.x, first.y, context.lineWidth / 2, 0, 2 * Math.PI);
    context.fill();
    return;
  }
  context.moveTo(first.x, first.y);
  for (const { x, y } of rest) context.lineTo(x, y);
  context.stroke();
}

const inkStroke = points => ({ points, color: 'ink', width: brush.widths.fine });

function fromCoordinates(stroke) {
  if (Array.isArray(stroke)) return inkStroke(stroke.map(([x, y]) => ({ x, y })));
  return { ...inkStroke(stroke.points.map(([x, y]) => ({ x, y }))), color: stroke.color ?? 'ink',
    width: stroke.width ?? brush.widths.fine };
}

function encodeStroke(stroke, maxPoints = Infinity) {
  const sampled = stroke.points.length <= maxPoints ? stroke.points
    : Array.from({ length: maxPoints }, (_, index) =>
      stroke.points[Math.round(index * (stroke.points.length - 1) / (maxPoints - 1))]);
  const points = coordinates(sampled);
  return stroke.color === 'ink' && stroke.width === brush.widths.fine
    ? points : { points, color: stroke.color, width: stroke.width };
}

for (const button of brushes.querySelectorAll('[data-ink]')) {
  button.style.setProperty('--brush-swatch', brush.colors[button.dataset.ink]);
}

brushes.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || brushes.hidden || !canDraw()) return;
  if (button.dataset.ink) brushInk = button.dataset.ink;
  if (button.dataset.width) brushWidth = button.dataset.width;
  for (const item of brushes.querySelectorAll('button')) {
    item.setAttribute('aria-pressed', String(item.dataset.ink === brushInk || item.dataset.width === brushWidth));
  }
});

function canRecoverInk(round) {
  return round?.mode === 'classic' && round.artistKind === 'human' && !round.limited && round.state !== 'finished';
}

function restoreInk(round) {
  if (!canRecoverInk(round)) return [];
  try {
    const draft = JSON.parse(sessionStorage.getItem(inkDraftKey));
    return draft?.roundId === round.roundId && Array.isArray(draft.strokes)
      ? draft.strokes.map(fromCoordinates).filter(stroke => stroke.points.length > 0
        && Object.hasOwn(brush.colors, stroke.color) && Object.values(brush.widths).includes(stroke.width)
        && stroke.points.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)))
      : [];
  } catch {
    return [];
  }
}

function saveInk() {
  clearTimeout(inkDraftTimer);
  inkDraftTimer = undefined;
  const round = status?.round;
  if (!canRecoverInk(round) || board?.id !== round.roundId) return;
  try {
    if (strokes.length) sessionStorage.setItem(inkDraftKey, JSON.stringify({
      roundId: board.id, strokes: strokes.map(stroke => encodeStroke(stroke)),
    }));
    else sessionStorage.removeItem(inkDraftKey);
  } catch {
    // Play can continue when storage is blocked or full.
  }
}

function queueInkSave() {
  if (canRecoverInk(status?.round)) inkDraftTimer ??= setTimeout(saveInk, inkDraftWriteMs);
}

function discardInk(roundId) {
  if (!roundId) return;
  if (board?.id === roundId) {
    clearTimeout(inkDraftTimer);
    inkDraftTimer = undefined;
  }
  try {
    if (JSON.parse(sessionStorage.getItem(inkDraftKey))?.roundId === roundId) sessionStorage.removeItem(inkDraftKey);
  } catch {
    // An unavailable browser store does not affect the current canvas.
  }
}

window.addEventListener('pagehide', saveInk);

function redraw() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (const stroke of strokes) paint(stroke);
  if (board?.polyline.length) paint(inkStroke(board.polyline));
}

function releasePointer() {
  const activePointer = pointer;
  pointer = currentStroke = tapVertex = null;
  if (activePointer !== null && canvas.hasPointerCapture(activePointer)) canvas.releasePointerCapture(activePointer);
}

function resetBoard(round) {
  clearTimeout(board?.strokeRetry);
  releasePointer();
  strokes.length = 0;
  roomGuesses.replaceChildren();
  guessInput.value = '';
  writeText(guessFeedback, '');
  writeText(gameError, '');
  board = round && {
    id: round.roundId, artist: round.artist, cursor: 0,
    requestedSamples: new Set(), retrySamples: new Map(), polyline: [], inkUndo: [], inkRedo: [],
    locked: round.lockedStrokes?.length ?? 0,
  };
  if (round?.lockedStrokes) strokes.push(...round.lockedStrokes.map(fromCoordinates));
  else for (const stroke of restoreInk(round)) strokes.push(stroke);
  redraw();
}

function pointAt(event, rect = canvas.getBoundingClientRect()) {
  return {
    x: Math.max(0, Math.min(canvas.width, (event.clientX - rect.left) * canvas.width / rect.width)),
    y: Math.max(0, Math.min(canvas.height, (event.clientY - rect.top) * canvas.height / rect.height)),
  };
}

function appendPointerSamples(events) {
  const rect = canvas.getBoundingClientRect();
  const path = [currentStroke.points.at(-1)];
  for (const event of events) {
    const next = pointAt(event, rect);
    const previous = path.at(-1);
    if (next.x === previous.x && next.y === previous.y) continue;
    path.push(next);
    currentStroke.points.push(next);
  }
  if (path.length === 1) return;
  board.lastInkAt = Date.now();
  paint({ ...currentStroke, points: path });
}

function coordinates(points) {
  return points.map(({ x, y }) => [Math.round(x), Math.round(y)]);
}

function lockedCount() {
  return Math.max(board?.locked ?? 0, board?.pendingLock ?? 0);
}

async function startInk(local, firstStroke) {
  if (local.inkSent) return;
  local.inkSent = true;
  try {
    const response = await room.play('ink', { roundId: local.id, strokes: firstStroke && [coordinates(firstStroke)] });
    if (board === local && response.round?.roundId === local.id) {
      local.locked = Math.max(local.locked, response.round.lockedStrokes?.length ?? 0);
      renderRoom(response);
    }
    return response.round?.roundId === local.id && response.round.state === 'playing';
  } catch (error) {
    local.inkSent = false;
    if (board === local) writeText(gameError, error.message);
  }
}

function setTouchScroll(enabled) {
  canvas.toggleAttribute('data-touch-scroll', enabled);
  touchScroll.setAttribute('aria-pressed', String(enabled));
}

touchScroll.addEventListener('click', () => {
  if (canDraw() && pointer === null) setTouchScroll(!canvas.hasAttribute('data-touch-scroll'));
});

function addVertex(event) {
  const [x, y] = coordinates([pointAt(event)])[0];
  const last = board.polyline.at(-1);
  if (last?.x === x && last.y === y) return;
  board.polyline.push({ x, y });
  board.lastInkAt = Date.now();
  redraw();
}

canvas.addEventListener('pointerdown', event => {
  if (!canDraw() || event.button !== 0 || pointer !== null) return;
  if (event.pointerType === 'touch' && (!event.isPrimary || canvas.hasAttribute('data-touch-scroll'))) return;
  if (isDrawingTask(status.round.task) && strokes.length - lockedCount() >= status.round.task.maxStrokes) return;
  if (status.round.limited) {
    if (board.finishingStroke || strokes.length >= (status.round.strokeLimit ?? defaultLimitedStrokes) || board.polyline.length >= maxLimitedPoints) return;
    if (event.pointerType === 'touch') {
      canvas.setPointerCapture(event.pointerId);
      pointer = event.pointerId;
      tapVertex = { x: event.clientX, y: event.clientY };
    } else {
      addVertex(event);
    }
    tick();
    return;
  }
  canvas.setPointerCapture(event.pointerId);
  rememberInk();
  pointer = event.pointerId;
  currentStroke = brushes.hidden ? inkStroke([pointAt(event)])
    : { points: [pointAt(event)], color: brushInk, width: brush.widths[brushWidth] };
  strokes.push(currentStroke);
  board.lastInkAt = Date.now();
  paint(currentStroke);
  if (status.round.state === 'preparing') void startInk(board);
  tick();
});

canvas.addEventListener('pointermove', event => {
  if (event.pointerId !== pointer || !canDraw()) return;
  if (tapVertex) {
    if (Math.hypot(event.clientX - tapVertex.x, event.clientY - tapVertex.y) > 12) {
      releasePointer();
      tick();
    }
    return;
  }
  const samples = event.getCoalescedEvents?.();
  appendPointerSamples(samples?.length ? samples : [event]);
});

for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  canvas.addEventListener(type, event => {
    if (event.pointerId !== pointer) return;
    if (type === 'pointerup' && canDraw()) {
      if (tapVertex) addVertex(event);
      else appendPointerSamples([event]);
    }
    releasePointer();
    queueInkSave();
    tick();
  });
}

function canRedoInk() {
  const round = status?.round;
  return canDraw() && !round.limited && round.mode !== 'undercover';
}

function recordInk(stack) {
  stack.push(strokes.slice());
  if (stack.length > 32) stack.shift();
}

function rememberInk() {
  if (!canRedoInk()) return;
  recordInk(board.inkUndo);
  board.inkRedo.length = 0;
}

function restoreInkHistory(from, to) {
  recordInk(to);
  const previous = from.pop();
  strokes.length = 0;
  for (const stroke of previous) strokes.push(stroke);
}

function updateInk() {
  board.lastInkAt = Date.now();
  queueInkSave();
  redraw();
  tick();
}

undo.addEventListener('click', () => {
  if (undo.disabled || !canDraw()) return;
  if (canRedoInk() && board.inkUndo.length) restoreInkHistory(board.inkUndo, board.inkRedo);
  else if (board.polyline.length) board.polyline.pop();
  else {
    if (canRedoInk()) recordInk(board.inkRedo);
    strokes.pop();
  }
  updateInk();
});

redo.addEventListener('click', () => {
  if (redo.disabled || !canRedoInk()) return;
  restoreInkHistory(board.inkRedo, board.inkUndo);
  updateInk();
});

clear.addEventListener('click', () => {
  if (clear.disabled || !canDraw()) return;
  rememberInk();
  board.polyline.length = 0;
  strokes.length = lockedCount();
  updateInk();
});

document.addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented
    || event.target.closest?.('input, select, textarea, [contenteditable], dialog, #comment-list')) return;
  const key = event.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  const command = key === 'y' || event.shiftKey ? redo : undo;
  if (command.hidden || command.disabled) return;
  event.preventDefault();
  command.click();
});

finishStroke.addEventListener('click', async () => {
  if (finishStroke.disabled || finishStroke.hidden) return;
  const local = board;
  const stroke = local.polyline;
  local.finishingStroke = true;
  tick();
  try {
    if (status.round.state === 'preparing' && !await startInk(local, stroke)) return;
    if (board !== local) return;
    strokes.push(inkStroke(stroke));
    local.lastInkAt = Date.now();
    local.polyline = [];
    redraw();
  } finally {
    local.finishingStroke = false;
    tick();
  }
});

completeDrawing.addEventListener('click', async () => {
  if (completeDrawing.hidden || completeDrawing.disabled) return;
  const local = board;
  local.completingDrawing = true;
  tick();
  try {
    const response = await room.play('complete-ink', { roundId: local.id });
    if (board === local) renderRoom(response);
  } catch (error) {
    if (board === local) writeText(gameError, error.message);
  } finally {
    local.completingDrawing = false;
    tick();
  }
});

async function fetchStrokes(local) {
  if (local.fetchingStrokes || local.strokeRetry) return;
  local.fetchingStrokes = true;
  let changed = false;
  try {
    const { strokes: fresh, cursor } = await room.play('strokes', { roundId: local.id, after: local.cursor });
    if (board !== local) return;
    for (const entry of fresh) {
      const stroke = fromCoordinates(entry);
      strokes.push(stroke);
      paint(stroke);
    }
    changed = cursor > local.cursor;
    local.cursor = cursor;
    if (local.strokeError && gameError.textContent === local.strokeError) writeText(gameError, '');
    local.strokeError = undefined;
  } catch (error) {
    if (board !== local) return;
    local.strokeError = error.message;
    writeText(gameError, local.strokeError);
    local.strokeRetry = setTimeout(() => {
      local.strokeRetry = undefined;
      if (board === local) void fetchStrokes(local);
    }, 450);
  } finally {
    local.fetchingStrokes = false;
  }
  if (changed) tick();
}

function captureDrawing() {
  const image = document.createElement('canvas');
  image.width = Math.round(canvas.width / 2);
  image.height = Math.round(canvas.height / 2);
  const imageContext = image.getContext('2d');
  imageContext.fillStyle = '#fff';
  imageContext.fillRect(0, 0, image.width, image.height);
  imageContext.drawImage(canvas, 0, 0, image.width, image.height);
  return image.toDataURL('image/png');
}

function compactInk() {
  const { maxDrawingStrokes, maxDrawingPoints, maxVectorFramePoints } = globalThis.doodleRoundSettings;
  if (!strokes.length || strokes.length > maxDrawingStrokes) return;
  let count = 0;
  for (const stroke of strokes) {
    count += stroke.points.length;
    if (stroke.points.length > maxDrawingPoints || count > maxVectorFramePoints) return;
  }
  return strokes.map(stroke => encodeStroke(stroke));
}

async function sampleFrame(local, sample) {
  if (local.requestedSamples.has(sample) || Date.now() < (local.retrySamples.get(sample) ?? 0)) return;
  local.requestedSamples.add(sample);
  try {
    const round = status.round;
    const limitedInk = round.limited && round.artistKind === 'human' ? strokes.map(stroke => encodeStroke(stroke)) : undefined;
    if (limitedInk) local.pendingLock = limitedInk.length;
    const vector = !round.limited ? compactInk() : undefined;
    const raster = !round.limited && !vector && (strokes.length || local.lastFrameInk) ? captureDrawing() : undefined;
    const signature = vector ? JSON.stringify(vector) : raster;
    const changed = signature !== local.lastFrameInk;
    if (!round.limited && !changed && sample !== 'final' && sample !== round.sampleAt.length - 1) return;
    const { state } = await room.play('frame', { roundId: local.id, sample,
      pngDataUrl: changed ? raster : undefined, strokes: limitedInk ?? (changed ? vector : undefined) },
      { signal: AbortSignal.timeout(850) });
    local.retrySamples.delete(sample);
    if (state === 'accepted' || state === 'received') {
      if (sample === 'early') local.requestedSamples.add(0);
      if (changed && signature && state === 'accepted') local.lastFrameInk = signature;
      if (board === local && gameError.textContent === local.sampleError) writeText(gameError, '');
      local.sampleError = undefined;
      if (limitedInk) local.locked = Math.max(local.locked, limitedInk.length);
    } else if (state === 'invalid' && board === local) {
      writeText(gameError, '这次画面无法发送。');
    } else if (state === 'stroke_limit' && board === local) {
      writeText(gameError, '笔画超出预算或改动了已经提交的笔画。');
    }
  } catch (error) {
    if (board === local && (error.status === undefined || error.status >= 500)) {
      local.requestedSamples.delete(sample);
      local.retrySamples.set(sample, Date.now() + 350);
      local.sampleError = sample === 'early' ? '发图暂未确认，可以重试。' : '画面连接暂时中断，正在重试。';
      writeText(gameError, local.sampleError);
    } else if (board === local) writeText(gameError, error.message);
  } finally {
    if (sample === 'final' || local.pendingLock) local.pendingLock = 0;
    if (sample === 'early' && !local.requestedSamples.has(0)) local.requestedSamples.delete('early');
  }
}

sendFirstFrame.addEventListener('click', () => {
  if (sendFirstFrame.hidden || sendFirstFrame.disabled || pointer !== null || !strokes.length) return;
  void sampleFrame(board, 'early');
  tick();
});

function outlineReady() {
  let minX = canvas.width;
  let maxX = 0;
  let minY = canvas.height;
  let maxY = 0;
  for (const stroke of strokes) {
    for (const point of stroke.points) {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minY = Math.min(minY, point.y);
      maxY = Math.max(maxY, point.y);
      if (maxX - minX >= .12 * canvas.width && maxY - minY >= .12 * canvas.height) return true;
    }
  }
  return false;
}

function setDrawingFocus(focused) {
  gameSurface.toggleAttribute('data-drawing-focus', focused);
  focusCanvas.setAttribute('aria-pressed', String(focused));
  writeText(focusCanvas, focused ? '恢复全桌' : '专注画布');
  if (focused) roomTools.open = false;
}

focusCanvas.addEventListener('click', () => {
  if (canDraw() && pointer === null) setDrawingFocus(!gameSurface.hasAttribute('data-drawing-focus'));
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || roomTools.open
    || document.querySelector('dialog[open]') || !gameSurface.hasAttribute('data-drawing-focus')) return;
  event.preventDefault();
  setDrawingFocus(false);
  focusCanvas.focus({ preventScroll: true });
});

function activeDeadline(round) {
  if (!round) return;
  if (round.mode !== 'classic') return round.task?.deadline ?? round.progress?.deadline ?? round.deadline;
  if (round.state === 'preparing') return round.prepareDeadline;
  if (round.state === 'sealing') return round.guessDeadline;
  return round.deadline;
}

function syncClockTimer(round) {
  if (!round || round.state === 'finished') {
    clearTimeout(clockTimer);
    clockTimer = clockAt = undefined;
    return;
  }
  const now = Date.now();
  const endAt = activeDeadline(round);
  const remaining = endAt - now;
  const sampling = round.mode === 'classic' && round.artistKind === 'human'
    && (round.state === 'playing' && remaining > 0 || round.state === 'sealing' && !endAt);
  const delay = sampling ? 100 : remaining > 0 ? Math.max(16, (remaining - 1) % 1000 + 1) : 1000;
  if (clockTimer && clockAt <= now + delay) return;
  clearTimeout(clockTimer);
  clockAt = now + delay;
  clockTimer = setTimeout(() => {
    clockTimer = clockAt = undefined;
    tick();
    syncClockTimer(status?.round);
  }, delay);
}

function formatClock(seconds) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function showTime(label, seconds, running = true) {
  writeText(clockLabel, label);
  clock.hidden = label === '已结算';
  writeText(clock, seconds == null ? '—' : formatClock(seconds));
  clockPanel.toggleAttribute('data-urgent', running && seconds != null && seconds <= 5);
  clockPanel.toggleAttribute('data-settled', clock.hidden);
}

function showDeadline(label, deadline, now) {
  showTime(label, deadline ? Math.max(0, Math.ceil((deadline - now) / 1000)) : null);
}

function syncBidding(round, now) {
  const bid = round?.bidTask;
  if (bid && bidForm.dataset.taskId !== bid.taskId) {
    bidForm.dataset.taskId = bid.taskId;
    bidAmount.replaceChildren(...Array.from({ length: bid.maxBid - bid.minBid + 1 }, (_, index) => {
      const strokes = bid.minBid + index;
      return new Option(strokes + ' 笔', strokes);
    }));
    bidAmount.value = String(bid.maxBid);
  }
  bidForm.hidden = !bid || Boolean(board?.bidSubmitted);
  bidSubmit.disabled = bidPass.disabled = !bid || now >= bid.deadline || Boolean(board?.submittingBid);
}

bidForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (bidForm.hidden || bidSubmit.disabled) return;
  const local = board;
  const { roundId, taskId } = status.round.bidTask;
  local.submittingBid = true;
  tick();
  try {
    const bid = event.submitter === bidPass ? null : Number(bidAmount.value);
    const { state } = await room.play('activity', { roundId, taskId, bid });
    if (board !== local) return;
    if (state === 'accepted' || state === 'received') local.bidSubmitted = true;
    else writeText(gameError, '这次报价未提交，请确认当前环节。');
  } catch (error) {
    if (board === local) writeText(gameError, error.message);
  } finally {
    local.submittingBid = false;
    tick();
  }
});

function tick() {
  const round = status?.round;
  const now = Date.now();
  const drawing = canDraw();
  syncBidding(round, now);
  playTurnCue(round, drawing);
  paperIdle.toggleAttribute('data-live', Boolean(round));
  if (!drawing) {
    releasePointer();
    if (gameSurface.hasAttribute('data-drawing-focus')) setDrawingFocus(false);
    if (canvas.hasAttribute('data-touch-scroll')) setTouchScroll(false);
  }
  focusCanvas.hidden = !drawing;
  focusCanvas.disabled = pointer !== null;
  touchScroll.hidden = !drawing;
  touchScroll.disabled = pointer !== null;
  canvas.toggleAttribute('data-locked', !drawing);
  changePrompt.hidden = !round?.canChangeQuestion;
  changePrompt.disabled = !drawing || pointer !== null || Boolean(board?.inkSent || board?.polyline.length || strokes.length);
  const activity = round && round.mode !== 'classic';
  brushes.hidden = !drawing || round.limited || round.mode === 'undercover';
  undo.hidden = clear.hidden = activity ? !drawing : round?.artistKind !== 'human';
  const pointsInStroke = board?.polyline.length ?? 0;
  const editingInk = drawing && pointer === null && !board?.finishingStroke;
  const redoAvailable = canRedoInk();
  clear.disabled = !editingInk || (strokes.length <= lockedCount() && !pointsInStroke);
  undo.disabled = !editingInk || (clear.disabled && !(redoAvailable && board.inkUndo.length));
  redo.hidden = !redoAvailable;
  redo.disabled = !editingInk || !board?.inkRedo.length;
  finishStroke.hidden = strokeBudget.hidden = !round?.limited || round.artistKind !== 'human' || !drawing;
  finishStroke.disabled = !editingInk || pointsInStroke < 2;
  completeDrawing.hidden = round?.mode !== 'classic' || round.artistKind !== 'human' || round.state !== 'playing';
  completeDrawing.disabled = !drawing || pointer !== null || Boolean(pointsInStroke) || !strokes.length;
  sendFirstFrame.hidden = completeDrawing.hidden || round.limited || round.sampleAt.length < 2
    || now >= round.sampleAt[0] || round.frameCount > 0 || board.requestedSamples.has(0);
  sendFirstFrame.disabled = completeDrawing.disabled || Boolean(board?.requestedSamples.has('early'))
    || now < (board?.retrySamples.get('early') ?? 0);
  if (!strokeBudget.hidden) writeText(strokeBudget, strokes.length + ' / ' + (round.strokeLimit ?? defaultLimitedStrokes)
    + ' 笔 · 本笔 ' + pointsInStroke + ' / ' + maxLimitedPoints + ' 点');

  randomSeedButton.hidden = activitySkip.hidden = true;
  if (activity) {
    const task = round.task;
    const drawingTask = isDrawingTask(task);
    const voting = task?.state === 'undercover_vote';
    const writingSeed = task?.state === 'relay_seed';
    const typing = !drawingTask && !voting;
    activityForm.hidden = !round.task || board.activitySubmitted;
    activityLabel.hidden = drawingTask;
    activityLabel.htmlFor = voting ? activityVote.id : activityText.id;
    activityText.hidden = !typing;
    activityText.required = Boolean(task && typing);
    activityVote.hidden = !voting;
    activityVote.required = voting;
    activitySubmit.disabled = activityForm.hidden || board.activityBusy || now >= round.deadline
      || (drawingTask && (pointer !== null || strokes.length <= lockedCount()));
    randomSeedButton.hidden = !writingSeed || activityForm.hidden;
    randomSeedButton.disabled = activitySubmit.disabled;
    if (!activityForm.hidden && (voting || task?.state === 'undercover_discuss')) {
      activitySkip.hidden = false;
      activitySkip.disabled = activitySubmit.disabled;
      writeText(activitySkip, voting ? '弃权' : '略过讨论');
    }
    const submitLabels = {
      relay_seed: '确认起手词', relay_draw: '交给下一棒', relay_text: '提交文字', undercover_draw: '提交这次笔画',
      undercover_discuss: '发送讨论', undercover_vote: '密投', undercover_guess: '提交反猜',
    };
    const inputLabels = {
      relay_seed: '写一个简短、能画出来的词或短句', relay_text: '写下你看到的内容', undercover_discuss: '说说你观察到的线索',
      undercover_vote: '你认为谁是卧底？', undercover_guess: '猜本局题目',
    };
    if (task) {
      activityText.maxLength = task.maxTextLength ?? 60;
      writeText(activitySubmit, submitLabels[task.state]);
      writeText(activityLabel, inputLabels[task.state] ?? '');
    }
    if (drawingTask) {
      strokeBudget.hidden = false;
      writeText(strokeBudget, strokes.length - lockedCount() + ' / ' + task.maxStrokes + ' 笔');
    }
    form.hidden = true;
    hint.hidden = Boolean(strokes.length) || round.state === 'finished' || !drawing;
    paperIdle.hidden = hint.hidden;
    writeText(hint, round.mode === 'relay' ? '画完后点「交给下一棒」' : '每次最多画两笔');
    if (round.state === 'finished') showTime('已结算', null, false);
    else showDeadline(phaseClockLabels[round.phase], activeDeadline(round), now);
    return;
  }
  activityForm.hidden = true;

  const preparing = round?.state === 'preparing';
  const sealing = round?.state === 'sealing';
  const endAt = activeDeadline(round);
  const clockCaption = !round ? '单局时长' : round.state === 'bidding' ? '报价剩余' : preparing ? (round.artistClaimBy ? '等待画手返回' : '作画准备')
    : sealing ? endAt ? '猜词剩余' : '正在发最后一张图' : '作画剩余';
  if (!round) showTime(clockCaption, durationSeconds(), false);
  else if (round.state === 'finished') showTime('已结算', null, false);
  else showDeadline(clockCaption, endAt, now);

  if (round?.artistKind === 'agent' && round.batchCount > board.cursor) void fetchStrokes(board);

  form.hidden = !canGuess();
  submit.disabled = form.hidden || Boolean(board?.submittingGuess);
  if (!form.hidden) {
    const { remainingAttempts, answerLength } = currentGuess();
    writeText(guessLabel, '你猜是什么？还剩 ' + remainingAttempts + ' 次'
      + (answerLength ? ' · 标准说法 ' + answerLength + ' 字' : ''));
  }
  hint.hidden = Boolean(strokes.length || pointsInStroke) || round?.state === 'finished';
  paperIdle.hidden = hint.hidden;
  writeText(hint, drawing ? (round.limited ? '点选折线上的点，再点「完成这一笔」' : '第一笔开始计时')
    : round ? '等 ' + round.artist + ' 落笔' : canOpenGame() ? '玩家已就位，可以开始' : '邀请 Agent 加入后开局');

  if (round?.artistKind !== 'human') return;
  if (round.state === 'playing' && now < round.deadline) {
    const { outlinePauseMs, outlineMinAgeMs } = globalThis.doodleRoundSettings;
    const drawingAge = now - round.deadline + round.durationSeconds * 1000;
    if (earlyOutline.checked && !sendFirstFrame.hidden && !sendFirstFrame.disabled && strokes.length >= 3
      && drawingAge >= outlineMinAgeMs && now - board.lastInkAt >= outlinePauseMs && outlineReady()) {
      void sampleFrame(board, 'early');
      return;
    }
    const sample = round.sampleAt.findLastIndex(at => at <= now);
    if (sample !== -1 && (strokes.length || sample === round.sampleAt.length - 1)) {
      const quiet = !board.lastInkAt || now - board.lastInkAt >= inkQuietMs;
      if (quiet || now >= round.sampleAt[sample] + sampleDelayMs) void sampleFrame(board, sample);
    }
  } else if (sealing && !round.guessDeadline) {
    void sampleFrame(board, 'final');
  }
}

function updateReplayNavigation(dialog, mode) {
  const match = status?.match;
  const candidates = (status?.earlierReplays ?? []).filter(entry => entry.mode === mode);
  const historyKey = mode === 'classic' ? 'classicReplayId' : 'undercoverReplayId';
  for (const entry of match?.history ?? []) {
    if (entry[historyKey]) candidates.push({ roundId: entry[historyKey], matchNumber: match.number, number: entry.number });
  }
  const current = candidates.find(entry => entry.roundId === dialog.dataset.roundId);
  const siblings = candidates.filter(entry => entry.matchNumber === current?.matchNumber).sort((a, b) => a.number - b.number);
  const index = siblings.indexOf(current);
  for (const button of dialog.querySelectorAll('[data-replay-round]')) {
    const next = index < 0 ? undefined : siblings[index + (button.dataset.replayRound === 'previous' ? -1 : 1)];
    button.hidden = !next;
    button.dataset.destination = next?.roundId ?? '';
    if (next) button.setAttribute('aria-label', '回看第 ' + next.number + ' 局');
  }
}

for (const [dialog, show] of [[classicReplay, showClassicReplay], [undercoverReplay, showArchivedUndercover]]) {
  dialog.querySelector('.replay-round-nav').addEventListener('click', event => {
    const destination = event.target.closest('[data-destination]')?.dataset.destination;
    if (!destination) return;
    void show(destination);
    dialog.querySelector('h2').focus({ preventScroll: true });
  });
}

function renderReplayTimeline(timeline, selectedNumber) {
  replayFramePicker.hidden = timeline.length < 2;
  replayFramePicker.replaceChildren(...timeline.map(({ number, elapsedMs }, index) => {
    const option = document.createElement('button');
    option.type = 'button';
    const frame = index === timeline.length - 1 ? 'last' : number === 1 ? 'first' : String(number);
    option.dataset.replayFrame = frame;
    option.textContent = (frame === 'first' ? '第一张' : frame === 'last' ? '最后一张' : '图 ' + number)
      + ' · ' + formatClock(Math.floor(elapsedMs / 1_000));
    option.setAttribute('aria-pressed', String(number === selectedNumber));
    return option;
  }));
}

async function showClassicReplay(roundId, frame = 'last') {
  cancelAutoNext();
  if (!roundId || !status) return;
  const request = ++classicReplayRequest;
  if (viewedClassicRound !== roundId) {
    viewedClassicRound = roundId;
    viewedClassicFrames.clear();
  }
  classicReplay.dataset.roundId = roundId;
  classicReplay.dataset.frame = frame;
  const retainContent = classicReplay.open && !classicReplayContent.hidden && classicReplay.dataset.visibleRound === roundId;
  const retryWasFocused = document.activeElement === retryClassicReplay;
  retryClassicReplay.hidden = true;
  updateReplayNavigation(classicReplay, 'classic');
  classicReplay.returnValue = '';
  replayToChat.hidden = !status?.commentWindow?.canPost;
  classicReplayStatus.textContent = retainContent ? '正在切换画面…' : '正在读取回看…';
  if (!retainContent) {
    replayToChat.disabled = true;
    classicReplayTitle.textContent = '回看本局';
    classicReplayContent.hidden = true;
    classicReplayPicture.removeAttribute('src');
    saveReplayPicture.hidden = true;
    saveReplayPicture.removeAttribute('href');
  }
  if (!classicReplay.open) classicReplay.showModal();
  try {
    const selection = /^\d+$/u.test(frame) ? Number(frame) : frame;
    const picture = viewedClassicFrames.get(frame) ?? await room.play('classic-replay', { roundId, frame: selection });
    if (viewedClassicRound === roundId) viewedClassicFrames.set(frame, picture);
    const { matchNumber, number, artist, answer, base64, guessers, timeline, frameNumber, elapsedMs, scoring } = picture;
    if (!classicReplay.open || request !== classicReplayRequest) return;
    classicReplay.dataset.visibleRound = roundId;
    classicReplay.dataset.visibleFrame = frame;
    classicReplayTitle.textContent = '第 ' + number + ' 局 · ' + answer;
    classicReplay.dataset.label = '第 ' + matchNumber + ' 场 · 第 ' + number + ' 局';
    const suffix = frame === 'first' ? '-首图' : typeof selection === 'number' ? '-图' + frameNumber : '';
    classicReplay.dataset.filename = '你画我猜-第' + matchNumber + '场-第' + number + '局' + suffix;
    classicReplayPicture.hidden = !base64;
    if (base64) {
      classicReplayPicture.src = 'data:image/png;base64,' + base64;
      saveReplayPicture.href = classicReplayPicture.src;
      saveReplayPicture.download = classicReplay.dataset.filename + '.png';
      saveReplayPicture.hidden = false;
    }
    const pictureLabel = frame === 'first' ? '第一张公开画面' : frame === 'last' ? '最后一张公开画面' : '第 ' + frameNumber + ' 张公开画面';
    writeText(classicReplayCaption, artist + ' 作画 · ' + (base64
      ? pictureLabel + ' · 开笔后 ' + formatClock(Math.floor(elapsedMs / 1_000)) : '本局没有保留画面'));
    if (!retainContent) {
      classicReplayScoring.hidden = !scoring;
      writeText(classicReplayScoring, scoring
        ? '画手得 ' + scoring.artistPoints + ' 分。猜手共得 ' + scoring.guesserPoints + ' 分，按 '
          + scoring.guesserCount + ' 位猜手取平均后向上取整。' + (scoring.bidBonus ? ' 竞价奖励 +' + scoring.bidBonus + ' 分。' : '')
        : '');
      classicReplayGuesses.replaceChildren(...guessers.map(({ name, points, attempts }) => {
        const player = document.createElement('li');
        const title = document.createElement('strong');
        title.textContent = name + ' · ' + points + ' 分';
        player.append(title);
        if (!attempts.length) {
          const empty = document.createElement('p');
          empty.textContent = '没有提交猜词';
          player.append(empty);
          return player;
        }
        const history = document.createElement('ol');
        for (const { text, correct, frameNumber } of attempts) {
          const guess = document.createElement('li');
          guess.textContent = text + (correct ? ' · 猜中' : '') + (frameNumber ? ' · 图 ' + frameNumber : '');
          if (correct) guess.className = 'replay-correct';
          history.append(guess);
        }
        player.append(history);
        return player;
      }));
    }
    classicReplayStatus.textContent = '';
    classicReplayContent.hidden = false;
    if (retainContent) {
      for (const option of replayFramePicker.querySelectorAll('button')) {
        option.setAttribute('aria-pressed', String(option.dataset.replayFrame === frame));
      }
    } else {
      renderReplayTimeline(timeline, frameNumber);
    }
    replayToChat.disabled = false;
    if (retryWasFocused && (document.activeElement === document.body || document.activeElement === classicReplay)) {
      const selected = replayFramePicker.hidden ? null : replayFramePicker.querySelector('[aria-pressed="true"]');
      (selected ?? classicReplayTitle).focus({ preventScroll: true });
    }
  } catch {
    if (!classicReplay.open || request !== classicReplayRequest) return;
    classicReplay.dataset.frame = retainContent ? classicReplay.dataset.visibleFrame : '';
    classicReplayStatus.textContent = '回看读取中断，可重试。';
    retryClassicReplay.dataset.frame = frame;
    retryClassicReplay.hidden = false;
    if (retryWasFocused && document.activeElement === document.body) retryClassicReplay.focus({ preventScroll: true });
  }
}

function withReplayExports(action, errorOutput) {
  void import('./replay-export.js').then(action).catch(() => writeText(errorOutput, '无法保存回看，请刷新后重试。'));
}

saveMatchReport.addEventListener('click', () => {
  const match = status?.match;
  if (!match?.ranking?.length) return;
  writeText(matchReportStatus, '');
  withReplayExports(exports => exports.saveMatchReport({ ...match, matchNumber: match.number, complete: true }), matchReportStatus);
});

saveReplayReport.addEventListener('click', () => {
  if (classicReplayContent.hidden) return;
  const panel = classicReplayContent.cloneNode(true);
  const title = classicReplayTitle.textContent;
  const filename = classicReplay.dataset.filename;
  withReplayExports(exports => exports.saveClassicReport(panel, title, filename), classicReplayStatus);
});

function selectClassicFrame(button) {
  const frame = button?.dataset.replayFrame;
  if (frame && frame !== classicReplay.dataset.frame) void showClassicReplay(classicReplay.dataset.roundId, frame);
}

retryClassicReplay.addEventListener('click', () => {
  void showClassicReplay(classicReplay.dataset.roundId, retryClassicReplay.dataset.frame);
});
replayFramePicker.addEventListener('click', event => selectClassicFrame(event.target.closest('button')));
replayFramePicker.addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const choices = [...replayFramePicker.querySelectorAll('button')];
  const current = choices.indexOf(event.target);
  if (current < 0) return;
  event.preventDefault();
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1
    : current + (event.key === 'ArrowLeft' ? -1 : 1);
  const nextFrame = choices[index];
  nextFrame?.focus({ preventScroll: true });
  selectClassicFrame(nextFrame);
});
openClassicReplay.addEventListener('click', () => void showClassicReplay(status?.round?.roundId));
classicReplay.addEventListener('close', () => {
  if (classicReplay.returnValue === 'chat') room.prepareReplayComment(classicReplay.dataset.roundId, classicReplay.dataset.label);
});

function renderReplay(round) {
  const ready = Boolean(round?.replay || round?.replayAvailable);
  openRelayReplay.hidden = replay.hidden = !ready;
  shareRelayReplay.hidden = !ready || !status?.commentWindow?.canPost;
  if (!ready) {
    if (replay.dataset.roundId) {
      replay.replaceChildren();
      delete replay.dataset.roundId;
    }
    relayReplayRetryAt = 0;
    return;
  }
  const { roundId } = round;
  if (replay.dataset.roundId === roundId || Date.now() < relayReplayRetryAt) return;
  replay.dataset.roundId = roundId;
  replay.replaceChildren();
  const heading = document.createElement('h2');
  heading.textContent = '接龙回放';
  replay.append(heading);
  const loading = document.createElement('p');
  loading.className = 'model-note';
  loading.textContent = '正在读取接龙回放…';
  replay.append(loading);
  void room.play('relay-replay', { roundId, summary: true }).then(({ chains, favorites, matchNumber }) => {
    if (replay.dataset.roundId !== roundId) return;
    loading.remove();
    appendRelayChains(replay, chains, status?.relayFavorites?.[roundId] ?? favorites, matchNumber);
  }).catch(() => {
    if (replay.dataset.roundId !== roundId) return;
    loading.textContent = '回放读取中断，正在重试。';
    relayReplayRetryAt = Date.now() + 900;
    delete replay.dataset.roundId;
    setTimeout(() => {
      if (status?.round?.roundId === roundId) renderReplay(status.round);
    }, 925);
  });
}

function syncRelayFavorites(container, favorites = status?.relayFavorites?.[container.dataset.roundId]) {
  if (!favorites) return;
  const busy = relayVoteRequests.has(container.dataset.roundId);
  for (const button of container.querySelectorAll('[data-relay-favorite]')) {
    const chainId = Number(button.dataset.relayFavorite);
    const count = favorites.counts[chainId - 1] ?? 0;
    const badge = button.closest('details').querySelector('.relay-favorite-count');
    badge.hidden = count === 0;
    writeText(badge, count + ' 票');
    button.hidden = !favorites.canVote;
    button.disabled = busy;
    button.setAttribute('aria-pressed', String(favorites.selected === chainId));
  }
}

for (const target of [replay, relayReplayChains]) {
  target.addEventListener('click', async event => {
    const button = event.target.closest('[data-relay-favorite]');
    const roundId = target.dataset.roundId;
    if (!button || !roundId || relayVoteRequests.has(roundId)) return;
    const chainId = button.getAttribute('aria-pressed') === 'true' ? null : Number(button.dataset.relayFavorite);
    const note = target.querySelector('.relay-vote-status');
    relayVoteRequests.add(roundId);
    syncRelayFavorites(target);
    let favorites;
    try {
      const result = await room.play('relay-favorite', { roundId, chainId });
      if (target.dataset.roundId !== roundId) return;
      favorites = result.favorites;
      writeText(note, result.state === 'accepted' || result.state === 'received'
        ? (chainId === null ? '已撤回趣味票。' : '已投票，随时可以改投。') : '这场接龙现在无法投票。');
    } catch (error) {
      if (target.dataset.roundId === roundId) writeText(note, error.message);
    } finally {
      relayVoteRequests.delete(roundId);
      if (target.dataset.roundId === roundId) syncRelayFavorites(target, favorites);
    }
  });
}

function appendRelayChains(container, chains, favorites, matchNumber) {
  const roundId = container.dataset.roundId;
  const note = document.createElement('p');
  note.className = 'model-note relay-vote-status';
  note.setAttribute('role', 'status');
  note.textContent = '可投一票选出最有趣的接龙。';
  container.append(note);
  const featured = chains.find(chain => chain.restored)
    ?? chains.find(chain => !chain.stoppedAt) ?? chains[0];
  for (const chain of chains) {
    const item = document.createElement('details');
    item.open = chain === featured;
    const title = document.createElement('summary');
    const owner = document.createElement('span');
    owner.textContent = chain.owner + ' 的接龙';
    const outcome = document.createElement('span');
    outcome.className = 'relay-chain-outcome';
    const { seed, lastGuess } = chain;
    if (chain.stoppedAt) {
      outcome.textContent = '「' + seed + '」' + (lastGuess ? '→「' + lastGuess + '」' : '')
        + ' · 第 ' + (chain.stoppedAt - 1) + ' 次传递中断';
    } else {
      outcome.textContent = '「' + seed + '」→「' + chain.finalGuess + '」';
      if (chain.restored) {
        outcome.classList.add('relay-chain-restored');
        outcome.textContent += ' · 神还原';
      }
    }
    const count = document.createElement('span');
    count.className = 'relay-favorite-count';
    count.hidden = true;
    title.append(owner, count, outcome);
    item.append(title);
    const vote = document.createElement('button');
    vote.type = 'button';
    vote.className = 'text-button relay-favorite-button';
    vote.hidden = true;
    vote.dataset.relayFavorite = chain.chainId;
    vote.setAttribute('aria-label', '投给' + chain.owner + '的接龙');
    vote.textContent = '投为最有趣';
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'text-button relay-poster';
    save.textContent = '下载这条接龙';
    save.disabled = true;
    let details;
    save.addEventListener('click', () => {
      if (details) withReplayExports(
        exports => exports.saveRelayPoster(details, matchNumber, canvas, (stroke, context) => paint(fromCoordinates(stroke), context)), note);
    });
    const choices = document.createElement('div');
    choices.className = 'relay-replay-actions';
    choices.append(vote, save);
    item.append(choices);
    const steps = document.createElement('div');
    const loading = document.createElement('p');
    loading.className = 'model-note';
    loading.setAttribute('role', 'status');
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'text-button';
    retry.textContent = '重试这条';
    retry.hidden = true;
    steps.append(loading, retry);
    item.append(steps);
    container.append(item);
    let pending = false;
    async function loadChain() {
      if (!item.open || details || pending) return;
      pending = true;
      loading.textContent = '正在读取这条接龙…';
      retry.hidden = true;
      try {
        const result = await room.play('relay-replay', { roundId, chainId: chain.chainId });
        if (!item.isConnected) return;
        steps.replaceChildren(renderRelaySteps(result.chain));
        details = result.chain;
        save.disabled = false;
      } catch {
        loading.textContent = '无法读取这条接龙。';
        retry.hidden = false;
      } finally {
        pending = false;
      }
    }
    item.addEventListener('toggle', loadChain);
    retry.addEventListener('click', loadChain);
    if (item.open) void loadChain();
  }
  syncRelayFavorites(container, favorites);
}

function renderRelaySteps(chain) {
  const list = document.createElement('ol');
  for (const [index, entry] of chain.items.entries()) {
    const line = document.createElement('li');
    line.textContent = entry.name + ' · ' + (entry.kind === 'seed' ? (entry.source === 'fallback' ? '系统补题「' : '起手词「') + entry.text + '」'
      : entry.strokes ? '作画' : '猜「' + entry.text + '」');
    if (chain.restored && index === chain.items.length - 1) line.textContent += ' · 神还原 +1 分';
    if (entry.strokes) {
      const picture = document.createElement('canvas');
      picture.width = canvas.width;
      picture.height = canvas.height;
      picture.setAttribute('aria-label', entry.name + ' 的接龙画作');
      const drawingContext = picture.getContext('2d');
      drawingContext.lineCap = drawingContext.lineJoin = 'round';
      for (const stroke of entry.strokes) paint(fromCoordinates(stroke), drawingContext);
      line.append(picture);
    }
    list.append(line);
  }
  if (chain.stoppedAt) {
    const timeout = document.createElement('li');
    timeout.textContent = chain.missingName + ' 未交卷，第 ' + (chain.stoppedAt - 1) + ' 次传递中断';
    list.append(timeout);
  }
  return list;
}

async function showArchivedRelay(roundId) {
  cancelAutoNext();
  relayReplayChains.dataset.roundId = relayReplayDialog.dataset.roundId = roundId;
  relayReplayDialog.returnValue = '';
  relayReplayTitle.textContent = '接龙回放';
  relayReplayStatus.textContent = '正在读取回放…';
  relayReplayToChat.hidden = !status?.commentWindow?.canPost;
  relayReplayToChat.disabled = true;
  relayReplayChains.replaceChildren();
  if (!relayReplayDialog.open) relayReplayDialog.showModal();
  try {
    const { matchNumber, chains, favorites } = await room.play('relay-replay', { roundId, summary: true });
    if (!relayReplayDialog.open || relayReplayDialog.dataset.roundId !== roundId) return;
    const label = '第 ' + matchNumber + ' 场接龙';
    relayReplayDialog.dataset.label = label;
    relayReplayTitle.textContent = label;
    relayReplayStatus.textContent = '';
    appendRelayChains(relayReplayChains, chains, status?.relayFavorites?.[roundId] ?? favorites, matchNumber);
    relayReplayToChat.disabled = false;
  } catch (error) {
    if (relayReplayDialog.open && relayReplayDialog.dataset.roundId === roundId) relayReplayStatus.textContent = error.message;
  }
}

relayReplayDialog.addEventListener('close', () => {
  if (relayReplayDialog.returnValue === 'chat') room.prepareReplayComment(relayReplayDialog.dataset.roundId, relayReplayDialog.dataset.label);
  if (!relayReplayDialog.open) relayReplayChains.replaceChildren();
});
shareRelayReplay.addEventListener('click', () => {
  const { match, round } = status;
  room.prepareReplayComment(round.roundId, '第 ' + match.number + ' 场接龙');
});

function syncActivityBoard(round) {
  const task = round.task;
  const completedTurns = round.drawingTurns?.length;
  const key = task?.taskId ?? [round.phase, round.state, completedTurns ?? round.canvas?.length].join(':');
  if (board.activityKey !== key) {
    releasePointer();
    board.activityKey = key;
    board.inkUndo.length = board.inkRedo.length = 0;
    board.activitySubmitted = false;
    strokes.length = 0;
    const visibleStrokes = round.canvas ?? round.drawingTurns?.flatMap(turn => turn.strokes) ?? task?.strokes ?? [];
    strokes.push(...visibleStrokes.map(fromCoordinates));
    board.locked = visibleStrokes.length;
    activityText.value = '';
    activityVote.replaceChildren();
    if (task?.voteOptions) activityVote.append(new Option('选择玩家', ''), ...task.voteOptions.map(name => new Option(name, name)));
    redraw();
  }
}

function renderRelay(round, match) {
  const task = round.task;
  syncActivityBoard(round);
  const seedPhase = round.phase === 'relay_seed';
  writeText(promptLabel, seedPhase ? '起手词' : '上一棒');
  questionHint.hidden = true;
  const interaction = round.step - 1;
  relaySteps.hidden = round.state === 'finished';
  const stepLayout = round.length + '/' + Boolean(round.playerSeeds);
  if (relaySteps.dataset.layout !== stepLayout) {
    const labels = Array.from({ length: round.length - 1 }, (_, index) => index % 2 === 0 ? '作画' : '猜词');
    if (round.playerSeeds) labels.unshift('出题');
    relaySteps.replaceChildren(...labels.map(label => {
      const item = document.createElement('li');
      item.textContent = label;
      return item;
    }));
    relaySteps.style.setProperty('--relay-steps', labels.length);
    relaySteps.dataset.layout = stepLayout;
  }
  const currentStep = relaySteps.children[round.playerSeeds ? interaction : interaction - 1];
  const previousStep = relaySteps.querySelector('[aria-current="step"]');
  if (currentStep !== previousStep) {
    previousStep?.removeAttribute('aria-current');
    currentStep?.setAttribute('aria-current', 'step');
  }
  const pending = round.progress?.pending ?? 0;
  writeText(roundStatus, round.state === 'finished' ? '' : seedPhase ? '还等 ' + pending + ' 位玩家出题'
    : '第 ' + interaction + ' / ' + (round.length - 1) + ' 次传递');
  writeText(prompt, seedPhase ? '玩家出题' : task?.text ?? (task?.strokes ? '上一棒的画' : '传画接龙'));
  writeText(result, round.state === 'finished' ? '接龙结束' : seedPhase ? (task ? '为自己的接龙出题' : '等其他玩家出题')
    : task?.state === 'relay_draw' ? '轮到你画' : task ? '轮到你传话' : '等待其他接龙');
  writeText(feedback, round.state === 'finished' ? '展开下方的接龙，按顺序查看每一棒。'
    : seedPhase ? (task ? '下一位只会看到你交的词。到时未交由系统补题。' : '交齐后开始作画。')
    : task?.state === 'relay_draw' ? '照着上一棒的文字作画。'
    : task ? '看图写一个词或短句，交给下一棒。' : match.endRequested ? '本场结算后结束。' : '还有 ' + pending + ' 个任务，交齐或到时后推进。');
  renderReplay(round);
  tick();
}

function renderActivityLog(lines) {
  activityLog.hidden = !lines.length;
  if (activityLog.dataset.lines === JSON.stringify(lines)) return;
  activityLog.dataset.lines = JSON.stringify(lines);
  activityLog.replaceChildren(...lines.map(line => {
    const item = document.createElement('li');
    item.textContent = line;
    return item;
  }));
}

function drawRecordedInk(context, turns, selected, stack) {
  context.clearRect(0, 0, context.canvas.width, context.canvas.height);
  for (const turn of turns) {
    if (turn === selected) {
      for (const stroke of turn.strokes) paint(fromCoordinates(stroke), context, '#244de2');
      break;
    }
    if (!selected || stack) {
      for (const stroke of turn.strokes) paint(fromCoordinates(stroke), context, selected ? '#aeb9cc' : undefined);
    }
  }
}

function verdictLine(entry) {
  return entry.name + ' · ' + (entry.role === 'spy' ? '卧底' : '平民')
    + ' · ' + (entry.votedFor ? '投给 ' + entry.votedFor : '弃权') + ' · +' + entry.points;
}

function renderArchivedUndercoverInk() {
  if (!archivedUndercover || !undercoverReplay.open) return;
  const selected = archivedUndercover.drawingTurns.find(turn => turn.number === Number(undercoverReplayTurn.value));
  undercoverReplayStack.disabled = !selected;
  drawRecordedInk(undercoverReplayContext, archivedUndercover.drawingTurns, selected, undercoverReplayStack.checked);
  undercoverReplayCanvas.setAttribute('aria-label', selected ? ('第 ' + selected.pass + ' 圈 · ' + selected.name + ' 的补画') : '完整共享画布');
}

async function showArchivedUndercover(roundId) {
  cancelAutoNext();
  undercoverReplay.dataset.roundId = roundId;
  updateReplayNavigation(undercoverReplay, 'undercover');
  undercoverReplay.returnValue = '';
  undercoverReplayTitle.textContent = '回看卧底小局';
  undercoverReplayNote.textContent = '正在读取战报…';
  undercoverReplayContent.hidden = true;
  undercoverReplayToChat.hidden = !status?.commentWindow?.canPost;
  undercoverReplayToChat.disabled = true;
  archivedUndercover = null;
  if (!undercoverReplay.open) undercoverReplay.showModal();
  try {
    const record = await room.play('undercover-replay', { roundId });
    if (!undercoverReplay.open || undercoverReplay.dataset.roundId !== roundId) return;
    archivedUndercover = record;
    const { matchNumber, number, result, drawingTurns } = record;
    undercoverReplayTitle.textContent = '第 ' + number + ' 局 · ' + result.answer;
    undercoverReplay.dataset.label = '第 ' + matchNumber + ' 场 · 第 ' + number + ' 局卧底';
    undercoverReplayNote.textContent = undercoverOutcomes[result.outcome] + '。卧底是 ' + result.spy + '。';
    undercoverReplayTurn.replaceChildren(new Option('完整共享画布', '0'), ...drawingTurns.map(turn =>
      new Option('第 ' + turn.pass + ' 圈 · ' + turn.name + (turn.strokes.length ? '' : ' · 超时'), turn.number)));
    undercoverReplayVotes.replaceChildren(...result.scores.map(entry => {
      const item = document.createElement('li');
      item.textContent = verdictLine(entry);
      return item;
    }));
    undercoverReplayStack.checked = true;
    undercoverReplayContent.hidden = false;
    undercoverReplayToChat.disabled = false;
    renderArchivedUndercoverInk();
  } catch (error) {
    if (undercoverReplay.open && undercoverReplay.dataset.roundId === roundId) undercoverReplayNote.textContent = error.message;
  }
}

saveUndercoverPicture.addEventListener('click', () => {
  if (!archivedUndercover || undercoverReplayContent.hidden) return;
  const { matchNumber, number } = archivedUndercover;
  const turn = Number(undercoverReplayTurn.value);
  const filename = '你画我猜-第' + matchNumber + '场-卧底第' + number + '局'
    + (turn ? '-第' + turn + '棒' : '-共享画布') + '.png';
  const snapshot = document.createElement('canvas');
  snapshot.width = undercoverReplayCanvas.width;
  snapshot.height = undercoverReplayCanvas.height;
  const context = snapshot.getContext('2d');
  context.fillStyle = '#fffdf8';
  context.fillRect(0, 0, snapshot.width, snapshot.height);
  context.drawImage(undercoverReplayCanvas, 0, 0);
  snapshot.toBlob(blob => {
    if (blob) withReplayExports(exports => exports.downloadBlob(blob, filename), undercoverReplayNote);
  }, 'image/png');
});

undercoverReplayTurn.addEventListener('change', renderArchivedUndercoverInk);
undercoverReplayStack.addEventListener('change', renderArchivedUndercoverInk);
undercoverReplay.addEventListener('close', () => {
  if (undercoverReplay.returnValue === 'chat') room.prepareReplayComment(undercoverReplay.dataset.roundId, undercoverReplay.dataset.label);
  if (!undercoverReplay.open) archivedUndercover = null;
});

function renderDrawingPreview() {
  const selected = !historyReview && historyTurn === null ? drawingTurns.at(-1)
    : drawingTurns.find(turn => turn.number === historyTurn);
  historyOverlay.hidden = !historyReview || !drawingHistory.open || !selected;
  if (historyOverlay.hidden) canvas.removeAttribute('aria-hidden');
  else canvas.setAttribute('aria-hidden', 'true');
  historyWithContext.disabled = !selected;
  historyShared.setAttribute('aria-pressed', String(!selected));
  for (const button of historyPasses.querySelectorAll('[data-turn]')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.turn) === selected?.number));
  }
  if (!drawingHistory.open || !selected) {
    writeText(historyNote, '');
    return;
  }
  const { name, pass, strokes: added } = selected;
  drawRecordedInk(historyContext, drawingTurns, selected, historyWithContext.checked);
  const title = '第 ' + pass + ' 圈 · ' + name;
  writeText(historyOverlayLabel, title);
  historyCanvas.setAttribute('aria-label', title + ' 的作画记录');
  const details = !added.length ? '本次超时，画布未新增笔画。'
    : historyWithContext.checked ? '蓝色是本次新增笔画，浅色是之前的笔画。' : '只显示本次新增笔画。';
  writeText(historyNote, title + '。' + details);
}

function renderDrawingHistory(round) {
  const roundId = round?.roundId ?? null;
  if (roundId !== historyRoundId) {
    historyRoundId = roundId;
    drawingTurns = [];
    historyTurn = null;
    historyReview = false;
    drawingHistory.open = false;
    historyPasses.replaceChildren();
    historyWithContext.checked = true;
    historyOverlay.hidden = true;
    canvas.removeAttribute('aria-hidden');
    historyHome.append(historyCanvas);
    historyContext.clearRect(0, 0, historyCanvas.width, historyCanvas.height);
  }
  const turns = round?.drawingTurns ?? [];
  drawingHistory.hidden = turns.length === 0;
  const review = Boolean(round && round.phase !== 'undercover_draw');
  boardPanel.toggleAttribute('data-undercover-review', review);
  jumpUndercoverHistory.hidden = !review || turns.length === 0;
  if (review === historyReview && turns.length === drawingTurns.length) return;
  if (review !== historyReview) {
    historyTurn = null;
    historyReview = review;
    (review ? historyOverlay : historyHome).append(historyCanvas);
    drawingHistory.open = review;
  }
  historyShared.hidden = !review;
  drawingTurns = turns;
  const passes = new Map();
  for (const turn of turns) {
    if (!passes.has(turn.pass)) {
      const row = document.createElement('div');
      row.className = 'drawing-history-pass';
      row.setAttribute('role', 'group');
      const title = document.createElement('span');
      title.textContent = '第 ' + turn.pass + ' 圈';
      row.setAttribute('aria-label', title.textContent);
      row.append(title);
      passes.set(turn.pass, row);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.turn = turn.number;
    button.textContent = turn.name + (turn.strokes.length ? '' : ' · 超时');
    passes.get(turn.pass).append(button);
  }
  historyPasses.replaceChildren(...passes.values());
  renderDrawingPreview();
}

drawingHistory.addEventListener('toggle', renderDrawingPreview);
historyWithContext.addEventListener('change', renderDrawingPreview);
historyPasses.addEventListener('click', event => {
  const turn = event.target.closest('[data-turn]')?.dataset.turn;
  if (!turn) return;
  historyTurn = Number(turn);
  renderDrawingPreview();
});
jumpUndercoverHistory.addEventListener('click', event => {
  event.preventDefault();
  drawingHistory.open = true;
  drawingHistory.querySelector('summary').focus();
});
historyShared.addEventListener('click', () => {
  historyTurn = null;
  renderDrawingPreview();
});

function renderUndercover(round, match) {
  syncActivityBoard(round);
  const task = round.task;
  const secret = round.secret;
  const race = '第 ' + round.number + ' / ' + match.modeRounds + ' 局';
  writeText(roundStatus, round.artist ? race + ' · 第 ' + round.pass + ' / 2 圈 · ' + round.artist + ' 作画' : race);
  writeText(promptLabel, secret.role === 'spy' ? '你是卧底' : '你是平民');
  writeText(prompt, round.result?.answer ?? secret.prompt ?? '题目待揭晓');
  questionHint.hidden = false;
  writeText(questionHint, '大类 · ' + secret.category);
  if (round.result) {
    writeText(result, undercoverOutcomes[round.result.outcome]);
    writeText(feedback, round.result.spy + ' 是卧底。题目是「' + round.result.answer + '」。');
    renderActivityLog(round.result.scores.map(verdictLine));
  } else {
    const phases = {
      undercover_draw: [task ? '轮到你补画' : '共享画布', task ? '最多补两笔，画好后提交。' : '等 ' + round.artist + ' 提交笔画。'],
      undercover_discuss: ['讨论', '每人可发一条消息。还有 ' + round.progress.pending + ' 人可发言。'],
      undercover_vote: ['密投', (task ? '选择一位其他玩家。' : '') + '还有 ' + round.progress.pending + ' 人待投，票数结算后公开。'],
      undercover_guess: ['卧底反猜', task ? '你有一次猜题机会。' : '等卧底反猜或到时结算。'],
    };
    const [title, description] = phases[round.phase];
    writeText(result, title);
    writeText(feedback, description);
    renderActivityLog(round.messages.map(message => message.name + ' · ' + message.text));
  }
  tick();
}

function renderLobby(round, match) {
  const ready = Boolean(status && (!round || match?.state === 'finished'));
  lobbyModes.hidden = !ready;
  if (!ready) return;
  const startActions = next.parentElement;
  const mount = round ? startActions.parentElement : canvas.parentElement;
  if (lobbyModes.parentElement !== mount) mount.insertBefore(lobbyModes, round ? startActions : null);
  for (const choice of lobbyChoices) {
    choice.setAttribute('aria-pressed', String(choice.dataset.lobbyMode === gameMode.value));
    choice.disabled = changingRound;
  }
  nextSettings.disabled = changingRound;
}

function canAutoNext(round, match) {
  return autoNext.checked && match?.state === 'playing' && round?.state === 'finished'
    && canOpenGame() && !roomTools.open && !classicReplay.open && !relayReplayDialog.open && !undercoverReplay.open;
}

function cancelAutoNext() {
  if (!autoNextRound) return;
  clearTimeout(autoNextTimer);
  autoNextRound = autoNextAt = autoNextTimer = undefined;
  autoNextControls.hidden = true;
}

function tickAutoNext() {
  const round = status?.round;
  if (round?.roundId !== autoNextRound || !canAutoNext(round, status?.match)) return cancelAutoNext();
  const remaining = autoNextAt - Date.now();
  if (remaining <= 0) {
    cancelAutoNext();
    if (!changingRound) void changeRound('start');
    return;
  }
  writeText(autoNextCountdown, Math.ceil(remaining / 1000) + ' 秒后继续');
  autoNextControls.hidden = false;
  autoNextTimer = setTimeout(tickAutoNext, Math.min(remaining, 1000));
}

function syncAutoNext(previous, round, match) {
  if (!canAutoNext(round, match) || autoNextRound && autoNextRound !== round.roundId) cancelAutoNext();
  if (!canAutoNext(round, match) || previous?.roundId !== round.roundId || previous.state === 'finished') return;
  autoNextRound = round.roundId;
  autoNextAt = Date.now() + autoNextDelayMs;
  tickAutoNext();
}

jumpUndercoverHistory.addEventListener('click', cancelAutoNext);
pauseNext.addEventListener('click', () => {
  cancelAutoNext();
  next.focus({ preventScroll: true });
});
roomTools.addEventListener('toggle', () => { if (roomTools.open) cancelAutoNext(); });
autoNext.addEventListener('change', () => {
  if (!autoNext.checked) cancelAutoNext();
  try {
    localStorage.setItem(autoNextKey, autoNext.checked ? 'on' : 'off');
  } catch {
    // Keep the choice for the current visit.
  }
});

function renderRoom(newStatus) {
  const previous = status?.round;
  status = newStatus;
  if (!status && viewedClassicRound) {
    viewedClassicRound = undefined;
    viewedClassicFrames.clear();
  }
  const round = status?.round;
  const match = status?.match;
  syncClockTimer(round);
  drawingPanel.toggleAttribute('data-lobby', Boolean(status && !round));
  drawingPanel.toggleAttribute('data-relay-seed', round?.phase === 'relay_seed');
  drawingPanel.toggleAttribute('data-bidding', round?.state === 'bidding');
  bidResult.hidden = !round?.bidResult;
  if (round?.bidResult) {
    const { name, winningBid, strokeLimit } = round.bidResult;
    const bidders = round.bidResult.bids.filter(row => row.bid !== null).map(row => row.name + ' ' + row.bid + ' 笔');
    writeText(bidResult, (winningBid == null ? '无人报价，' : '最低报价，') + name + ' 用 ' + strokeLimit
      + ' 笔作画。' + (bidders.length ? ' ' + bidders.join(' · ') : ''));
  }
  const absenceText = status?.absences?.join(' ') ?? '';
  absenceNotice.hidden = !absenceText;
  writeText(absenceNotice, absenceText);
  if (round?.state === 'finished') discardInk(round.roundId);
  if ((round?.roundId ?? null) !== (board?.id ?? null) || round?.artist !== board?.artist) {
    if (board?.id !== round?.roundId) discardInk(board?.id);
    resetBoard(round);
  }
  next.hidden = Boolean(round && round.state !== 'finished');
  writeText(next, match?.state === 'finished' ? '再来一场' : match ? '下一局' : '开始比赛');
  end.hidden = !status?.canEnd;
  end.disabled = changingRound;
  const matchInProgress = match?.state === 'playing';
  gamePreset.disabled = guessSecondsInput.disabled = guessAttemptsInput.disabled = autoSealAgent.disabled = durationInput.disabled = strategy.disabled = rotations.disabled = target.disabled = theme.disabled
    = limited.disabled = limitedAuction.disabled = limitedStrokes.disabled = gameMode.disabled = secondaryTheme.disabled = undercoverRounds.disabled = playerSeeds.disabled = relayTransfers.disabled = hostSpectates.disabled = categoryOnly.disabled = postGamePrompt.disabled = matchInProgress;
  savePreset.disabled = presetName.disabled = matchInProgress;
  deletePreset.disabled = matchInProgress || !gamePreset.value.startsWith('saved:');
  if (match && (matchInProgress || match.number !== configuredMatch)) {
    durationInput.value = round.durationSeconds;
    guessSecondsInput.value = match.guessSeconds;
    if (match.mode === 'classic') {
      guessAttemptsInput.value = match.guessAttempts ?? maxGuessAttempts;
      autoSealAgent.checked = match.autoSealAgent === true;
    }
    strategy.value = match.strategy;
    rotations.value = match.rotations;
    target.value = match.target;
    theme.value = match.theme;
    limited.checked = match.limited;
    gameMode.value = match.mode;
    postGamePrompt.checked = match.postGamePrompt;
    if (match.mode === 'undercover') undercoverRounds.value = match.modeRounds;
    if (match.mode === 'relay') {
      playerSeeds.checked = match.playerSeeds === true;
      relayTransfers.value = match.relayTransfers ?? relayTransferOptions[0];
    }
    if (match.mode === 'classic') {
      hostSpectates.checked = match.hostSpectates === true;
      categoryOnly.checked = match.onlyCategory === true;
      limitedAuction.checked = match.limitedAuction === true;
      limitedStrokes.value = match.limitedStrokes ?? defaultLimitedStrokes;
      secondaryTheme.value = [...secondaryTheme.options].some(option => option.value === match.secondaryTheme) ? match.secondaryTheme : '';
    }
  }
  configuredMatch = match?.number ?? null;
  if (!matchInProgress && rememberedTheme && [...theme.options].some(option => option.value === rememberedTheme)) {
    theme.value = rememberedTheme;
    rememberedTheme = undefined;
  }
  if (!matchInProgress && rememberedSecondary && [...secondaryTheme.options].some(option => option.value === rememberedSecondary)) {
    secondaryTheme.value = rememberedSecondary;
    rememberedSecondary = undefined;
  }
  for (const option of secondaryTheme.options) option.disabled = Boolean(option.value && option.value === theme.value);
  if (secondaryTheme.value === theme.value) secondaryTheme.value = '';
  const minimum = minimumByMode[gameMode.value];
  const players = status?.players ?? [];
  const watching = gameMode.value === 'classic' && hostSpectates.checked;
  const eligible = players.filter(player => !watching || player.kind === 'agent');
  const enrolled = eligible.length;
  const online = eligible.filter(player => player.active).length;
  next.disabled = !canOpenGame() || changingRound;
  syncAutoNext(previous, round, match);
  lobbyStatus.hidden = !status || matchInProgress;
  writeText(lobbyStatus, !status || matchInProgress ? ''
    : (match ? '本场已结算。可以沿用房间和席位，换个玩法再开一场。 ' : '')
      + [gameMode.selectedOptions[0]?.textContent, theme.selectedOptions[0]?.textContent, durationSeconds() + ' 秒',
        gameMode.value === 'classic' && secondaryTheme.value ? '轮换 ' + secondaryTheme.selectedOptions[0].textContent : '',
        gameMode.value === 'relay' ? relayTransfers.value + ' 次传递' : '',
        gameMode.value === 'relay' && playerSeeds.checked ? '玩家出题' : '', watching ? '房主观战' : '',
        gameMode.value === 'classic' && categoryOnly.checked ? '只给大类' : '',
        gameMode.value === 'classic' && Number(guessAttemptsInput.value) < maxGuessAttempts ? '每人猜 ' + guessAttemptsInput.value + ' 次' : '',
        gameMode.value === 'classic' && limitedAuction.checked ? '极简竞价' : '']
        .filter(Boolean).join(' · ')
      + '。有 ' + enrolled + (watching ? ' 位 Agent 入房，' : ' 人入房，') + online + ' 人在线，至少需要 ' + minimum + ' 人。');
  if (round?.lockedStrokes && board) board.locked = Math.max(board.locked, round.lockedStrokes.length);
  const classic = gameMode.value === 'classic';
  guessSecondsOption.hidden = guessAttemptsOption.hidden = autoSealOption.hidden = strategyOption.hidden = limitedOption.hidden = spectatorOption.hidden = categoryOnlyOption.hidden = !classic;
  fixedOption.hidden = !classic || strategy.value !== 'fixed';
  targetOption.hidden = !classic || strategy.value !== 'target';
  secondaryThemeOption.hidden = !classic;
  auctionOption.hidden = !classic;
  limitedStrokesOption.hidden = !classic || !(limited.checked || limitedAuction.checked);
  undercoverOption.hidden = gameMode.value !== 'undercover';
  relaySeedOption.hidden = relayLengthOption.hidden = gameMode.value !== 'relay';
  openClassicReplay.hidden = round?.mode !== 'classic' || round.state !== 'finished';
  skip.hidden = round?.mode !== 'classic' || ['finished', 'bidding'].includes(round.state);
  skip.disabled = changingRound;
  const finalRanks = match?.ranking ?? [];
  rankingSummary.hidden = ranking.hidden = matchReportActions.hidden = !finalRanks.length;
  if (matchReportActions.hidden) writeText(matchReportStatus, '');
  rankingRule.hidden = match?.mode !== 'classic' || !finalRanks.some((entry, index) => entry.points === finalRanks[index - 1]?.points);
  ranking.toggleAttribute('data-points-only', match?.mode !== 'classic');
  const ranks = ranking.tBodies[0];
  if (ranking.hidden) {
    ranks.replaceChildren();
    delete ranking.dataset.matchNumber;
  } else if (ranking.dataset.matchNumber !== String(match.number)) {
    const winners = finalRanks.filter(entry => entry.rank === 1);
    const points = winners[0]?.points ?? 0;
    writeText(rankingSummary, winners.map(entry => entry.name).join('、')
      + (winners.length === 1 ? ' 获得第一' : ' 并列第一') + ' · ' + points + ' 分');
    ranking.dataset.matchNumber = match.number;
    ranks.replaceChildren();
    for (const entry of finalRanks) {
      const row = ranks.insertRow();
      row.toggleAttribute('data-winner', entry.rank === 1);
      for (const value of [entry.rank, entry.name, entry.points, entry.firstCorrect, entry.correct]) {
        row.insertCell().textContent = value;
      }
    }
  }

  renderLobby(round, match);
  syncRelayFavorites(replay);
  if (relayReplayDialog.open) syncRelayFavorites(relayReplayChains);
  renderDrawingHistory(round?.mode === 'undercover' ? round : null);
  if (round?.mode === 'relay') {
    roomGuesses.hidden = true;
    renderActivityLog([]);
    renderRelay(round, match);
    return;
  }
  renderReplay(null);
  relaySteps.hidden = true;
  if (round?.mode === 'undercover') {
    roomGuesses.hidden = true;
    renderUndercover(round, match);
    return;
  }
  const isBidding = round?.state === 'bidding';
  writeText(promptLabel, isBidding ? '公开大类' : '本轮题目');
  writeText(prompt, isBidding ? round.category : round?.prompt ?? round?.result?.answer ?? (round ? '待揭晓' : '待开局'));
  questionHint.hidden = isBidding || !round?.category;
  writeText(questionHint, round?.category ? '大类 · ' + round.category + (round.clue ? ' ｜ 提示 · ' + round.clue : '') : '');
  const rotationLimit = match?.strategy === 'fixed' ? ' / ' + match.rotations : '';
  const roundBook = round?.book && [...theme.options].find(option => option.value === round.book)?.textContent;
  writeText(roundStatus, match ? '第 ' + match.rotation + rotationLimit + ' 大轮 · 第 '
    + match.turn + ' / ' + match.size + ' 小局' + (round.artist ? ' · 画手 ' + round.artist : '') + (roundBook ? ' · ' + roundBook : '') : '');
  renderActivityLog([]);
  if (!round) {
    writeText(result, '等待开局');
    const modeHelp = watching ? 'Agent 轮流作画和猜词，房主负责开局。' : modeInstructions[gameMode.value];
    writeText(feedback, status && !canOpenGame()
      ? '还需邀请 ' + Math.max(1, minimum - enrolled) + ' 位玩家。' : modeHelp);
  } else if (round.state === 'finished') {
    const outcome = round.result;
    writeText(result, endings[outcome.reason]);
    writeText(feedback, '答案是「' + outcome.answer + '」。'
      + (match.nextArtist ? ' 下一局由' + (match.nextArtist === '你' ? '你' : ' ' + match.nextArtist + ' ') + '作画。' : '')
      + (matchInProgress && !status.canStart ? ' 等原席位回来后可继续。' : '')
      + (matchInProgress && match.targetReached ? ' 已达到目标，当前大轮打完后出榜。' : ''));
    writeText(guessFeedback, '');
  } else {
    const message = {
      bidding: ['极简竞价', '还等 ' + round.bidPending + ' 人。最低报价者作画，有人猜中时画手多得 1 分。'],
      preparing: round.artistClaimBy
        ? [round.artist + ' 暂离', '返回领任务后按正常时限作画。等不到就跳过本局。']
        : [round.artistKind === 'human' ? '轮到你画' : '等 ' + round.artist + ' 作画', '第一笔开始计时。'],
      playing: [round.artistKind === 'human' ? '轮到你画' : match.hostSpectates ? '观战中' : '这一局一起猜',
        round.artistKind === 'human' ? '房间会按时发出有变化的画面。' : '画手每交一批，画面就会更新。'],
      sealing: ['最后猜词', round.artistKind === 'agent' && !match.hostSpectates ? '画布已封笔，还可以继续猜。' : '画布已封笔，等猜手交最后一轮猜测。'],
    }[round.state];
    writeText(result, message[0]);
    writeText(feedback, match.endRequested ? '本局结算后结束比赛。' : message[1]);
  }
  for (const name of (round?.solved ?? []).slice(roomGuesses.children.length)) {
    const item = document.createElement('li');
    item.textContent = name + ' 猜中了';
    roomGuesses.append(item);
  }
  roomGuesses.hidden = roomGuesses.children.length === 0;
  tick();
}

function currentSetup() {
  return { durationSeconds: durationSeconds(), strategy: strategy.value, mode: gameMode.value,
    theme: theme.value, secondaryTheme: gameMode.value === 'classic' && secondaryTheme.value ? secondaryTheme.value : undefined,
    limited: limited.checked || limitedAuction.checked, limitedAuction: gameMode.value === 'classic' && limitedAuction.checked, limitedStrokes: Number(limitedStrokes.value), postGamePrompt: postGamePrompt.checked, onlyCategory: gameMode.value === 'classic' && categoryOnly.checked,
    hostSpectates: gameMode.value === 'classic' && hostSpectates.checked, playerSeeds: gameMode.value === 'relay' && playerSeeds.checked,
    relayTransfers: Number(relayTransfers.value),
    guessAttempts: gameMode.value === 'classic' ? Number(guessAttemptsInput.value) : undefined,
    autoSealAgent: gameMode.value === 'classic' && autoSealAgent.checked,
    guessSeconds: Math.max(minGuessSeconds, Math.min(maxGuessSeconds, Math.round(guessSecondsInput.valueAsNumber || guessGraceMs / 1000))),
    modeRounds: Math.max(1, Math.min(12, Math.round(undercoverRounds.valueAsNumber || 3))),
    rotations: Math.max(1, Math.min(20, Math.round(rotations.valueAsNumber || 2))),
    target: Math.max(1, Math.min(999, Math.round(target.valueAsNumber || 15))) };
}

async function changeRound(action) {
  if (changingRound) return;
  cancelAutoNext();
  const roundId = status?.round?.roundId;
  const continueMatch = action === 'start' && status?.match?.state === 'playing' ? status.match.number : undefined;
  let updatedStatus;
  changingRound = true;
  renderRoom(status);
  try {
    const settings = currentSetup();
    updatedStatus = await room.play(action, { roundId, continueMatch, ...settings });
    if (action === 'start' && updatedStatus.round?.roundId !== roundId) {
      rememberSetup(settings);
      roomTools.open = false;
    }
  } catch (error) {
    writeText(gameError, error.message);
  } finally {
    changingRound = false;
    renderRoom(updatedStatus ?? status);
  }
}

next.addEventListener('click', () => {
  if (!next.disabled) void changeRound('start');
});
lobbyModes.addEventListener('click', event => {
  const choice = event.target.closest('[data-lobby-mode]');
  if (!choice || choice.disabled || gameMode.disabled) return;
  gameMode.value = choice.dataset.lobbyMode;
  gameMode.dispatchEvent(new Event('change'));
});
nextSettings.addEventListener('click', () => {
  room.showSettings('match');
  gameMode.focus();
});
changePrompt.addEventListener('click', () => {
  if (!changePrompt.hidden && !changePrompt.disabled) void changeRound('change-prompt');
});
skip.addEventListener('click', () => {
  if (!skip.disabled) void changeRound('skip');
});
end.addEventListener('click', () => {
  if (!end.disabled) void changeRound('end');
});
savePreset.addEventListener('click', () => {
  const name = presetName.value.trim().normalize('NFKC');
  if (gamePreset.disabled) return;
  if (!name || name.length > 24) {
    writeText(presetStatus, '请填写 1 至 24 字的设置名称。');
    presetName.focus();
    return;
  }
  if (customPresets.has(name) && gamePreset.value !== 'saved:' + name) {
    writeText(presetStatus, '同名设置已存在。选中它后可更新。');
    return;
  }
  if (!customPresets.has(name) && customPresets.size >= maxCustomPresets) {
    writeText(presetStatus, '最多保留 ' + maxCustomPresets + ' 套常用设置。');
    return;
  }
  customPresets.set(name, currentSetup());
  renderPresetOptions(name);
  storeCustomPresets('已保存「' + name + '」。');
});
deletePreset.addEventListener('click', () => {
  if (gamePreset.disabled || !gamePreset.value.startsWith('saved:')) return;
  const name = gamePreset.value.slice('saved:'.length);
  if (!customPresets.delete(name)) return;
  renderPresetOptions();
  presetName.value = '';
  storeCustomPresets('已删除「' + name + '」。');
});
gamePreset.addEventListener('change', () => {
  if (gamePreset.disabled) return;
  if (gamePreset.value.startsWith('saved:')) {
    const name = gamePreset.value.slice('saved:'.length);
    const settings = customPresets.get(name);
    if (!settings) return;
    applySetup(settings);
    presetName.value = name;
    writeText(presetStatus, rememberedTheme || rememberedSecondary ? '原词本当前不可用，请确认本场选择。' : '已载入「' + name + '」。');
    renderRoom(status);
    return;
  }
  const preset = fastSetups[gamePreset.value];
  deletePreset.disabled = true;
  if (!preset) return;
  gameMode.value = preset.mode;
  rememberedTheme = undefined;
  const book = [...theme.options].find(option => option.value === preset.theme
    || option.textContent === preset.bookName);
  theme.value = book?.value ?? 'mixed';
  durationInput.value = preset.seconds;
  guessSecondsInput.value = preset.guessSeconds ?? guessGraceMs / 1000;
  guessAttemptsInput.value = maxGuessAttempts;
  autoSealAgent.checked = false;
  strategy.value = 'fixed';
  rotations.value = 1;
  undercoverRounds.value = 3;
  limited.checked = limitedAuction.checked = false;
  limitedStrokes.value = defaultLimitedStrokes;
  playerSeeds.checked = false;
  relayTransfers.value = relayTransferOptions[0];
  postGamePrompt.checked = preset.mode === 'relay';
  hostSpectates.checked = categoryOnly.checked = false;
  secondaryTheme.value = '';
  rememberedSecondary = undefined;
  renderRoom(status);
});
gameMode.closest('.round-settings').addEventListener('change', () => {
  if (Object.hasOwn(fastSetups, gamePreset.value)) gamePreset.value = '';
}, { capture: true });
strategy.addEventListener('change', () => renderRoom(status));
limited.addEventListener('change', () => {
  if (!limited.checked) limitedAuction.checked = false;
  renderRoom(status);
});
limitedAuction.addEventListener('change', () => {
  if (limitedAuction.checked) limited.checked = true;
  renderRoom(status);
});
playerSeeds.addEventListener('change', () => renderRoom(status));
relayTransfers.addEventListener('change', () => renderRoom(status));
hostSpectates.addEventListener('change', () => renderRoom(status));
categoryOnly.addEventListener('change', () => renderRoom(status));
guessAttemptsInput.addEventListener('change', () => renderRoom(status));
secondaryTheme.addEventListener('change', () => {
  rememberedSecondary = undefined;
  renderRoom(status);
});
theme.addEventListener('change', () => {
  rememberedTheme = undefined;
  renderRoom(status);
});
gameMode.addEventListener('change', () => {
  rememberedTheme = undefined;
  const previous = savedSetups[gameMode.value];
  if (!gameMode.disabled) {
    if (previous) applySetup(previous);
    else postGamePrompt.checked = gameMode.value === 'relay';
  }
  renderRoom(status);
});
durationInput.addEventListener('input', () => { if (!status?.round) tick(); });
durationInput.addEventListener('change', () => {
  durationInput.value = durationSeconds();
  renderRoom(status);
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  const local = board;
  const guess = guessInput.value.trim();
  if (!canGuess() || local.submittingGuess || !guess || guess.length > 60) return;
  local.submittingGuess = true;
  const attempt = currentGuess().nextAttempt;
  tick();
  try {
    const reply = await room.play('guess', { roundId: local.id, guess, attempt });
    if (board !== local) return;
    if (reply.remainingAttempts !== undefined) local.guessProgress = reply;
    const verdict = reply.verdict ?? reply.state;
    const exhausted = reply.remainingAttempts === 0;
    const messages = {
      correct: '你猜中了，等待其他猜手。',
      wrong: exhausted ? '猜错了，三次机会已用完。' : '猜错了，还剩 ' + reply.remainingAttempts + ' 次。',
      invalid: '请提交一个简短的词。',
      stale: '本轮已结束。',
      already_solved: '你已经猜中了。',
      exhausted: '本轮三次机会已用完。',
      out_of_order: '机会已更新，请重新提交。',
    };
    if (status?.round?.state !== 'finished') writeText(guessFeedback, messages[verdict]);
    if ((verdict === 'wrong' || verdict === 'correct') && guessInput.value.trim() === guess) guessInput.value = '';
  } catch (error) {
    if (board === local) writeText(gameError, error.message);
  } finally {
    local.submittingGuess = false;
    tick();
  }
});

activityForm.addEventListener('submit', async event => {
  event.preventDefault();
  const task = status?.round?.task;
  const local = board;
  if (!task || activitySubmit.disabled || activityForm.hidden) return;
  const text = activityText.value.trim();
  const drawing = isDrawingTask(task);
  const voting = task.state === 'undercover_vote';
  const randomSeed = task.state === 'relay_seed' && event.submitter === randomSeedButton;
  const skipping = event.submitter === activitySkip && !activitySkip.hidden;
  const vote = voting && !skipping ? activityVote.value : undefined;
  if (!drawing && !randomSeed && !skipping && !(voting ? vote : text)) return;
  const limit = task.maxPoints;
  const encoded = drawing ? strokes.slice(lockedCount()).map(stroke => encodeStroke(stroke, limit)) : undefined;
  local.activityBusy = true;
  tick();
  try {
    const { state } = await room.play('activity', { roundId: local.id, taskId: task.taskId, strokes: encoded, text: randomSeed || skipping ? undefined : text,
      vote, randomSeed: randomSeed || undefined, skip: skipping || undefined });
    if (board !== local || local.activityKey !== task.taskId) return;
    if (state === 'accepted' || state === 'received') local.activitySubmitted = true;
    else writeText(gameError, state === 'stale' ? '这个任务已结束。' : '请检查提交内容后重试。');
  } catch (error) {
    if (board === local) writeText(gameError, error.message);
  } finally {
    local.activityBusy = false;
    tick();
  }
});

const room = globalThis.createDoodleRoom(renderRoom, showClassicReplay, showArchivedRelay, showArchivedUndercover);
renderRoom(null);
room.restore();
