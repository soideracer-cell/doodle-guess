import { randomBytes, randomUUID } from 'node:crypto';
import { active, claimDeadline, noteAbsence, claimActivity, expireActivity, activityWakeAt } from './activities.mjs';
import { EventEmitter, once } from 'node:events';
import { chooseQuestion, matchesAnswer, normalizeAnswer, phraseThemes, questionPools } from './prompts.js';
import { brush, drawingPng, maxDrawingPoints, maxDrawingStrokes, maxLimitedPoints, defaultLimitedStrokes, validDrawing, validLimitedDrawing } from './drawing.mjs';
import * as bidding from './bidding.mjs';
import * as relay from './relay.mjs';
import * as undercover from './undercover.mjs';
import './round-settings.js';

const rooms = new Map();
const invites = new Map();
const players = new Map();
const closedReports = new Map();
const waitTimeMs = 20_000;
const reportLifetimeMs = 30 * 60_000;
const maxClosedReports = 40;
const maxRoundHistory = 30;
const maxRecentPrompts = 12;
const maxClassicReplays = 8;
const maxRelayReplays = 3;
const maxUndercoverReplays = 4;
const maxReplayImageLength = 240_000;
const maxComments = 30;
const maxReplyTargets = 150;
const maxCommentReceipts = 120;
const maxQueuedCommentsPerSeat = 3;
export const maxCommentLength = 160;
const { artistWaitMs, finalFrameMs, guessGraceMs, presenceGraceMs, clueMergeMs, defaultMaxAgents, guessPoints, maxVectorFramePoints, relayTransferOptions } = globalThis.doodleRoundSettings;
export const maxGuessAttempts = guessPoints.length;
const configuredMaxAgents = Number(process.env.DOODLE_MAX_AGENTS);
const maxAgents = Number.isSafeInteger(configuredMaxAgents) && configuredMaxAgents > 0 ? configuredMaxAgents : defaultMaxAgents;
const activities = { relay, undercover };
export const gameModes = ['classic', ...Object.keys(activities)];

function getRoom(hostToken) {
  const room = rooms.get(hostToken);
  if (!room) throw Object.assign(new Error('房间已关闭，请创建新房间。'), { status: 410 });
  return room;
}

export function authorizeRoomHost(hostToken) {
  getRoom(hostToken);
}

export function createRoom() {
  const hostToken = randomUUID();
  let code;
  do {
    code = randomBytes(4).toString('hex').toUpperCase();
  } while (invites.has(code));
  const human = { id: randomUUID(), name: '你', kind: 'human' };
  const room = {
    code, open: true, human, seats: new Map([[human.id, human]]), round: null,
    match: null, matchNumber: 0, lastMatch: null, recentPrompts: new Set(), askedByTheme: new Map(), classicReplays: new Map(), relayReplays: new Map(), relayPhrases: new Set(), undercoverReplays: new Map(),
    comments: [], chatSequence: 0, replyTargets: new Map(), commentReceipts: new Map(), changed: new EventEmitter(),
  };
  room.changed.setMaxListeners(maxAgents + 4);
  rooms.set(hostToken, room);
  invites.set(code, room);
  return { hostToken, code };
}

export function closeRoom(hostToken) {
  const room = rooms.get(hostToken);
  if (!room) {
    const archived = closedReports.get(hostToken);
    return archived?.expiresAt > Date.now() ? archived.report : undefined;
  }
  advance(room);
  const report = room.match?.completed ? matchReport(room) : room.lastMatch;
  if (report || room.comments.length) {
    const now = Date.now();
    for (const [token, entry] of closedReports) {
      if (entry.expiresAt <= now) closedReports.delete(token);
    }
    closedReports.set(hostToken, {
      seats: new Map([...room.seats.values()].map(({ id, name, legacyChatCursor }) => [id, { name, legacyChatCursor }])),
      chatRoom: { comments: room.comments, chatSequence: room.chatSequence },
      classicReplays: room.classicReplays, relayReplays: room.relayReplays, undercoverReplays: room.undercoverReplays,
      report, previous: report === room.lastMatch ? undefined : room.lastMatch, expiresAt: now + reportLifetimeMs,
    });
    if (closedReports.size > maxClosedReports) closedReports.delete(closedReports.keys().next().value);
  }
  room.open = false;
  rooms.delete(hostToken);
  invites.delete(room.code);
  clearTimeout(room.round?.timer);
  for (const seat of room.seats.values()) players.delete(seat.id);
  room.changed.emit('change');
  return report;
}

export function joinRoom(code, name, { platform, model } = {}) {
  const room = invites.get(code.toUpperCase());
  if (!room) return { error: '邀请码无效或房间已关闭。' };
  if (room.match?.state === 'playing') return { error: '本场已开始，请等下一场。' };
  if ([...room.seats.values()].some(seat => seat.name === name)) {
    return { error: '这个昵称已经加入。请沿用原 playerId，或为新玩家换一个昵称。' };
  }
  if (room.seats.size - 1 >= maxAgents) return { error: '房间席位已满。' };
  const player = {
    id: randomUUID(), name, kind: 'agent', room, platform, model,
    activeUntil: Date.now() + presenceGraceMs, waiters: 0, handlingTask: false,
  };
  room.seats.set(player.id, player);
  players.set(player.id, player);
  room.changed.emit('change');
  return { playerId: player.id };
}

function startSeatCount(room) {
  if (room.match?.state === 'playing') return room.match.seats.filter(seat => active(seat)).length;
  return room.seats.size;
}

function canEndMatch(room, ready = startSeatCount(room)) {
  return room.match?.state === 'playing' && !room.match.endRequested
    && ((room.match.mode === 'classic' && room.match.strategy === 'endless') || ready < 2);
}

function compareScores(a, b) {
  return b.points - a.points || b.firstCorrect - a.firstCorrect || b.correct - a.correct;
}

function rankScores(match) {
  const compare = match.mode === 'classic' ? compareScores : (a, b) => b.points - a.points;
  const ranking = match.seats.map(seat => ({ name: seat.name, ...match.scores.get(seat.id) })).sort(compare);
  ranking.forEach((entry, index) => {
    const previous = ranking[index - 1];
    entry.rank = previous && compare(previous, entry) === 0 ? previous.rank : index + 1;
  });
  return ranking;
}

function finishMatch(room) {
  const { match } = room;
  if (match.state === 'finished') return;
  match.state = 'finished';
  match.ranking = rankScores(match);
  if (!match.postGamePrompt || room.muted || room.latestBrief?.matchNumber !== match.number) return;
  const agents = match.seats.filter(seat => seat.kind === 'agent');
  const last = agents.findIndex(seat => seat.id === room.lastCommenter);
  const order = [...agents.slice(last + 1), ...agents.slice(0, last + 1)];
  const nominee = order.find(seat => active(seat));
  if (!nominee) return;
  room.lastCommenter = nominee.id;
  match.commenter = nominee.id;
}

function recordRound(room, round) {
  const { match } = room;
  match.completed++;
  const { answer, reason, outcome, spy, scores, pointsBreakdown } = round.result ?? {};
  const replay = round.mode === 'relay' ? relay.view(round).replay : undefined;
  const brief = {
    number: round.index + 1, mode: round.mode, answer, reason, outcome, spy,
    ...(replay ? { relay: { total: replay.length, completed: replay.filter(chain => !chain.stoppedAt).length,
      restored: replay.filter(chain => chain.restored).length } } : {}),
    ...(round.mode === 'classic' ? { classicReplayId: round.id } : {}),
    ...(round.mode === 'undercover' ? { undercoverReplayId: round.id } : {}),
    artist: round.mode === 'classic' ? round.artist.name : undefined,
    ...(pointsBreakdown ? { pointsBreakdown } : {}),
    scores: (scores ?? match.seats.map(seat => ({ name: seat.name, points: match.scores.get(seat.id).points })))
      .map(({ name, points, role }) => ({ name, points, ...(role ? { role } : {}) })),
  };
  match.history.push(brief);
  if (match.history.length > maxRoundHistory) match.history.shift();
  if (round.result) match.lastResult = { number: brief.number, ...round.result };
  match.settledRanking = rankScores(match);
  match.lastSettled = { roundId: round.id, number: brief.number, state: 'finished', result: round.result,
    replay };
  if (match.lastSettled.replay) {
    room.relayReplays.set(round.id, { roundId: round.id, matchNumber: match.number,
      number: brief.number, mode: 'relay', chains: match.lastSettled.replay,
      eligibleVoters: new Set(match.seats.map(seat => seat.id)), favorites: new Map() });
    if (room.relayReplays.size > maxRelayReplays) room.relayReplays.delete(room.relayReplays.keys().next().value);
  }
  if (round.mode === 'undercover') {
    room.undercoverReplays.set(round.id, { roundId: round.id, matchNumber: match.number, number: brief.number,
      mode: round.mode, answer, result: round.result, drawingTurns: round.drawingTurns });
    if (room.undercoverReplays.size > maxUndercoverReplays) room.undercoverReplays.delete(room.undercoverReplays.keys().next().value);
  }
  publishRoundComments(room, round);
  room.settledChatSequence = room.chatSequence;
  room.latestBrief = { ...brief, matchNumber: match.number, roundId: round.id, absences: round.absences,
    relayReplay: replay && relayReplayDirectory(round.id, replay),
  };
}

function activityView(round, match, seatId, viewOptions) {
  const activity = activities[round.mode].view(round, seatId, viewOptions);
  const progress = activityProgress(round);
  return {
    roundId: round.id, mode: round.mode, state: round.state, phase: round.phase,
    deadline: activity.task?.deadline ?? progress?.deadline ?? round.deadline,
    durationSeconds: match.durationSeconds, number: round.index + 1,
    ...activity,
    absences: round.absences ?? [],
    progress,
  };
}

function commentWindow(room) {
  const round = room.round;
  return { roundId: round?.id ?? null, canPost: !room.muted, muted: Boolean(room.muted),
    canDefer: Boolean(!room.muted && round && round.state !== 'finished') };
}

export function setSeatAvatar(hostToken, name, avatar) {
  const room = getRoom(hostToken);
  const seat = [...room.seats.values()].find(player => player.name === name);
  if (!seat || (avatar !== null && (!Number.isInteger(avatar) || avatar < 0 || avatar > 8))) {
    throw Object.assign(new Error('头像或席位无效。'), { status: 400 });
  }
  if (seat.avatar !== avatar) {
    seat.avatar = avatar;
    room.changed.emit('change');
  }
  return { avatar };
}

export function setRoomMute(hostToken, muted) {
  const room = getRoom(hostToken);
  if (typeof muted !== 'boolean') throw Object.assign(new Error('请选择是否全体禁言。'), { status: 400 });
  if (Boolean(room.muted) !== muted) {
    room.muted = muted;
    room.changed.emit('change');
  }
  return { muted };
}

function commentRecipients(room, author, text, parent) {
  const agents = [...room.seats.values()].filter(seat => seat.kind === 'agent' && seat !== author);
  if (!agents.length) return [];
  const names = agents.map(seat => seat.name).sort((a, b) => b.length - a.length)
    .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const mentions = new Set([...text.matchAll(new RegExp('@(' + names.join('|') + ')(?=$|[\\s，。！？、；：,.!?;:])', 'gu'))]
    .map(match => match[1]));
  return agents.filter(player => parent?.name === player.name || mentions.has(player.name)).map(player => player.name);
}

function publicComment({ recipients, immediate, ...entry }) {
  return entry;
}

export function hostCommentChanges(hostToken, after) {
  const room = getRoom(hostToken);
  const first = room.comments[0]?.sequence ?? room.chatSequence + 1;
  const reset = after < first - 1 || after > room.chatSequence;
  return { first, reset: reset || undefined, entries: room.comments.filter(entry => reset || entry.sequence > after).map(publicComment) };
}

function chatSince(player, cursor, includeCurrent = false) {
  const [direct, publicChat] = cursor.split(':').map(Number);
  const { room, name } = player;
  const first = room.comments[0]?.sequence ?? room.chatSequence + 1;
  const directToPlayer = entry => entry.immediate || entry.recipients.includes(name);
  const inLobby = !room.round || room.round.state === 'finished';
  const wakeForChat = inLobby && room.comments.some(entry => entry.name !== name && entry.sequence > direct && directToPlayer(entry));
  const publicThrough = includeCurrent || wakeForChat ? room.chatSequence : room.settledChatSequence ?? 0;
  const chat = [];
  for (const { recipients, immediate, ...entry } of room.comments) {
    if (entry.name === name) continue;
    if (immediate || recipients.includes(name)) {
      if (entry.sequence <= direct) continue;
    } else {
      if (entry.sequence <= publicChat || entry.sequence > publicThrough) continue;
    }
    chat.push(entry);
  }
  const chatGap = Math.min(direct, publicChat) < first - 1;
  const nextDirect = Math.max(direct, room.chatSequence);
  const nextPublic = Math.max(publicChat, first - 1, publicThrough);
  if (chat.length || chatGap) return { chat, chatCursor: nextDirect + ':' + nextPublic, chatGap: chatGap || undefined };
  return {};
}

function saveCommentReceipt(room, key, receipt) {
  if (!key) return;
  room.commentReceipts.set(key, receipt);
  if (room.commentReceipts.size > maxCommentReceipts) room.commentReceipts.delete(room.commentReceipts.keys().next().value);
}

function publishComment(room, entry, key) {
  entry.sequence = ++room.chatSequence;
  room.comments.push(entry);
  if (room.comments.length > maxComments) room.comments.shift();
  const { id, name, sequence } = entry;
  room.replyTargets.set(id, { id, name });
  if (room.replyTargets.size > maxReplyTargets) room.replyTargets.delete(room.replyTargets.keys().next().value);
  saveCommentReceipt(room, key, { id, sequence });
  return { state: 'accepted', id, sequence };
}

function publishRoundComments(room, round) {
  for (const { key, entry } of round.queuedComments ?? []) {
    if (room.muted) saveCommentReceipt(room, key, { id: entry.id, canceled: true });
    else publishComment(room, entry, key);
  }
  delete round.queuedComments;
}

function addComment(room, seat, roundId, text, messageId, replyTo, replayRoundId, afterRound = false) {
  advance(room);
  const window = commentWindow(room);
  const receipt = typeof messageId === 'string' && messageId.length <= 64 && messageId
    ? seat.id + '/' + messageId : null;
  const prior = receipt && room.commentReceipts.get(receipt);
  if (prior?.canceled) return { state: 'canceled', id: prior.id };
  if (prior) return { state: 'received', ...prior };
  const queued = receipt && room.round?.queuedComments?.find(item => item.key === receipt);
  if (queued) return { state: 'queued', id: queued.entry.id };
  if (!window.canPost) return { state: 'muted' };
  if (roundId != null && window.roundId !== roundId) return { state: 'stale' };
  if (afterRound && (!roundId || !window.canDefer)) return { state: 'no_reveal_pending' };
  const message = typeof text === 'string' ? text.trim().replace(/\s+/gu, ' ') : '';
  if (!message || message.length > maxCommentLength) return { state: 'invalid' };
  const parent = replyTo && room.replyTargets.get(replyTo);
  if (replyTo && !parent) return { state: 'stale_reply' };
  const replay = room.classicReplays.get(replayRoundId) ?? room.relayReplays.get(replayRoundId) ?? room.undercoverReplays.get(replayRoundId);
  if (replayRoundId !== undefined && !replay) return { state: 'stale_replay' };
  const { round, match } = room;
  const duringRound = round && round.state !== 'finished' ? round.id : null;
  const commentOpener = !replyTo && match?.state === 'finished' && match.commenter === seat.id
    && match.commentPromptDelivered && !match.commentOpenerSent;
  if (commentOpener) match.commentOpenerSent = true;
  const entry = { id: randomUUID(), name: seat.name, text: message,
    recipients: commentRecipients(room, seat, message, parent), immediate: (seat === room.human && !duringRound) || Boolean(commentOpener),
    match: match?.number, round: round && round.index + 1,
    replyTo: parent?.id, replyName: parent?.name,
    ...(replay ? { replay: { roundId: replay.roundId, matchNumber: replay.matchNumber,
      number: replay.number, ...(replay.mode ? { mode: replay.mode } : {}) } } : {}) };
  if (afterRound) {
    const queue = round.queuedComments ??= [];
    if (queue.filter(item => item.seatId === seat.id).length >= maxQueuedCommentsPerSeat) return { state: 'queue_full' };
    queue.push({ seatId: seat.id, key: receipt, entry });
    return { state: 'queued', id: entry.id };
  }
  const result = publishComment(room, entry, receipt);
  room.changed.emit('change');
  return result;
}

export function postHumanComment(hostToken, roundId, text, messageId, replyTo, replayRoundId) {
  const room = getRoom(hostToken);
  return addComment(room, room.human, roundId, text, messageId, replyTo, replayRoundId).state;
}

export function queueHumanComment(hostToken, roundId, text, messageId, replyTo, replayRoundId) {
  const room = getRoom(hostToken);
  return addComment(room, room.human, roundId, text, messageId, replyTo, replayRoundId, true);
}

export function postPlayerComment(playerId, roundId, text, messageId, replyTo, replayRoundId, afterRound = false) {
  const player = presentPlayer(playerId);
  return player ? addComment(player.room, player, roundId, text, messageId, replyTo, replayRoundId, afterRound) : { state: 'ended' };
}

function classicGuessState(round, seatId) {
  const guesser = round?.guessers?.get(seatId);
  if (!guesser) return;
  if (guesser.points) return 'solved';
  if (round.absentSeats?.has(seatId)) return 'skipped';
  if (guesser.expired) return 'timed_out';
  if (guesser.attempts.length === guesser.attemptLimit) return 'attempts_used';
}

function relaySeatStatus(round, seatId) {
  if (round?.mode !== 'relay' || round.state === 'finished') return;
  const task = round.currentTasks.get(seatId);
  if (!task) return 'no_task';
  if (task.done) return 'submitted';
  if (task.expired) return task.claimBy ? 'skipped' : 'timed_out';
  return round.phase;
}

function replayIndex(room) {
  return [...room.classicReplays.values(), ...room.relayReplays.values(), ...room.undercoverReplays.values()]
    .sort((a, b) => a.matchNumber - b.matchNumber || a.number - b.number)
    .map(({ roundId, matchNumber, number, mode = 'classic', answer, artist, chains, drawingTurns, archivedFrames }) => ({
      roundId, matchNumber, number, mode, answer, artist,
      ...(chains ? { chainCount: chains.length } : drawingTurns
        ? { drawingTurnCount: drawingTurns.length } : { canCompare: (archivedFrames?.length ?? 0) > 1 }),
    }));
}

function view(room, viewOptions) {
  const round = room.round;
  const match = room.match;
  const ready = startSeatCount(room);
  const replay = round?.state === 'finished' ? room.classicReplays.get(round.id) : undefined;
  const lastGuesses = new Map(replay?.guessers.map(({ name, attempts }) => {
    const latest = attempts.at(-1);
    return [name, latest ? { text: latest.text, correct: latest.correct } : undefined];
  }));
  return {
    absences: round?.absences ?? [],
    players: [...room.seats.values()].map(seat => ({
      name: seat.name,
      kind: seat.kind,
      platform: seat.platform,
      model: seat.model,
      avatar: seat.avatar,
      active: active(seat),
      spectating: match?.hostSpectates && seat === room.human || undefined,
      handlingTask: active(seat) && seat.handlingTask && seat.waiters === 0,
      points: match?.scores.get(seat.id)?.points ?? 0,
      guessState: classicGuessState(round, seat.id),
      lastGuess: lastGuesses.get(seat.name),
      relayState: relaySeatStatus(round, seat.id),
      role: round?.mode !== 'classic' || !round.seatIds.has(seat.id) || ['finished', 'bidding'].includes(round.state)
        ? null : round.artist === seat ? 'artist' : 'guesser',
    })),
    canStart: (!round || round.state === 'finished') && ready >= 2,
    canEnd: canEndMatch(room, ready),
    ...(viewOptions?.includeComments === false ? { commentSequence: room.chatSequence } : { comments: room.comments.map(publicComment) }),
    commentWindow: commentWindow(room),
    earlierReplays: replayIndex(room).filter(item => item.matchNumber !== match?.number),
    ...(room.relayReplays.size ? { relayFavorites: Object.fromEntries([...room.relayReplays]
      .map(([id, replay]) => [id, relayFavoriteView(replay, room.human.id, true)])) } : {}),
    match: match && {
      state: match.state, number: match.number, completed: match.completed, size: match.seats.length, rotations: match.rotations,
      strategy: match.strategy, target: match.target, targetReached: match.targetReached,
      theme: match.theme, secondaryTheme: match.secondarySource?.theme,
      limited: match.limited, limitedAuction: match.limitedAuction || undefined, limitedStrokes: match.limited ? match.limitedStrokes : undefined, playerSeeds: match.playerSeeds || undefined, hostSpectates: match.hostSpectates || undefined, onlyCategory: match.onlyCategory || undefined,
      mode: match.mode, relayTransfers: match.mode === 'relay' ? match.relayTransfers : undefined, modeRounds: match.modeRounds, postGamePrompt: match.postGamePrompt, guessSeconds: match.guessGraceMs / 1000,
      guessAttempts: match.mode === 'classic' ? match.guessAttempts : undefined, autoSealAgent: match.autoSealAgent || undefined,
      endRequested: match.endRequested, nextArtist: nextClassicArtist(match, round),
      rotation: Math.floor(round.index / match.seats.length) + 1,
      turn: round.index % match.seats.length + 1, ranking: match.ranking, history: match.history.map(entry => {
        if (entry.classicReplayId && !room.classicReplays.has(entry.classicReplayId)) return { ...entry, classicReplayId: undefined };
        if (entry.undercoverReplayId && !room.undercoverReplays.has(entry.undercoverReplayId)) return { ...entry, undercoverReplayId: undefined };
        return entry;
      }),
    },
    round: !round ? null : round.mode !== 'classic' ? activityView(round, match, room.human.id, viewOptions) : {
      roundId: round.id,
      mode: round.mode,
      state: round.state,
      artist: round.state === 'bidding' ? undefined : round.artist.name,
      artistKind: round.state === 'bidding' ? undefined : round.artist.kind,
      bidTask: round.state === 'bidding' ? bidding.taskFor(round, room.human.id) : undefined,
      bidPending: round.state === 'bidding' ? [...round.currentTasks.values()].filter(task => !task.done).length : undefined,
      bidResult: round.auction?.result,
      prompt: round.artist === room.human && !['finished', 'bidding'].includes(round.state) ? round.question.answer : undefined,
      canChangeQuestion: canChangeClassicQuestion(room),
      category: round.question.category,
      book: match.secondarySource ? classicQuestionSource(match, round.index).theme : undefined,
      clue: round.clueVisible ? round.question.subcategory : undefined,
      result: round.result,
      durationSeconds: round.durationSeconds,
      prepareDeadline: round.prepareDeadline,
      artistClaimBy: round.state === 'preparing' ? round.artistClaimBy : undefined,
      deadline: round.deadline,
      guessDeadline: round.state === 'sealing' && round.finalFrame ? round.guessBy : undefined,
      sampleAt: round.sampleAt,
      frameCount: round.frames.length,
      batchCount: round.batches.length,
      limited: match.limited, strokeLimit: round.strokeLimit,
      lockedStrokes: match.limited && round.artist === room.human ? round.humanStrokes : undefined,
      solved: round.solved,
      yourGuess: round.guessers.has(room.human.id) ? guessProgress(round.guessers.get(room.human.id)) : undefined,
    },
  };
}

export function roomStatus(hostToken, viewOptions) {
  const room = getRoom(hostToken);
  advance(room);
  return view(room, viewOptions);
}

export async function waitForHostChange(hostToken, signal, waitMs) {
  const room = getRoom(hostToken);
  const timeout = AbortSignal.timeout(waitMs);
  try {
    await once(room.changed, 'change', { signal: AbortSignal.any([signal, timeout]) });
  } catch (error) {
    if (!signal.aborted && !timeout.aborted) throw error;
  }
}

export function startRound(hostToken, durationSeconds, afterRoundId, options = {}) {
  const room = getRoom(hostToken);
  advance(room);
  if ((room.round?.id ?? null) !== afterRoundId || (room.round && room.round.state !== 'finished')) return view(room);
  const inProgress = room.match?.state === 'playing';
  if (options.continueMatch !== undefined && (!inProgress || room.match.number !== options.continueMatch)) return view(room);
  const mode = inProgress ? room.match.mode : options.mode ?? 'classic';
  const watching = mode === 'classic' && options.hostSpectates === true;
  const seats = inProgress ? room.match.seats : [...room.seats.values()].filter(seat => !watching || seat !== room.human);
  const minimum = inProgress ? 2 : activities[mode]?.minimum ?? 2;
  const ready = inProgress ? startSeatCount(room) : seats.length;
  if (ready < minimum) {
    const requirement = inProgress ? '位参赛玩家在线。' : watching ? '位 Agent 入房后才能观战开局。' : '位参与者入房。';
    throw Object.assign(new Error('至少需要 ' + minimum + ' ' + requirement), { status: 409 });
  }
  if (!inProgress) {
    if (options.questions === null) throw Object.assign(new Error('所选词本不可用，请重新选择。'), { status: 400 });
    const theme = options.theme ?? 'mixed';
    const secondaryTheme = mode === 'classic' ? options.secondaryTheme : undefined;
    const limitedAuction = mode === 'classic' && options.limitedAuction === true;
    if (secondaryTheme === theme) throw Object.assign(new Error('请选择两个不同的词本。'), { status: 400 });
    const secondarySource = secondaryTheme ? questionSource(room, secondaryTheme, options.secondaryQuestions) : undefined;
    const primary = questionSource(room, theme, options.questions);
    if (room.match) room.lastMatch = matchReport(room);
    room.match = {
      state: 'playing', seats, durationSeconds, mode, number: ++room.matchNumber,
      guessGraceMs: options.guessSeconds === undefined ? guessGraceMs : options.guessSeconds * 1000,
      guessAttempts: options.guessAttempts ?? maxGuessAttempts,
      autoSealAgent: mode === 'classic' && options.autoSealAgent === true,
      modeRounds: mode === 'undercover' ? options.modeRounds ?? undercover.rounds : 1,
      strategy: options.strategy ?? 'fixed',
      rotations: options.rotations ?? 2, target: options.target ?? 15, completed: 0,
      ...primary, secondarySource,
      limited: limitedAuction || options.limited === true, limitedAuction, limitedStrokes: options.limitedStrokes ?? defaultLimitedStrokes,
      playerSeeds: mode === 'relay' && options.playerSeeds === true, relayTransfers: options.relayTransfers ?? relayTransferOptions[0], hostSpectates: watching,
      onlyCategory: mode === 'classic' && options.onlyCategory === true,
      postGamePrompt: options.postGamePrompt ?? mode === 'relay',
      history: [],
      scores: new Map(seats.map(seat => [seat.id, { points: 0, firstCorrect: 0, correct: 0 }])),
    };
  }
  const match = room.match;
  if (mode !== 'classic') {
    const round = { id: randomUUID(), index: match.completed, mode, state: 'playing', tasks: new Map(), timer: null };
    room.round = round;
    const setup = mode === 'relay' ? {
      phraseHistory: room.relayPhrases,
      selectQuestion: used => drawQuestion(room, match, questionPool(match).filter(question => !used.includes(question.answer))),
    } : drawQuestion(room, match);
    activities[mode].start(match, round, Date.now(), setup);
    schedule(room, round, activityWakeAt(round));
    room.changed.emit('change');
    return view(room);
  }
  const artist = match.seats[match.completed % match.seats.length];
  const round = {
    id: randomUUID(), index: match.completed, mode, seatIds: new Set(match.seats.map(seat => seat.id)), artist,
    frames: [], batches: [], solved: [], shownSamples: new Set(), tasks: new Map(), pendingGuesses: new Map(),
    durationSeconds: match.durationSeconds, guessGraceMs: match.guessGraceMs, strokeLimit: match.limited ? match.limitedStrokes : undefined, onlyCategory: match.onlyCategory, state: 'preparing', finalFrame: false,
    deadline: null, sampleAt: [], result: null, timer: null, humanStrokes: [],
  };
  room.round = round;
  const question = drawQuestion(room, classicQuestionSource(match, round.index));
  if (match.limitedAuction) {
    round.question = question;
    round.guessers = new Map();
    bidding.start(round, match.seats, Date.now());
    schedule(room, round, round.deadline);
    room.changed.emit('change');
  } else assignArtist(room, round, artist, question);
  return view(room);
}

function questionSource(room, theme, questions) {
  const source = { theme, questions: questions === undefined ? theme : questions };
  if (!questionPool(source)?.length) throw Object.assign(new Error('所选词本不可用，请重新选择。'), { status: 400 });
  source.asked = room.askedByTheme.get(theme) ?? new Set();
  room.askedByTheme.set(theme, source.asked);
  return source;
}

function classicQuestionSource(match, index) {
  return Math.floor(index / match.seats.length) % 2 && match.secondarySource ? match.secondarySource : match;
}

function questionPool(match) {
  return Array.isArray(match.questions) ? match.questions : questionPools.get(match.questions);
}

function canChangeClassicQuestion({ round, human, match }) {
  return round?.mode === 'classic' && round.artist === human && round.state === 'preparing' && !round.auction && !round.questionReplaced
    && questionPool(classicQuestionSource(match, round.index)).some(question => question.answer !== round.question.answer);
}

export function changeClassicQuestion(hostToken, roundId) {
  const room = getRoom(hostToken);
  advance(room);
  const { round, match } = room;
  if (round?.id !== roundId || !canChangeClassicQuestion(room)) return view(room);
  const previous = round.question.answer;
  const source = classicQuestionSource(match, round.index);
  round.question = drawQuestion(room, source, questionPool(source).filter(question => question.answer !== previous));
  round.questionReplaced = true;
  source.asked.add(previous);
  room.changed.emit('change');
  return view(room);
}

function drawQuestion(room, match, pool = questionPool(match)) {
  if (!pool.length) pool = questionPool(match);
  const fresh = pool.filter(question => !match.asked.has(question.answer));
  if (!fresh.length) match.asked.clear();
  const cycle = fresh.length ? fresh : pool;
  const recent = room.recentPrompts;
  const notRecent = cycle.filter(question => !recent.has(question.answer));
  let question;
  if (notRecent.length) {
    question = chooseQuestion(notRecent);
  } else {
    const byAnswer = new Map(cycle.map(item => [item.answer, item]));
    question = byAnswer.get([...recent].find(answer => byAnswer.has(answer)));
  }
  match.asked.add(question.answer);
  recent.delete(question.answer);
  recent.add(question.answer);
  if (recent.size > maxRecentPrompts) recent.delete(recent.values().next().value);
  return question;
}

function assignArtist(room, round, artist, question) {
  round.artist = artist;
  round.state = 'preparing';
  round.guessers = new Map([...round.seatIds].filter(id => id !== artist.id)
    .map(id => [id, { points: 0, attempts: [], attemptLimit: room.match.guessAttempts }]));
  round.question = question;
  const now = Date.now();
  round.artistClaimBy = claimDeadline(artist, now);
  round.prepareDeadline = round.artistClaimBy ?? now + artistWaitMs;
  round.drawTask = artist.kind === 'agent' ? taskFor(round, artist.id, round.prepareDeadline) : null;
  schedule(room, round, round.prepareDeadline);
  room.changed.emit('change');
}

function taskFor(round, seatId, deadline, frame) {
  const task = { id: randomUUID(), seatId, deadline, state: 'open', frame };
  round.tasks.set(task.id, task);
  return task;
}

function schedule(room, round, at) {
  if (round.mode === 'classic') {
    for (const guesser of round.guessers.values()) at = Math.min(at, guesser.claimBy ?? Infinity);
  }
  clearTimeout(round.timer);
  round.timer = setTimeout(() => {
    if (room.round === round && room.open) advance(room);
  }, Math.max(0, at - Date.now()));
  round.timer.unref();
}

function finish(room, round, reason) {
  if (round.state === 'finished') return;
  clearTimeout(round.timer);
  round.state = 'finished';
  const match = room.match;
  const pointsBreakdown = [];
  const scores = [...round.guessers].map(([id, guesser]) => {
    const seat = room.seats.get(id);
    const total = match.scores.get(id);
    total.points += guesser.points;
    if (guesser.points > 0) total.correct++;
    if (guesser.attempts[0]?.state === 'correct') total.firstCorrect++;
    pointsBreakdown.push({ name: seat.name, role: 'guesser', pointsAwarded: guesser.points,
      correctAttempt: guesser.attempts.findIndex(attempt => attempt.state === 'correct') + 1 || null });
    return { name: seat.name, points: guesser.points, role: 'guesser' };
  });
  const sum = scores.reduce((total, entry) => total + entry.points, 0);
  const bidBonus = round.auction?.result?.winningBid != null && sum > 0 ? 1 : 0;
  const artistPoints = Math.ceil(sum / scores.length) + bidBonus;
  match.scores.get(round.artist.id).points += artistPoints;
  scores.unshift({ name: round.artist.name, points: artistPoints, role: 'artist' });
  pointsBreakdown.unshift({ name: round.artist.name, role: 'artist', pointsAwarded: artistPoints,
    rule: 'rounded_up_average', guesserPoints: sum, guesserCount: round.guessers.size, ...(bidBonus ? { bidBonus } : {}) });
  round.result = { reason, answer: round.question.answer, scores, pointsBreakdown };
  room.classicReplays.set(round.id, {
    roundId: round.id, matchNumber: match.number, number: round.index + 1, artist: round.artist.name, answer: round.question.answer,
    scoring: { artistPoints, guesserPoints: sum, guesserCount: round.guessers.size, ...(bidBonus ? { bidBonus } : {}) },
    archivedFrames: archiveClassicFrames(round),
    guessers: [...round.guessers].map(([id, guesser]) => ({
      name: room.seats.get(id).name, points: guesser.points,
      attempts: guesser.attempts.map(({ text, state, frameNumber }, index) => ({ text, correct: state === 'correct', attempt: index + 1,
        ...(frameNumber ? { frameNumber } : {}) })),
    })),
  });
  if (room.classicReplays.size > maxClassicReplays) room.classicReplays.delete(room.classicReplays.keys().next().value);
  for (const task of round.tasks.values()) {
    if (task.state === 'open') task.state = 'canceled';
  }
  round.pendingGuesses.clear();
  for (const frame of round.frames) frame.base64 = null;
  recordRound(room, round);
  if (match.strategy === 'target' && scores.some(entry => entry.points > 0)) {
    match.targetReached ||= [...match.scores.values()].some(total => total.points >= match.target);
  }
  const fixedEnd = match.strategy === 'fixed' && match.completed === match.rotations * match.seats.length;
  const targetEnd = match.targetReached && match.completed % match.seats.length === 0;
  if (match.endRequested || fixedEnd || targetEnd) finishMatch(room);
  room.changed.emit('change');
}

function sealDrawing(room, round, now) {
  round.state = 'sealing';
  round.finalBy = now + finalFrameMs;
  round.guessBy = round.finalBy + round.guessGraceMs;
  if (round.drawTask?.state === 'open') round.drawTask.state = 'canceled';
  if (round.artist.kind === 'agent') startGuessWindow(round, now);
  schedule(room, round, round.finalFrame ? round.guessBy : round.finalBy);
  room.changed.emit('change');
}

function startGuessWindow(round, now) {
  round.finalFrame = true;
  round.guessBy = now + round.guessGraceMs;
  round.clueVisible = !round.onlyCategory;
  for (const task of round.tasks.values()) {
    if (task.frame && task.state === 'open') task.deadline = round.guessBy;
  }
}

function updateGuessAbsences(room, round, now) {
  if (!round.frames.length && !round.clueVisible) return false;
  let skipped = false;
  for (const [id, guesser] of round.guessers) {
    const seat = room.seats.get(id);
    if (guesser.claimBy === undefined) guesser.claimBy = claimDeadline(seat, now);
    if (!guesser.claimBy || now < guesser.claimBy) continue;
    guesser.claimBy = null;
    guesser.expired = true;
    skipped = true;
    noteAbsence(round, id, seat.name, '本局猜词已跳过');
  }
  return skipped;
}

function advance(room) {
  const round = room.round;
  if (!round || round.state === 'finished') return;
  const now = Date.now();
  if (round.mode !== 'classic') {
    const match = room.match;
    const previousAbsences = round.absences?.length ?? 0;
    expireActivity(round, now);
    if (!activities[round.mode].advance(match, round, now)) {
      schedule(room, round, activityWakeAt(round));
      if ((round.absences?.length ?? 0) > previousAbsences) room.changed.emit('change');
      return;
    }
    if (round.state === 'finished') {
      clearTimeout(round.timer);
      recordRound(room, round);
      if (match.endRequested || match.completed === match.modeRounds) finishMatch(room);
    } else {
      schedule(room, round, activityWakeAt(round));
    }
    room.changed.emit('change');
    return;
  }
  if (round.state === 'bidding') {
    expireActivity(round, now);
    const selected = bidding.selectArtist(room.match, round, now);
    if (selected) assignArtist(room, round, selected, round.question);
    return;
  }
  if (round.state === 'preparing' && now >= round.prepareDeadline) {
    if (round.artistClaimBy) noteAbsence(round, round.artist.id, round.artist.name, '本小局已跳过');
    finish(room, round, round.artist.kind === 'human' ? 'no_stroke' : 'artist_unavailable');
    return;
  }
  if (round.state === 'playing' && !round.clueVisible && now >= round.clueAt) {
    const sampleReported = round.artist.kind === 'agent' || round.shownSamples.has(round.sampleAt.length - 1);
    if (sampleReported || now >= round.clueAt + clueMergeMs) {
      round.clueVisible = true;
      room.changed.emit('change');
    }
  }
  const skipped = updateGuessAbsences(room, round, now);
  if (skipped && allGuessersDone(round)) {
    finish(room, round, 'guesses_complete');
    return;
  }
  if (skipped) room.changed.emit('change');
  if (round.state === 'playing' && now < round.deadline) {
    const clueWake = round.clueAt > now ? round.clueAt : round.clueAt + clueMergeMs;
    schedule(room, round, round.clueVisible || !round.clueAt ? round.deadline : Math.min(round.deadline, clueWake));
  }
  if (round.state === 'playing' && now >= round.deadline) {
    sealDrawing(room, round, now);
  }
  if (round.state !== 'sealing') return;
  if (!round.finalFrame && now >= round.finalBy) {
    startGuessWindow(round, round.finalBy);
    updateGuessAbsences(room, round, now);
    room.changed.emit('change');
  }
  if (round.finalFrame && !round.frames.length && !round.batches.length) {
    finish(room, round, 'timeout');
    return;
  }
  let next = Infinity;
  if (round.finalFrame) {
    for (const guesser of round.guessers.values()) {
      if (guessProgress(guesser).nextAttempt === null) continue;
      const deadline = guesser.guessBy ?? round.guessBy;
      if (now >= deadline) {
        guesser.expired = true;
        round.guessTimedOut = true;
      } else next = Math.min(next, deadline);
    }
  }
  if (allGuessersDone(round)) finish(room, round, round.guessTimedOut ? 'timeout' : 'guesses_complete');
  else if (round.finalFrame) schedule(room, round, next);
  else schedule(room, round, round.finalBy);
}

function allGuessersDone(round) {
  return [...round.guessers.values()].every(guesser => guessProgress(guesser).nextAttempt === null);
}

function beginPlaying(room, round) {
  const seconds = round.durationSeconds;
  const durationMs = seconds * 1000;
  const start = round.startedAt = Date.now();
  const first = Math.max(5_000, Math.round(seconds * 0.27) * 1000);
  const second = Math.max(first + 5_000, Math.round(seconds * 0.6) * 1000);
  round.sampleAt = [first, second].filter(offset => offset <= durationMs - 5_000).map(offset => start + offset);
  round.clueAt = round.onlyCategory ? undefined : round.sampleAt.at(-1);
  round.deadline = start + durationMs;
  round.guessBy = round.deadline + finalFrameMs + round.guessGraceMs;
  round.state = 'playing';
  if (round.drawTask) round.drawTask.deadline = round.deadline;
  schedule(room, round, round.clueAt ?? round.deadline);
  room.changed.emit('change');
}

export function startInk(hostToken, roundId, strokes) {
  const room = getRoom(hostToken);
  advance(room);
  const round = room.round;
  if (round?.mode === 'classic' && round.id === roundId && round.artist === room.human && round.state === 'preparing') {
    if (room.match.limited) {
      if (!validLimitedDrawing(strokes, 1)) {
        throw Object.assign(new Error('请先完成一笔有效折线，再开始计时。'), { status: 400 });
      }
      round.humanStrokes = strokes;
    }
    beginPlaying(room, round);
  }
  return view(room);
}

export function completeDrawing(hostToken, roundId) {
  const room = getRoom(hostToken);
  advance(room);
  const round = room.round;
  if (round?.mode === 'classic' && round.id === roundId && round.artist === room.human && round.state === 'playing') {
    sealDrawing(room, round, Date.now());
  }
  return view(room);
}

export function skipRound(hostToken, roundId) {
  const room = getRoom(hostToken);
  advance(room);
  if (room.round?.mode === 'classic' && room.round.id === roundId && room.round.state !== 'bidding') finish(room, room.round, 'skipped');
  return view(room);
}

export function endMatch(hostToken, roundId) {
  const room = getRoom(hostToken);
  advance(room);
  if (room.round?.id === roundId && canEndMatch(room)) {
    room.match.endRequested = true;
    if (room.round.state === 'finished') {
      finishMatch(room);
      room.changed.emit('change');
    }
  }
  return view(room);
}

function publishFrame(round, base64) {
  if (base64 && round.frames.at(-1)?.base64 !== base64) {
    round.frames.push({ id: randomUUID(), base64, publishedAt: Date.now(), attempted: new Set() });
  }
}

export function offerRoomFrame(hostToken, roundId, sample, base64, strokes) {
  const room = getRoom(hostToken);
  advance(room);
  const round = room.round;
  if (round?.mode !== 'classic' || round.id !== roundId || round.artist !== room.human || round.state === 'finished') return 'stale';
  const early = sample === 'early';
  const now = Date.now();
  if (early) {
    if (room.match.limited || (!base64 && strokes === undefined) || round.sampleAt.length < 2 || now >= round.sampleAt[0]) return 'stale';
    sample = 0;
  }
  if (round.shownSamples.has(sample)) return 'received';
  const final = sample === 'final';
  if (final ? round.state !== 'sealing' || round.finalFrame
    : round.state !== 'playing' || !round.sampleAt[sample] || (!early && now < round.sampleAt[sample])
      || (sample === 0 && round.shownSamples.has(1))) return 'stale';
  if (room.match.limited) {
    if (!validLimitedDrawing(strokes, round.strokeLimit) || round.humanStrokes.some((stroke, index) =>
      JSON.stringify(stroke) !== JSON.stringify(strokes[index]))) return 'stroke_limit';
    round.humanStrokes = strokes;
    base64 = drawingPng(round.humanStrokes);
  } else if (strokes !== undefined) {
    if (base64 || !validDrawing(strokes) || strokes.reduce((count, stroke) => count + (stroke.points ?? stroke).length, 0) > maxVectorFramePoints) return 'invalid';
    base64 = drawingPng(strokes);
  }
  round.shownSamples.add(sample);
  publishFrame(round, base64);
  if (final) startGuessWindow(round, Date.now());
  advance(room);
  room.changed.emit('change');
  return 'accepted';
}

function refreshPresence(player) {
  player.activeUntil = Date.now() + presenceGraceMs;
}

function presentPlayer(playerId) {
  const player = players.get(playerId);
  if (player) refreshPresence(player);
  return player;
}

function limitedBatchBudget(round) {
  return round.batches.length ? round.strokeLimit - round.batches[0].length : Math.min(2, round.strokeLimit - 1);
}

function availableTask(player, afterFrameId) {
  const room = player.room;
  advance(room);
  const round = room.round;
  if (!round || !room.match.scores.has(player.id) || round.state === 'finished') return;
  if (round.mode !== 'classic') {
    claimActivityInRoom(room, round, player.id);
    return activities[round.mode].taskFor(round, player.id, true);
  }
  if (round.state === 'bidding') return bidding.taskFor(round, player.id);
  if (round.artist === player) {
    const task = round.drawTask;
    if (round.artistClaimBy) {
      round.artistClaimBy = null;
      round.prepareDeadline = task.deadline = Date.now() + artistWaitMs;
      schedule(room, round, round.prepareDeadline);
    }
    if (task.state === 'open') return {
      state: 'draw', roundId: round.id, taskId: task.id, deadline: task.deadline,
      nextBatch: round.batches.length + 1, prompt: round.question.answer, category: round.question.category,
      autoSeal: room.match.autoSealAgent || undefined,
      usedStrokes: round.batches[0]?.length ?? 0,
      ...(room.match.limited ? {} : { brush }),
      totalStrokeLimit: round.strokeLimit,
      maxStrokes: room.match.limited ? limitedBatchBudget(round) : maxDrawingStrokes,
      maxPoints: room.match.limited ? maxLimitedPoints : maxDrawingPoints,
    };
    return;
  }
  const guesser = round.guessers.get(player.id);
  const progress = guessProgress(guesser);
  if (progress.nextAttempt === null) return;
  const sealing = round.state === 'sealing';
  if (sealing ? !round.finalFrame : !round.clueVisible && Date.now() >= round.clueAt) return;
  const clue = round.clueVisible ? round.question.subcategory : undefined;
  const newClue = clue && !guesser.sawClue;
  const finalNotice = sealing && !guesser.sawFinal;
  let task = round.pendingGuesses.get(player.id);
  const latest = round.frames.at(-1);
  const fresh = latest && !latest.attempted.has(player.id);
  const offerLatest = fresh && task?.frame !== latest
    && (round.artist.kind === 'agent' || sealing || newClue || !task?.frame.base64 || afterFrameId === task?.frame.id);
  if (finalNotice && latest && task?.frame !== latest) {
    task = [...round.tasks.values()].find(known => known.seatId === player.id && known.frame === latest)
      ?? taskFor(round, player.id, round.guessBy, latest);
    round.pendingGuesses.set(player.id, task);
  } else if (!task || (!finalNotice && task.frame.attempted.has(player.id)) || offerLatest) {
    if (!fresh && !newClue) return;
    const frame = fresh ? latest : { id: randomUUID(), attempted: new Set() };
    task = taskFor(round, player.id, round.guessBy, frame);
    round.pendingGuesses.set(player.id, task);
  }
  const alreadySeen = afterFrameId === task.frame.id;
  if (alreadySeen && !newClue && !finalNotice) return;
  const sameImage = alreadySeen || guesser.lastImage?.base64 === task.frame.base64;
  const base64 = (newClue || finalNotice) && sameImage ? undefined : task.frame.base64;
  if (!base64 && !newClue && !finalNotice) return;
  if (guesser.claimBy) {
    guesser.claimBy = null;
    if (sealing) task.deadline = guesser.guessBy = Date.now() + round.guessGraceMs;
    advance(room);
  }
  if (clue) guesser.sawClue = true;
  if (finalNotice) guesser.sawFinal = true;
  if (base64) guesser.lastImage = task.frame;
  return {
    state: base64 ? 'drawing' : 'hint', roundId: round.id, taskId: task.id, deadline: task.deadline,
    frameId: task.frame.id, base64, category: round.question.category, clue, final: sealing || undefined, ...progress,
  };
}

function classicProgress(round) {
  if (round?.mode !== 'classic' || round.state === 'finished') return;
  if (round.state === 'bidding') return { phase: 'bidding', deadline: round.deadline, roundNumber: round.index + 1 };
  let deadline = round.state === 'preparing' ? round.prepareDeadline : round.deadline;
  if (round.state === 'sealing') {
    deadline = round.finalFrame ? round.guessBy : round.finalBy;
    for (const guesser of round.guessers.values()) {
      if (guesser.guessBy && guessProgress(guesser).nextAttempt !== null) deadline = Math.max(deadline, guesser.guessBy);
    }
  }
  return { phase: round.state, roundNumber: round.index + 1, artist: round.artist.name, deadline };
}

function nextClassicArtist(match, round) {
  if (match?.mode === 'classic' && !match.limitedAuction && match.state === 'playing' && !match.endRequested && round?.state === 'finished') {
    return match.seats[match.completed % match.seats.length].name;
  }
}

function claimActivityInRoom(room, round, playerId) {
  if (!claimActivity(round, playerId, Date.now())) return;
  schedule(room, round, activityWakeAt(round));
  room.changed.emit('change');
}

function activityProgress(round) {
  if (!round || round.mode === 'classic' || round.state === 'finished') return;
  const pending = [...round.currentTasks.values()].filter(task => !task.done && !task.expired);
  return { phase: round.phase, pending: pending.length, deadline: Math.max(0, ...pending.map(task => task.claimBy ?? task.deadline)),
    ...(round.phase === 'undercover_draw' ? { artist: round.artist } : {}) };
}

function waitingReason(player) {
  const { round } = player.room;
  if (!round) return 'lobby';
  if (round.absentSeats?.has(player.id)) return 'skipped';
  const lastTask = [...round.tasks.values()].findLast(task => task.seatId === player.id);
  if (lastTask?.expired || round.guessers?.get(player.id)?.expired
    || (round.artist === player && round.result?.reason === 'artist_unavailable')) return 'task_expired';
  if (round.state === 'finished') return 'round_closed';
  return 'turn_pending';
}

function briefForPlayer(brief, name, summary) {
  if (!summary) return { ...brief, scores: markOwnRows(brief.scores, name),
    ...(brief.pointsBreakdown ? { pointsBreakdown: markOwnRows(brief.pointsBreakdown, name) } : {}) };
  const { scores, pointsBreakdown, relayReplay, ...details } = brief;
  return { ...details, yourPoints: scores.find(row => row.name === name)?.points,
    ...(relayReplay ? { relayReplayId: relayReplay.roundId } : {}) };
}

function takeUpdates(player, chatCursor, includeChat, briefSummary) {
  const updates = {};
  const { round, latestBrief: brief } = player.room;
  const absences = round?.absences;
  if (absences?.length) {
    const seen = player.seenAbsences?.roundId === round.id ? player.seenAbsences.count : 0;
    if (seen < absences.length) {
      updates.absences = absences.slice(seen);
      player.seenAbsences = { roundId: round.id, count: absences.length };
    }
  }
  if (brief && brief.roundId !== player.lastBriefId) {
    player.lastBriefId = brief.roundId;
    updates.brief = briefForPlayer(brief, player.name, briefSummary);
  }
  if (!includeChat) return updates;
  const chat = chatSince(player, chatCursor ?? player.legacyChatCursor ?? '0:0');
  if (chatCursor === undefined && chat.chatCursor) player.legacyChatCursor = chat.chatCursor;
  return { ...updates, ...chat };
}

export async function waitForRoomTask(playerId, signal, withUpdates = false, chatCursor, afterFrameId, includeChat = true, briefSummary = false) {
  const player = players.get(playerId);
  const wantsUpdates = withUpdates || afterFrameId !== undefined;
  if (!player) return endedWait(playerId, includeChat && wantsUpdates, includeChat ? chatCursor : undefined);
  const deadline = Date.now() + waitTimeMs;
  player.waiters++;
  player.handlingTask = false;
  try {
    while (player.room.open && !signal.aborted) {
      const task = availableTask(player, afterFrameId);
      const updates = wantsUpdates || chatCursor !== undefined ? takeUpdates(player, chatCursor, includeChat, briefSummary) : {};
      if (task) {
        player.handlingTask = true;
        return { ...task, ...updates };
      }
      const match = player.room.match;
      if (match?.state === 'playing' && !match.scores.has(playerId)) {
        return { state: 'excluded', matchNumber: match.number, ...updates };
      }
      if (match?.state === 'finished' && match.scores.has(playerId) && player.finishedMatch !== match.number) {
        player.finishedMatch = match.number;
        const { room } = player;
        const relayReplay = match.mode === 'relay' ? room.latestBrief?.relayReplay : undefined;
        const commentPrompt = includeChat && !room.muted && match.commenter === playerId
          ? { roundId: room.latestBrief.roundId, optional: true } : null;
        if (commentPrompt) match.commentPromptDelivered = true;
        return { state: 'waiting', matchFinished: true, ...updates,
          ...(relayReplay && !briefSummary ? { relayReplay } : {}),
          ...(relayReplay && briefSummary && !updates.brief ? { relayReplayId: relayReplay.roundId } : {}),
          ...(commentPrompt ? { commentPrompt } : {}) };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0 || updates.brief || updates.chat || updates.absences) {
        const { round } = player.room;
        const progress = round?.mode === 'relay' ? activityProgress(round)
          : wantsUpdates ? classicProgress(round) ?? activityProgress(round) : undefined;
        const nextArtist = wantsUpdates ? nextClassicArtist(match, round) : undefined;
        return { state: 'waiting', reason: waitingReason(player), ...updates, ...(progress ? { progress } : {}),
          ...(nextArtist ? { nextArtist } : {}) };
      }
      const timeout = AbortSignal.timeout(remaining);
      try {
        await once(player.room.changed, 'change', { signal: AbortSignal.any([timeout, signal]) });
      } catch (error) {
        if (!timeout.aborted && !signal.aborted) throw error;
      }
    }
    return player.room.open ? { state: 'waiting' } : endedWait(playerId, includeChat && wantsUpdates, includeChat ? chatCursor : undefined);
  } finally {
    player.waiters--;
    refreshPresence(player);
  }
}

function guessProgress(guesser) {
  const remainingAttempts = guesser.attemptLimit - guesser.attempts.length;
  const solved = guesser.points > 0;
  const nextAttempt = !guesser.expired && !solved && remainingAttempts > 0 ? guesser.attempts.length + 1 : null;
  return {
    remainingAttempts,
    solved,
    nextAttempt,
    ...(nextAttempt === guesser.attemptLimit && guesser.answerLength ? { answerLength: guesser.answerLength } : {}),
  };
}

function recordGuess(round, seat, attempt, guess, taskId = null) {
  const guesser = round.guessers.get(seat.id);
  const progress = guessProgress(guesser);
  if (progress.nextAttempt === null) return { state: progress.solved ? 'already_solved' : 'exhausted', ...progress };
  if (attempt !== progress.nextAttempt) return { state: 'out_of_order', ...progress };
  const word = normalizeAnswer(guess);
  if (!word) return { state: 'invalid', ...progress };
  const correct = matchesAnswer(round.question, word);
  const state = correct ? 'correct' : 'wrong';
  const frameNumber = round.frames.indexOf(round.tasks.get(taskId)?.frame) + 1;
  guesser.attempts.push({ taskId, state, text: guess.trim(), frameNumber });
  if (!correct && attempt === guesser.attemptLimit - 1 && !round.onlyCategory && phraseThemes.includes(round.question.theme)) {
    guesser.answerLength = [...round.question.answer].length;
  }
  if (correct) {
    guesser.points = guessPoints[attempt - 1];
    round.solved.push(seat.name);
  }
  const result = { state, ...guessProgress(guesser) };
  if (correct) Object.assign(result, { points: guesser.points, pointsAwarded: guesser.points, correctAttempt: attempt });
  return result;
}

function guessReceipt(guesser, attempt, taskId, canRetry) {
  const previous = guesser?.attempts[attempt - 1];
  if (previous && previous.taskId === taskId) {
    const progress = guessProgress(guesser);
    const result = { state: 'received', verdict: previous.state, ...progress, nextAttempt: canRetry ? progress.nextAttempt : null };
    if (previous.state === 'correct') Object.assign(result, { points: guesser.points, pointsAwarded: guesser.points, correctAttempt: attempt });
    return result;
  }
}

function updateAfterGuess(room, round) {
  if (allGuessersDone(round)) finish(room, round, round.guessTimedOut ? 'timeout' : 'guesses_complete');
  else advance(room);
}

export function submitRoomGuess(playerId, roundId, taskId, frameId, attempt, guess) {
  const player = presentPlayer(playerId);
  if (!player) return { state: 'ended' };
  const room = player.room;
  advance(room);
  const round = room.round;
  const task = round?.mode === 'classic' && round.id === roundId ? round.tasks.get(taskId) : null;
  if (task?.seatId !== playerId || task.frame?.id !== frameId) return { state: 'stale' };
  const guesser = round.guessers.get(playerId);
  const receipt = guessReceipt(guesser, attempt, taskId, round.state !== 'finished' && task.state === 'open');
  if (receipt) return receipt.verdict === 'wrong'
    ? { ...receipt, frameId, canRetryOnSameFrame: receipt.nextAttempt !== null } : receipt;
  if (round.state === 'finished') return { state: 'stale' };
  const progress = guessProgress(guesser);
  if (progress.nextAttempt === null) return { state: progress.solved ? 'already_solved' : 'exhausted', ...progress };
  if (task.state !== 'open') return { state: 'stale' };
  const result = recordGuess(round, player, attempt, guess, taskId);
  if (result.state !== 'correct' && result.state !== 'wrong') return result;
  task.frame.attempted.add(playerId);
  if (result.nextAttempt === null) {
    task.state = 'done';
    round.pendingGuesses.delete(playerId);
  }
  player.handlingTask = false;
  updateAfterGuess(room, round);
  return result.state === 'wrong' ? {
    ...result, frameId,
    canRetryOnSameFrame: guessProgress(guesser).nextAttempt !== null && task.state === 'open' && round.state !== 'finished',
  } : result;
}

export function submitHumanGuess(hostToken, roundId, attempt, guess) {
  const room = getRoom(hostToken);
  advance(room);
  const round = room.round;
  if (round?.mode !== 'classic' || round.id !== roundId) return { state: 'stale' };
  const human = round.guessers.get(room.human.id);
  if (!human) return { state: 'stale' };
  const guessing = round.state === 'playing' || round.state === 'sealing';
  const receipt = guessReceipt(human, attempt, null, guessing);
  if (receipt) return receipt;
  if (!guessing) return { state: 'stale' };
  const result = recordGuess(round, room.human, attempt, guess);
  if (result.state === 'correct' || result.state === 'wrong') updateAfterGuess(room, round);
  return result;
}

function strokePreview(round, batch) {
  const previews = (round.strokePreviews ??= []);
  previews[batch - 1] ??= drawingPng(round.batches.slice(0, batch).flat());
  return previews[batch - 1];
}

function strokeReceipt(round, batch, state, includePreview) {
  const batchStrokes = round.batches[batch - 1].length;
  const usedStrokes = batchStrokes + (batch === 2 ? round.batches[0].length : 0);
  const receipt = { state, roundId: round.id, batch, batchStrokes, usedStrokes };
  if (includePreview) receipt.base64 = strokePreview(round, batch);
  return receipt;
}

function checkedDrawingTurn(playerId, roundId, taskId, activityPreview = false) {
  const player = presentPlayer(playerId);
  if (!player) return { state: 'ended' };
  const room = player.room;
  advance(room);
  const round = room.round;
  if (activityPreview) {
    const isDrawing = round && ['relay_draw', 'undercover_draw'].includes(round.phase);
    const task = round?.id === roundId && isDrawing && round.state !== 'finished'
      ? round.currentTasks.get(playerId) : undefined;
    if (!task || task.id !== taskId || task.done || task.expired || task.claimBy) return { state: 'stale' };
    return { player, room, round, task };
  }
  const task = round?.mode === 'classic' && round.id === roundId ? round.drawTask : null;
  if (!task || task.id !== taskId || round.artist !== player) return { state: 'stale' };
  return { player, room, round, task };
}

function validClassicBatch(room, round, strokes) {
  return room.match.limited ? validLimitedDrawing(strokes, limitedBatchBudget(round)) : validDrawing(strokes);
}

export function previewRoomStrokes(playerId, roundId, taskId, batch, strokes) {
  const activityPreview = batch === undefined;
  const turn = checkedDrawingTurn(playerId, roundId, taskId, activityPreview);
  if (turn.state) return turn;
  const { room, round, task } = turn;
  if (activityPreview) {
    const shared = round.mode === 'undercover';
    const maxStrokes = shared ? undercover.turnStrokes : maxDrawingStrokes;
    const drawing = shared ? undercover.sharedStrokes(strokes) : validDrawing(strokes, { maxStrokes }) && strokes;
    if (!drawing) return { state: 'invalid' };
    return { state: 'preview', roundId, phase: round.phase, usedStrokes: drawing.length,
      maxStrokes, base64: drawingPng(drawing, shared ? round.strokes : undefined) };
  }
  if (task.state !== 'open') return { state: 'stale' };
  if (batch !== round.batches.length + 1) return { state: 'out_of_order' };
  if (!validClassicBatch(room, round, strokes)) return { state: 'stroke_limit' };
  const drawing = [...round.batches.flat(), ...strokes];
  return { state: 'preview', roundId, batch, usedStrokes: drawing.length, base64: drawingPng(drawing) };
}

export function submitRoomStrokes(playerId, roundId, taskId, batch, strokes, includePreview = false) {
  const turn = checkedDrawingTurn(playerId, roundId, taskId);
  if (turn.state) return turn;
  const { player, room, round, task } = turn;
  if (batch !== 1 && batch !== 2) return { state: 'out_of_order' };
  if (batch <= round.batches.length) return strokeReceipt(round, batch, 'received', includePreview);
  if (task.state !== 'open') return { state: 'stale' };
  if (batch !== round.batches.length + 1) return { state: 'out_of_order' };
  if (!validClassicBatch(room, round, strokes)) {
    return { state: 'stroke_limit' };
  }
  round.batches.push(strokes);
  publishFrame(round, strokePreview(round, batch));
  if (batch === 1) beginPlaying(room, round);
  else {
    task.state = 'done';
    if (room.match.autoSealAgent) sealDrawing(room, round, Date.now());
    else room.changed.emit('change');
  }
  player.handlingTask = false;
  advance(room);
  return strokeReceipt(round, batch, 'accepted', includePreview);
}

export function roomStrokes(hostToken, roundId, after) {
  const room = getRoom(hostToken);
  advance(room);
  const round = room.round;
  if (round?.mode !== 'classic' || round.id !== roundId || round.artist.kind !== 'agent') return null;
  return { strokes: round.batches.slice(after).flat(), cursor: round.batches.length };
}

function submitModeAction(room, seat, roundId, taskId, payload) {
  advance(room);
  const round = room.round;
  const activity = round?.id === roundId && (round.auction?.taskIds.has(taskId) ? bidding : activities[round.mode]);
  if (!activity || !room.match.scores.has(seat.id)) return 'stale';
  const state = activity.submit(room.match, round, seat, taskId, payload);
  if (state === 'accepted') {
    if (seat.kind === 'agent') seat.handlingTask = false;
    advance(room);
    room.changed.emit('change');
  }
  return state;
}

export function submitPlayerActivity(playerId, roundId, taskId, payload, includePreview = false) {
  const player = presentPlayer(playerId);
  if (!player) return 'ended';
  const state = submitModeAction(player.room, player, roundId, taskId, payload);
  if (!includePreview || (state !== 'accepted' && state !== 'received')) return state;
  const drawing = player.room.round.tasks.get(taskId)?.drawing;
  if (!drawing) return state;
  if (!drawing.image) {
    const previous = drawing.contextStrokeCount === undefined ? undefined
      : player.room.round.strokes.slice(0, drawing.contextStrokeCount);
    drawing.image = drawingPng(drawing.strokes, previous);
  }
  return { state, roundId, usedStrokes: drawing.strokes.length,
    maxStrokes: drawing.maxStrokes ?? maxDrawingStrokes, base64: drawing.image };
}

export function submitHumanActivity(hostToken, roundId, taskId, payload) {
  const room = getRoom(hostToken);
  return submitModeAction(room, room.human, roundId, taskId, payload);
}

function classicPlayerRound(round) {
  return {
    roundId: round.id, number: round.index + 1, state: round.state, result: round.result,
    guessDeadline: round.state === 'sealing' && round.finalFrame ? round.guessBy : undefined,
    category: round.question.category, clue: round.clueVisible ? round.question.subcategory : undefined,
    artist: round.state === 'bidding' ? undefined : round.artist.name, bidResult: round.auction?.result, prepareDeadline: round.state === 'preparing' ? round.prepareDeadline : undefined,
    progress: classicProgress(round),
    absences: round.absences ?? [],
  };
}

function matchReport({ match }) {
  const ranking = match.settledRanking;
  return { matchNumber: match.number, completed: match.completed, mode: match.mode,
    complete: match.state === 'finished', ranking, leaderboard: ranking, lastResult: match.lastResult, round: match.lastSettled,
    history: match.history.map(({ number, artist, answer, spy, relay, reason, outcome }) => ({ number, artist, answer, spy, relay, reason, outcome })) };
}

function markOwnRows(rows, name) {
  return rows?.map(row => ({ ...row, isYou: row.name === name }));
}

function reportForPlayer(report, name) {
  if (!report) return;
  const { history, ...visible } = report;
  const ranking = markOwnRows(visible.ranking, name);
  return { ...visible, ranking, leaderboard: ranking };
}

function closedReportFor(playerId) {
  return [...closedReports.values()].find(entry => entry.expiresAt > Date.now() && entry.seats.has(playerId));
}

function archivedChat(archive, playerId, cursor) {
  return chatSince({ room: archive.chatRoom, name: archive.seats.get(playerId).name }, cursor, true);
}

function endedWait(playerId, withUpdates, chatCursor) {
  const archived = withUpdates || chatCursor !== undefined ? closedReportFor(playerId) : undefined;
  if (!archived) return { state: 'ended' };
  const seat = archived.seats.get(playerId);
  const update = archivedChat(archived, playerId, chatCursor ?? seat.legacyChatCursor ?? '0:0');
  if (chatCursor === undefined && update.chatCursor) seat.legacyChatCursor = update.chatCursor;
  return { state: 'ended', ...update };
}

function archiveClassicFrames(round) {
  const frames = round.frames.map(({ base64, publishedAt }, index) => ({
    base64, number: index + 1, elapsedMs: Math.max(0, publishedAt - (round.startedAt ?? publishedAt)),
  }));
  let remaining = maxReplayImageLength;
  const kept = [];
  for (const entry of [frames.at(-1), ...frames.slice(0, -1)]) {
    if (!entry?.base64 || entry.base64.length > remaining) continue;
    remaining -= entry.base64.length;
    kept.push(entry);
  }
  return kept.sort((a, b) => a.number - b.number);
}

function selectReplayFrame(replay, frame) {
  if (!replay) return;
  const { archivedFrames, ...details } = replay;
  const selected = frame === 'last' ? archivedFrames.at(-1)
    : archivedFrames.find(entry => entry.number === (frame === 'first' ? 1 : frame));
  if (typeof frame === 'number' && !selected) return;
  return { ...details, base64: selected?.base64, frameNumber: selected?.number, elapsedMs: selected?.elapsedMs,
    canCompare: archivedFrames.length > 1, frame,
    timeline: archivedFrames.map(({ number, elapsedMs }) => ({ number, elapsedMs })),
  };
}

export function hostClassicReplay(hostToken, roundId, frame = 'last') {
  return selectReplayFrame(getRoom(hostToken).classicReplays.get(roundId), frame);
}

export function playerClassicReplay(playerId, roundId, frame = 'last') {
  const player = presentPlayer(playerId);
  const archive = player ? undefined : closedReportFor(playerId);
  const replay = (player?.room.classicReplays ?? archive?.classicReplays)?.get(roundId);
  if (!replay) return;
  const name = player?.name ?? archive.seats.get(playerId).name;
  return { ...selectReplayFrame(replay, frame), isArtist: replay.artist === name, guessers: markOwnRows(replay.guessers, name) };
}

function relayFavoriteView(replay, seatId, open) {
  const counts = replay.chains.map(() => 0);
  for (const chainId of replay.favorites.values()) counts[chainId - 1]++;
  return { counts, selected: replay.favorites.get(seatId) ?? null, canVote: open && replay.eligibleVoters.has(seatId) };
}

export function hostRelayReplay(hostToken, roundId, { summary = false, chainId } = {}) {
  const room = getRoom(hostToken);
  const replay = room.relayReplays.get(roundId);
  if (!replay) return;
  const { eligibleVoters, favorites, ...record } = replay;
  if (chainId !== undefined) {
    const chain = record.chains.find(entry => entry.chainId === chainId);
    return chain && { roundId, chain };
  }
  return { ...record, ...(summary ? relayReplayDirectory(roundId, record.chains) : {}),
    favorites: relayFavoriteView(replay, room.human.id, true) };
}

function relayFavorite(room, seatId, roundId, chainId, open = true) {
  if (open) advance(room);
  const replay = room?.relayReplays.get(roundId);
  if (!replay) return { state: 'stale' };
  const fields = () => ({ roundId, favorites: relayFavoriteView(replay, seatId, open) });
  if (chainId === undefined) return { state: 'view', ...fields() };
  if (!open) return { state: 'ended' };
  if (!replay.eligibleVoters.has(seatId)) return { state: 'excluded' };
  if (chainId !== null && (!Number.isInteger(chainId) || chainId < 1 || chainId > replay.chains.length)) return { state: 'invalid' };
  if ((replay.favorites.get(seatId) ?? null) === chainId) return { state: 'received', ...fields() };
  if (chainId === null) replay.favorites.delete(seatId);
  else replay.favorites.set(seatId, chainId);
  room.changed.emit('change');
  return { state: 'accepted', ...fields() };
}

export function chooseHostRelayFavorite(hostToken, roundId, chainId) {
  const room = getRoom(hostToken);
  return relayFavorite(room, room.human.id, roundId, chainId);
}

export function choosePlayerRelayFavorite(playerId, roundId, chainId) {
  const player = presentPlayer(playerId);
  if (player) return relayFavorite(player.room, playerId, roundId, chainId);
  const archive = closedReportFor(playerId);
  return archive ? relayFavorite(archive, playerId, roundId, chainId, false) : { state: 'ended' };
}

function relayReplayDirectory(roundId, chains) {
  return { roundId, chains: chains.map(({ chainId, owner, items, stoppedAt, missingName, restored }) => ({
    chainId, owner, seed: items[0].text, finalGuess: stoppedAt ? undefined : items.at(-1).text,
    ...(stoppedAt ? { lastGuess: items.findLast(entry => entry.kind === 'text')?.text } : {}),
    stoppedAt, missingName, restored,
  })) };
}

function playerRelayReplay(playerId, roundId) {
  const player = presentPlayer(playerId);
  if (player) advance(player.room);
  return (player?.room ?? closedReportFor(playerId))?.relayReplays.get(roundId);
}

export function playerRelayDirectory(playerId, roundId) {
  const replay = playerRelayReplay(playerId, roundId);
  return replay && relayReplayDirectory(roundId, replay.chains);
}

export function playerRelayChain(playerId, roundId, chainId) {
  return playerRelayReplay(playerId, roundId)?.chains.find(chain => chain.chainId === chainId);
}

export function hostUndercoverReplay(hostToken, roundId) {
  return getRoom(hostToken).undercoverReplays.get(roundId);
}

export function playerUndercoverReplay(playerId, roundId) {
  const player = presentPlayer(playerId);
  const source = player?.room ?? closedReportFor(playerId);
  return source?.undercoverReplays.get(roundId);
}

export function playerRoomView(playerId, chatCursor, includeReplayIndex = false, includeComments = true) {
  const player = presentPlayer(playerId);
  if (!player) {
    const ended = closedReportFor(playerId);
    if (!ended) return { state: 'ended' };
    const { name } = ended.seats.get(playerId);
    return { state: 'ended', ...reportForPlayer(ended.report, name),
      ...(ended.previous ? { lastMatch: reportForPlayer(ended.previous, name) } : {}),
      ...(includeComments ? { comments: ended.chatRoom.comments.map(publicComment) } : {}),
      ...(includeReplayIndex ? { replayIndex: replayIndex(ended) } : {}),
      ...(chatCursor === undefined ? {} : archivedChat(ended, playerId, chatCursor)),
    };
  }
  const room = player.room;
  advance(room);
  const { match, round } = room;
  const lobby = { ...(chatCursor === undefined ? {} : chatSince(player, chatCursor, true)),
    ...(includeReplayIndex ? { replayIndex: replayIndex(room) } : {}),
    ...(includeComments ? { comments: room.comments.map(publicComment) } : {}),
    commentWindow: commentWindow(room), leaderboard: [] };
  if (!match) return { state: 'waiting', ...lobby };
  const shared = { ...lobby, mode: match.mode, matchNumber: match.number, completed: match.completed,
    leaderboard: markOwnRows(match.ranking ?? rankScores(match), player.name),
    ranking: markOwnRows(match.ranking, player.name), lastMatch: reportForPlayer(room.lastMatch, player.name) };
  if (match.state === 'finished' && !match.scores.has(playerId)) {
    return { state: 'finished', ...shared, ...reportForPlayer(matchReport(room), player.name) };
  }
  if (!match.scores.has(playerId)) return { state: 'excluded', ...shared };
  if (round.mode !== 'classic' && round.state !== 'finished') claimActivityInRoom(room, round, playerId);
  return { state: match.state, ...shared, lastResult: match.lastResult, nextArtist: nextClassicArtist(match, round),
    round: match.mode === 'classic' ? classicPlayerRound(round) : activityView(round, match, playerId) };
}
