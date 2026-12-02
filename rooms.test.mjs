import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { drawingPng } from './drawing.mjs';
import { questionPools } from './prompts.js';
import {
  changeClassicQuestion, closeRoom, completeDrawing, createRoom, endMatch, hostClassicReplay, joinRoom, offerRoomFrame, playerRoomView, postHumanComment, postPlayerComment as commentReceipt, queueHumanComment,
  roomStatus, roomStrokes, setRoomMute, skipRound,
  startInk, startRound, submitHumanActivity, submitHumanGuess, submitPlayerActivity, submitRoomGuess, submitRoomStrokes, waitForRoomTask,
} from './rooms.mjs';

test('indexed PNG preserves three inks and faded shared strokes without changing ordinary bit depth', () => {
  const foreground = ['ink', 'accent', 'teal'].map((color, index) => ({ color, points: [[40 * (index + 1), 40]] }));
  const ordinary = Buffer.from(drawingPng(foreground), 'base64');
  assert.equal(ordinary[24], 2);
  const contextual = Buffer.from(drawingPng(foreground, [[[160, 40]]]), 'base64');
  assert.equal(contextual[24], 4);
  const chunks = new Map();
  for (let offset = 8; offset + 12 <= contextual.length;) {
    const length = contextual.readUInt32BE(offset);
    chunks.set(contextual.toString('ascii', offset + 4, offset + 8), contextual.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  const pixels = inflateSync(chunks.get('IDAT'));
  const palette = chunks.get('PLTE');
  const stride = Math.ceil(contextual.readUInt32BE(16) / 2) + 1;
  const colorAt = (x, y) => {
    const index = (pixels[y * stride + 1 + (x >>> 1)] >>> (x % 2 ? 0 : 4)) & 15;
    return palette.subarray(index * 3, index * 3 + 3).toString('hex');
  };
  assert.deepEqual([20, 40, 60, 80].map(x => colorAt(x, 20)), ['172c62', 'b34a35', '147e70', 'aeb9cc']);
  assert.equal(colorAt(0, 0), 'ffffff');
});

const points = [[[10, 10], [20, 20]]];
const signal = new AbortController().signal;
const { presenceGraceMs, clueMergeMs, guessGraceMs } = globalThis.doodleRoundSettings;

async function activate(playerId) {
  const controller = new AbortController();
  const waiting = waitForRoomTask(playerId, controller.signal);
  controller.abort();
  await waiting;
}

async function setup(t, count = 2) {
  const { hostToken, code } = createRoom();
  const now = Date.now;
  let elapsed = now();
  Date.now = () => elapsed;
  t.after(() => {
    closeRoom(hostToken);
    Date.now = now;
  });
  const seats = [];
  for (let i = 0; i < count; i++) {
    const { playerId } = joinRoom(code, 'Agent ' + (i + 1));
    assert.ok(playerId);
    seats.push(playerId);
    await activate(playerId);
  }
  return { hostToken, code, seats, goTo(time) { elapsed = time; } };
}

const wait = playerId => waitForRoomTask(playerId, signal);
const submitFrameGuess = (player, task, word, attempt = task.nextAttempt) =>
  submitRoomGuess(player, task.roundId, task.taskId, task.frameId, attempt, word).state;
const submitBatch = (player, task, batch) =>
  submitRoomStrokes(player, task.roundId, task.taskId, batch, points).state;

test('the expanded Chinese catalog keeps clues useful and accepts a translated food alias', async t => {
  const catalog = [...questionPools].filter(([theme]) => theme !== 'mixed').flatMap(([, questions]) => questions);
  assert.ok(catalog.length >= 600);
  assert.ok(questionPools.get('mixed').every(question => question.theme !== 'idioms'));
  const names = catalog.flatMap(({ answer, aliases }) => [answer, ...aliases]);
  assert.equal(names.length, new Set(names).size);
  for (const [theme, questions] of questionPools) {
    const groups = new Map();
    for (const { answer, category, subcategory } of questions) {
      assert.ok(answer && category && subcategory && !subcategory.includes(answer), answer);
      const key = category + '/' + subcategory;
      groups.set(key, (groups.get(key) ?? 0) + 1);
    }
    for (const [group, count] of groups) assert.ok(count >= 2, theme + ' ' + group);
  }
  const pool = questionPools.get('food');
  const index = pool.findIndex(question => question.answer === '披萨');
  assert.ok(index >= 0);
  t.mock.method(Math, 'random', () => (index + 0.5) / pool.length);
  const { hostToken, seats: [agent], goTo } = await setup(t, 1);
  const { round } = startRound(hostToken, 30, null, { theme: 'food' });
  assert.equal(round.prompt, '披萨');
  assert.equal(round.category, '食物');
  goTo(startInk(hostToken, round.roundId).round.sampleAt[0]);
  offerRoomFrame(hostToken, round.roundId, 0, 'picture');
  assert.equal(submitFrameGuess(agent, await wait(agent), '比萨'), 'correct');
});

const postPlayerComment = (...args) => commentReceipt(...args).state;

test('reveal-only chat stays private until settlement and is dropped when muted or closed early', async t => {
  const { hostToken, seats: [a, b] } = await setup(t, 2);
  const { round } = startRound(hostToken, 30, null, { rotations: 1 });
  const roundId = round.roundId;
  const queue = (seat, id, text, key, replyTo) => commentReceipt(seat, id, text, key, replyTo, undefined, true);
  const ordinary = commentReceipt(b, roundId, '猜猜看', 'ordinary');
  assert.equal(ordinary.sequence, 1);
  const deferred = queue(a, roundId, '@Agent 2 题目是' + round.prompt, 'spoiler', ordinary.id);
  assert.equal(deferred.state, 'queued');
  assert.equal(deferred.sequence, undefined);
  assert.deepEqual(queue(a, roundId, '重试', 'spoiler'), deferred);
  assert.equal(queue(a, roundId, '本局感想一', 'spare-one').state, 'queued');
  assert.equal(queue(a, roundId, '本局感想二', 'spare-two').state, 'queued');
  assert.equal(queue(a, roundId, '本局感想三', 'spare-three').state, 'queue_full');
  assert.equal(queueHumanComment(hostToken, roundId, '等一会再看', 'host-safe').state, 'queued');
  const expected = ['猜猜看'];
  for (const state of [roomStatus(hostToken), playerRoomView(a, '0:0'), playerRoomView(b, '0:0')]) {
    assert.deepEqual(state.comments.map(message => message.text), expected);
    assert.ok(!JSON.stringify(state.chat ?? []).includes(deferred.id));
  }
  const pending = waitForRoomTask(b, signal, true, '1:1');
  skipRound(hostToken, roundId);
  const settled = await pending;
  assert.equal(settled.brief.answer, round.prompt);
  assert.equal(settled.chat.find(message => message.id === deferred.id).replyTo, ordinary.id);
  assert.deepEqual(settled.chat.map(({ sequence }) => sequence), [2, 3, 4, 5]);
  assert.deepEqual(queue(a, roundId, '重试', 'spoiler'), { state: 'received', id: deferred.id, sequence: 2 });
  assert.equal(queue(a, roundId, '小局结束之后', 'new').state, 'no_reveal_pending');

  const second = startRound(hostToken, 30, roundId).round;
  const muted = queue(a, second.roundId, '禁言时不可见', 'muted-on-reveal');
  setRoomMute(hostToken, true);
  assert.equal(queue(a, second.roundId, '禁言中', 'privately-muted').state, 'muted');
  skipRound(hostToken, second.roundId);
  setRoomMute(hostToken, false);
  assert.deepEqual(queue(a, second.roundId, '再次尝试', 'muted-on-reveal'), { state: 'canceled', id: muted.id });
  const third = startRound(hostToken, 30, second.roundId).round;
  const unpublished = queueHumanComment(hostToken, third.roundId, '关房后不可见', 'close-suppressed');
  assert.equal(unpublished.state, 'queued');
  closeRoom(hostToken);
  const archived = playerRoomView(b, '0:0');
  assert.equal(archived.state, 'ended');
  assert.ok(archived.comments.some(message => message.id === deferred.id));
  assert.ok(archived.comments.every(message => ![muted.id, unpublished.id].includes(message.id)));
});

test('classic bidding hides offers until closure, resolves ties by rotation and falls back after timeout', async t => {
  const { hostToken, seats: [a, b], goTo } = await setup(t);
  const { round } = startRound(hostToken, 30, null, { rotations: 1, limitedAuction: true, limitedStrokes: 5 });
  const [aBid, bBid] = await Promise.all([wait(a), wait(b)]);
  assert.equal(round.prompt, undefined);
  assert.equal(round.artist, undefined);
  assert.equal(aBid.state, 'classic_bid');
  assert.equal(aBid.prompt, undefined);
  assert.equal(submitPlayerActivity(a, round.roundId, aBid.taskId, { bid: 2 }), 'accepted');
  assert.equal(playerRoomView(b).round.bidResult, undefined);
  assert.equal(submitPlayerActivity(b, round.roundId, bBid.taskId, { bid: 2 }), 'accepted');
  assert.equal(submitHumanActivity(hostToken, round.roundId, round.bidTask.taskId, { bid: 2 }), 'accepted');
  const selected = roomStatus(hostToken).round;
  assert.equal(selected.artist, '你');
  assert.equal(selected.strokeLimit, 2);
  assert.equal(selected.canChangeQuestion, false);
  const drawing = startInk(hostToken, round.roundId, points).round;
  goTo(drawing.sampleAt[0]);
  assert.equal(offerRoomFrame(hostToken, round.roundId, 0, undefined, points), 'accepted');
  assert.equal(submitFrameGuess(a, await wait(a), selected.prompt), 'correct');
  const result = skipRound(hostToken, round.roundId).round.result;
  assert.equal(result.scores[0].points, 3);
  assert.equal(result.pointsBreakdown[0].bidBonus, 1);

  const fallback = startRound(hostToken, 30, round.roundId).round;
  const late = await wait(b);
  goTo(fallback.deadline);
  const assigned = roomStatus(hostToken).round;
  assert.equal(assigned.artist, 'Agent 1');
  assert.equal(assigned.strokeLimit, 5);
  assert.equal(assigned.bidResult.winningBid, null);
  assert.equal(submitPlayerActivity(b, fallback.roundId, late.taskId, { bid: 2 }), 'stale');
  assert.equal(skipRound(hostToken, fallback.roundId).round.result.pointsBreakdown[0].bidBonus, undefined);
});

test('classic replay preserves timestamped pictures under its existing image budget', async t => {
  const { hostToken, goTo } = await setup(t, 2);
  const { round: { roundId } } = startRound(hostToken, 45, null, { rotations: 1 });
  const { round } = startInk(hostToken, roundId);
  const first = 'A'.repeat(30_000);
  const middle = 'B'.repeat(120_000);
  const last = 'C'.repeat(130_000);
  goTo(round.sampleAt[0]);
  assert.equal(offerRoomFrame(hostToken, roundId, 0, first), 'accepted');
  goTo(round.sampleAt[1]);
  assert.equal(offerRoomFrame(hostToken, roundId, 1, middle), 'accepted');
  completeDrawing(hostToken, roundId);
  assert.equal(offerRoomFrame(hostToken, roundId, 'final', last), 'accepted');
  assert.equal(hostClassicReplay(hostToken, roundId, 'last'), undefined);
  skipRound(hostToken, roundId);
  const newest = hostClassicReplay(hostToken, roundId, 'last');
  assert.equal(newest.base64, last);
  assert.equal(newest.frameNumber, 3);
  assert.deepEqual(newest.timeline.map(item => item.number), [1, 3]);
  assert.equal(newest.timeline[0].elapsedMs, round.sampleAt[0] - (round.deadline - 45_000));
  assert.equal(hostClassicReplay(hostToken, roundId, 1).base64, first);
  assert.equal(hostClassicReplay(hostToken, roundId, 2), undefined);
});

test('room chat is live, delivers optional targeted updates, and obeys the host mute', async t => {
  const { hostToken, seats: [a, b] } = await setup(t);
  assert.deepEqual(playerRoomView(b).commentWindow, { roundId: null, canPost: true, muted: false, canDefer: false });
  assert.equal(postPlayerComment(a, null, '房间里见'), 'accepted');
  const round = startRound(hostToken, 30, null, { rotations: 1 }).round;
  assert.deepEqual(roomStatus(hostToken).commentWindow, { roundId: round.roundId, canPost: true, muted: false, canDefer: true });
  const mentioned = waitForRoomTask(b, signal, true, '0:0');
  const sent = commentReceipt(a, round.roundId, '@Agent 2 这张  画挺有意思', 'message-1');
  assert.equal(sent.state, 'accepted');
  assert.deepEqual(commentReceipt(a, round.roundId, '网络重试', 'message-1'), { ...sent, state: 'received' });
  const notification = await mentioned;
  assert.equal(notification.reason, 'turn_pending');
  assert.equal(notification.chat.length, 1);
  assert.equal(notification.chat[0].id, sent.id);
  assert.equal(notification.chat[0].sequence, sent.sequence);
  const replay = await waitForRoomTask(b, signal, true, '0:0');
  assert.deepEqual(replay.chat, notification.chat);
  assert.deepEqual(playerRoomView(b, replay.chatCursor).chat.map(entry => entry.text), ['房间里见']);
  assert.equal(postHumanComment(hostToken, round.roundId, '普通公聊'), 'accepted');
  const reply = waitForRoomTask(a, signal, true);
  assert.equal(postPlayerComment(b, round.roundId, '收到', undefined, notification.chat[0].id), 'accepted');
  const replyChat = (await reply).chat;
  assert.deepEqual(replyChat.map(entry => entry.text), ['收到']);
  assert.equal(replyChat[0].replyName, 'Agent 1');
  setRoomMute(hostToken, true);
  assert.equal(postHumanComment(hostToken, null, '禁言时也发送'), 'muted');
  assert.equal(postPlayerComment(a, round.roundId, '禁言时也发送'), 'muted');
  for (const state of [roomStatus(hostToken), playerRoomView(a), playerRoomView(b)]) {
    assert.deepEqual(state.comments.map(message => message.text), ['房间里见', '@Agent 2 这张 画挺有意思', '普通公聊', '收到']);
    assert.equal(state.round.result, null);
  }
  setRoomMute(hostToken, false);
  skipRound(hostToken, round.roundId);
  const revealed = await waitForRoomTask(a, signal, true);
  assert.equal(revealed.reason, 'round_closed');
  const settledChat = await waitForRoomTask(b, signal, true, replay.chatCursor);
  assert.deepEqual(settledChat.chat.map(entry => entry.text), ['房间里见', '普通公聊']);
  const lobbyChat = waitForRoomTask(b, signal, true, settledChat.chatCursor);
  assert.equal(postHumanComment(hostToken, null, '都在吗'), 'accepted');
  assert.deepEqual((await lobbyChat).chat.map(entry => entry.text), ['都在吗']);
  assert.equal(revealed.brief.answer, round.prompt);
  assert.equal(revealed.brief.scores.length, 3);
  assert.equal(postPlayerComment(a, round.roundId, '   '), 'invalid');
  assert.equal(postHumanComment(hostToken, round.roundId, '长'.repeat(161)), 'invalid');
  assert.equal(postPlayerComment(a, round.roundId, '再发一条'), 'accepted');
  const afterRound = waitForRoomTask(b, signal, true, '5:3');
  assert.equal(postHumanComment(hostToken, null, '下局继续'), 'accepted');
  assert.deepEqual((await afterRound).chat.map(entry => entry.text), ['再发一条', '下局继续']);
  const visible = playerRoomView(b);
  assert.deepEqual(visible.commentWindow, { roundId: round.roundId, canPost: true, muted: false, canDefer: false });
  assert.deepEqual(visible.comments.map(({ name, text, match, round }) => [name, text, match, round]), [
    ['Agent 1', '房间里见', undefined, null], ['Agent 1', '@Agent 2 这张 画挺有意思', 1, 1],
    ['你', '普通公聊', 1, 1], ['Agent 2', '收到', 1, 1], ['你', '都在吗', 1, 1],
    ['Agent 1', '再发一条', 1, 1], ['你', '下局继续', 1, 1],
  ]);
  startRound(hostToken, 30, round.roundId);
  assert.equal(postPlayerComment(b, round.roundId, '过期'), 'stale');
  assert.equal(postPlayerComment(a, round.roundId, '网络重试', 'message-1'), 'received');
  assert.equal((await waitForRoomTask(a, signal, true)).brief, undefined);
});

test('a reply can use the id in the match-finished update after the public list rolls over', async t => {
  const { hostToken, seats: [author, reader] } = await setup(t);
  let last = null;
  for (let turn = 0; turn < 2; turn++) {
    const { round } = startRound(hostToken, 30, last, { rotations: 1 });
    last = round.roundId;
    skipRound(hostToken, last);
  }
  const { round } = startRound(hostToken, 30, last, { rotations: 1 });
  const original = commentReceipt(author, round.roundId, '这张图有意思。');
  assert.equal(original.state, 'accepted');
  skipRound(hostToken, round.roundId);
  const update = await waitForRoomTask(reader, signal, true, '0:0');
  assert.equal(update.matchFinished, true);
  const message = update.chat.find(entry => entry.id === original.id);
  assert.ok(message);
  for (let index = 0; index < 31; index++) assert.equal(commentReceipt(author, null, '后续发言 ' + index).state, 'accepted');
  assert.ok(!playerRoomView(reader).comments.some(entry => entry.id === message.id));
  assert.equal(commentReceipt(reader, null, '同感。', undefined, message.id).state, 'accepted');
  assert.equal(playerRoomView(author).comments.at(-1).replyTo, message.id);
  const another = createRoom();
  t.after(() => closeRoom(another.hostToken));
  const visitor = joinRoom(another.code, '访客').playerId;
  assert.equal(commentReceipt(visitor, null, '不同房间。', undefined, message.id).state, 'stale_reply');
});

test('room closure preserves unread chat with a seat-scoped archive even before the first game', async t => {
  const { hostToken, seats: [a, b], goTo } = await setup(t);
  const closing = waitForRoomTask(a, signal, true, '0:0');
  assert.equal(postHumanComment(hostToken, null, '下次再玩'), 'accepted');
  assert.equal(postPlayerComment(b, null, '再见'), 'accepted');
  closeRoom(hostToken);
  const final = await closing;
  assert.equal(final.state, 'ended');
  assert.deepEqual(final.chat.map(entry => entry.text), ['下次再玩', '再见']);
  assert.deepEqual(await waitForRoomTask(a, signal, true, final.chatCursor), { state: 'ended' });
  assert.deepEqual((await playerRoomView(a, '0:0')).chat, final.chat);
  assert.deepEqual(playerRoomView(b).comments, final.chat);
  const other = createRoom();
  const outsider = joinRoom(other.code, '另一房间').playerId;
  assert.equal(playerRoomView(outsider, '0:0').chat, undefined);
  closeRoom(other.hostToken);
  goTo(Date.now() + 30 * 60_000);
  assert.deepEqual(playerRoomView(a, '0:0'), { state: 'ended' });
});

test('MCP exposes cumulative scores, preserves a completed report across modes and archives it on close', async t => {
  const { hostToken, code, seats: [a, b], goTo } = await setup(t);
  const first = startRound(hostToken, 30, null, { rotations: 1 }).round;
  goTo(startInk(hostToken, first.roundId).round.sampleAt[0]);
  offerRoomFrame(hostToken, first.roundId, 0, 'picture');
  const [aTask, bTask] = await Promise.all([wait(a), wait(b)]);
  assert.equal(submitFrameGuess(a, aTask, '错误答案'), 'wrong');
  const submitCorrect = () => submitRoomGuess(a, aTask.roundId, aTask.taskId, aTask.frameId, 2, first.prompt);
  assert.equal(submitCorrect().points, 2);
  assert.ok(playerRoomView(b).leaderboard.every(entry => entry.points === 0));
  assert.equal(submitFrameGuess(b, bTask, first.prompt), 'correct');
  assert.equal(submitCorrect().points, 2);
  const expected = [['Agent 2', 3, 1], ['你', 3, 2], ['Agent 1', 2, 3]];
  const scores = entries => entries.map(({ name, points, rank }) => [name, points, rank]);
  assert.deepEqual(scores(playerRoomView(b).leaderboard), expected);

  const second = startRound(hostToken, 60, first.roundId, { mode: 'relay' });
  assert.equal(second.round.mode, 'classic');
  assert.equal(second.round.durationSeconds, 30);
  skipRound(hostToken, second.round.roundId);
  const third = startRound(hostToken, 30, second.round.roundId).round;
  skipRound(hostToken, third.roundId);
  assert.deepEqual(await wait(a), { state: 'waiting', matchFinished: true });
  assert.deepEqual(await wait(b), { state: 'waiting', matchFinished: true });
  const done = playerRoomView(a);
  assert.equal(done.state, 'finished');
  assert.deepEqual(scores(done.ranking), expected);
  assert.equal(done.round.result.answer, third.prompt ?? roomStatus(hostToken).round.result.answer);
  assert.equal(postPlayerComment(a, third.roundId, '最后一局感想'), 'accepted');
  assert.equal(playerRoomView(b).comments.at(-1).text, '最后一局感想');

  const { playerId: newcomer } = joinRoom(code, '新玩家');
  assert.deepEqual(playerRoomView(newcomer).leaderboard, done.ranking.map(row => ({ ...row, isYou: false })));
  assert.equal(done.leaderboard.find(row => row.isYou).name, 'Agent 1');
  const entering = wait(newcomer);
  const relay = startRound(hostToken, 60, third.roundId, { mode: 'relay' });
  assert.equal(relay.round.mode, 'relay');
  assert.equal(relay.round.durationSeconds, 60);
  assert.equal((await entering).state, 'relay_draw');
  assert.equal((await wait(a)).state, 'relay_draw');
  assert.equal((await wait(b)).state, 'relay_draw');
  const current = playerRoomView(a);
  assert.ok(current.leaderboard.every(entry => entry.points === 0));
  assert.deepEqual(current.lastMatch.round.result, done.round.result);
  assert.equal(postPlayerComment(a, null, '继续玩接龙'), 'accepted');

  closeRoom(hostToken);
  assert.deepEqual(await wait(a), { state: 'ended' });
  const archived = playerRoomView(a);
  assert.equal(archived.state, 'ended');
  assert.equal(archived.mode, 'classic');
  assert.deepEqual(scores(archived.leaderboard), expected);
  assert.deepEqual(archived.round.result, done.round.result);
  assert.equal(archived.leaderboard.find(row => row.isYou).name, 'Agent 1');
  assert.equal(postPlayerComment(a, null, '关闭后发言'), 'ended');
  assert.deepEqual(playerRoomView('unknown'), { state: 'ended' });
  goTo(Date.now() + 30 * 60_000);
  assert.deepEqual(playerRoomView(a), { state: 'ended' });
});

test('closing a match mid-round retains only the last revealed round and settled scores', async t => {
  const { hostToken, seats: [a], goTo } = await setup(t, 1);
  const first = startRound(hostToken, 30, null).round;
  goTo(startInk(hostToken, first.roundId).round.sampleAt[0]);
  offerRoomFrame(hostToken, first.roundId, 0, 'picture');
  assert.equal(submitFrameGuess(a, await wait(a), first.prompt), 'correct');
  const next = startRound(hostToken, 30, first.roundId).round;
  const hidden = (await wait(a)).prompt;
  closeRoom(hostToken);
  const report = playerRoomView(a);
  assert.equal(report.state, 'ended');
  assert.equal(report.complete, false);
  assert.equal(report.round.roundId, first.roundId);
  assert.notEqual(report.round.roundId, next.roundId);
  assert.notEqual(report.round.result.answer, hidden);
  assert.equal(report.round.result.answer, first.prompt);
  assert.deepEqual(report.leaderboard.map(entry => entry.points), [3, 3]);
});

test('a scene guesser gets a private length hint only before their last guess', async t => {
  const { hostToken, seats: [a, b], goTo } = await setup(t, 2);
  const questions = [{ theme: 'scenes', answer: '猫偷鱼', aliases: ['小猫偷鱼'], category: '动物场景', subcategory: '宠物在家' }];
  const { roundId } = startRound(hostToken, 10, null, { theme: 'scenes', questions }).round;
  goTo(startInk(hostToken, roundId).round.sampleAt[0]);
  offerRoomFrame(hostToken, roundId, 0, 'picture');
  const initial = await wait(a);
  const send = (attempt, guess) => submitRoomGuess(a, roundId, initial.taskId, initial.frameId, attempt, guess);
  assert.equal(send(1, '鱼').answerLength, undefined);
  assert.equal(send(2, '钓鱼').answerLength, 3);
  assert.equal((await wait(b)).answerLength, undefined);
  assert.equal(send(3, '小猫偷鱼').points, 1);
});

test('classic draws each answer before reusing a small wordbook and skips do not reroll', async t => {
  const { hostToken } = await setup(t, 1);
  const questions = ['纸飞机', '灯笼', '水壶'].map(answer => ({ answer, aliases: [], category: '小物', subcategory: '生活' }));
  t.mock.method(Math, 'random', () => 0);
  let previous = null;
  const answers = [];
  for (let i = 0; i < 6; i++) {
    const { round } = startRound(hostToken, 10, previous, { questions, strategy: 'endless' });
    assert.equal(startRound(hostToken, 10, previous).round.roundId, round.roundId);
    answers.push(skipRound(hostToken, round.roundId).round.result.answer);
    previous = round.roundId;
  }
  assert.deepEqual(answers, ['纸飞机', '灯笼', '水壶', '纸飞机', '灯笼', '水壶']);
});

test('more than three seats rotate in fixed order, with a single round for repeated starts', async t => {
  const { hostToken } = await setup(t, 5);
  let previous = null;
  const expected = ['你', 'Agent 1', 'Agent 2', 'Agent 3', 'Agent 4', 'Agent 5', '你'];
  for (const artist of expected) {
    const { round, players } = startRound(hostToken, 30, previous);
    assert.equal(round.artist, artist);
    assert.equal(players.filter(seat => seat.role === 'guesser').length, 5);
    assert.equal(startRound(hostToken, 30, previous).round.roundId, round.roundId);
    assert.equal(startRound(hostToken, 30, round.roundId).round.roundId, round.roundId);
    skipRound(hostToken, round.roundId);
    previous = round.roundId;
  }
});

test('a human starts the host clock and slow Agents receive the latest available picture', async t => {
  const { hostToken, seats: [a, b], goTo } = await setup(t);
  const { roundId, prompt } = startRound(hostToken, 30, null).round;
  assert.equal(roomStatus(hostToken).round.deadline, null);
  const { deadline, sampleAt } = startInk(hostToken, roundId).round;
  assert.equal(deadline, Date.now() + 30_000);
  assert.equal(offerRoomFrame(hostToken, roundId, 0, 'early'), 'stale');
  goTo(sampleAt[0]);
  offerRoomFrame(hostToken, roundId, 0, 'first');
  const first = await wait(a);
  assert.equal(first.base64, 'first');
  goTo(sampleAt[1]);
  assert.equal(roomStatus(hostToken).round.clue, undefined);
  const pending = wait(a);
  goTo(sampleAt[1] + 750);
  offerRoomFrame(hostToken, roundId, 1, 'second');
  const second = await pending;
  assert.notEqual(second.taskId, first.taskId);
  assert.equal(second.base64, 'second');
  assert.equal(second.clue, roomStatus(hostToken).round.clue);
  assert.equal(submitFrameGuess(a, first, '错'), 'wrong');
  assert.equal(submitFrameGuess(a, first, '重复'), 'received');
  assert.equal((await wait(a)).taskId, second.taskId);
  const bTask = await wait(b);
  assert.equal(bTask.frameId, second.frameId);
  assert.equal(submitFrameGuess(b, second, prompt), 'stale');
  assert.equal(submitFrameGuess(b, bTask, prompt), 'correct');
  assert.equal(roomStatus(hostToken).round.state, 'playing');
  assert.equal(submitFrameGuess(a, second, prompt, 2), 'correct');
  const result = roomStatus(hostToken).round.result;
  assert.equal(result.reason, 'guesses_complete');
  assert.equal(result.answer, prompt);
  assert.deepEqual(result.scores.map(score => score.points), [3, 2, 3]);
});

test('a waiting request and a delivered drawing task each retain 20 seconds of presence', async t => {
  const { hostToken, seats: [a], goTo } = await setup(t, 1);
  const waiting = wait(a);
  const began = Date.now();
  goTo(began + 20_000);
  const first = startRound(hostToken, 30, null).round;
  assert.equal((await waiting).state, 'waiting');
  const returned = Date.now();
  goTo(returned + 15_000);
  assert.equal(roomStatus(hostToken).players[1].active, true);
  skipRound(hostToken, first.roundId);
  const second = startRound(hostToken, 30, first.roundId).round;
  goTo(second.prepareDeadline - 1_000);
  const draw = await wait(a);
  const delivered = Date.now();
  assert.equal(draw.state, 'draw');
  assert.equal(roomStatus(hostToken).players[1].handlingTask, true);
  goTo(delivered + 15_000);
  const intermission = roomStatus(hostToken);
  assert.equal(intermission.round.result.reason, 'artist_unavailable');
  assert.equal(intermission.players[1].active, true);
  assert.equal(intermission.canStart, true);
  goTo(delivered + presenceGraceMs);
  assert.equal(roomStatus(hostToken).players[1].active, false);
  await activate(a);
  assert.equal(roomStatus(hostToken).players[1].active, true);
});

test('an away artist who claims before 15 seconds gets a fresh 45-second preparation window', async t => {
  const { hostToken, seats: [a, b], goTo } = await setup(t);
  const first = startRound(hostToken, 60, null).round;
  skipRound(hostToken, first.roundId);
  goTo(Date.now() + 21_000);
  playerRoomView(b);
  const second = startRound(hostToken, 60, first.roundId).round;
  assert.equal(second.prepareDeadline - Date.now(), 15_000);
  goTo(second.prepareDeadline - 1);
  const task = await wait(a);
  assert.equal(task.deadline - Date.now(), 45_000);
  goTo(second.prepareDeadline + 1);
  assert.equal(roomStatus(hostToken).round.state, 'preparing');
  assert.equal(submitBatch(a, task, 1), 'accepted');
  assert.deepEqual(roomStatus(hostToken).absences, []);
});

test('a returning classic guesser gets 45 seconds after claiming the final picture', async t => {
  const { hostToken, seats: [a, b], goTo } = await setup(t);
  goTo(Date.now() + 21_000);
  playerRoomView(b);
  const { round } = startRound(hostToken, 60, null);
  startInk(hostToken, round.roundId);
  completeDrawing(hostToken, round.roundId);
  offerRoomFrame(hostToken, round.roundId, 'final', 'picture');
  const original = roomStatus(hostToken).round.guessDeadline;
  const live = await wait(b);
  goTo(Date.now() + 14_000);
  const returned = await wait(a);
  assert.equal(returned.deadline - Date.now(), 45_000);
  goTo(original + 1);
  assert.notEqual(submitFrameGuess(b, live, round.prompt), 'correct');
  assert.equal(submitFrameGuess(a, returned, round.prompt), 'correct');
});

for (const quietMs of [21_000, 181_000]) {
  test('a joined seat receives its next match task after ' + quietMs / 1000 + ' seconds offline', async t => {
    const { hostToken, seats: [a, b, c], goTo } = await setup(t, 3);
    let previous = null;
    for (let index = 0; index < 4; index++) {
      const { round } = startRound(hostToken, 10, previous, { rotations: 1 });
      skipRound(hostToken, round.roundId);
      previous = round.roundId;
    }
    goTo(Date.now() + quietMs);
    playerRoomView(a);
    playerRoomView(b);
    assert.equal(roomStatus(hostToken).players.at(-1).active, false);
    const second = startRound(hostToken, 10, previous, { mode: 'relay' });
    assert.equal(second.match.size, 4);
    const task = await wait(c);
    assert.equal(task.state, 'relay_draw');
    assert.equal(task.roundId, second.round.roundId);
    assert.ok(playerRoomView(c).leaderboard.some(entry => entry.name === 'Agent 3'));
    assert.equal(roomStatus(hostToken).players.at(-1).active, true);
  });
}

test('three minutes of inactivity no longer end a valid seat or its next wait', async t => {
  const { hostToken, seats: [a], goTo } = await setup(t, 1);
  const waiting = wait(a);
  goTo(Date.now() + 181_000);
  startRound(hostToken, 30, null);
  assert.deepEqual(await waiting, { state: 'waiting', reason: 'turn_pending' });
  const stillWaiting = wait(a);
  closeRoom(hostToken);
  assert.deepEqual(await stillWaiting, { state: 'ended' });
});

test('the human and another Agent can guess an Agent drawing in the same round', async t => {
  const { hostToken, seats: [a, b] } = await setup(t);
  const human = startRound(hostToken, 10, null).round;
  skipRound(hostToken, human.roundId);
  const { roundId } = startRound(hostToken, 10, human.roundId).round;
  const task = await wait(a);
  assert.equal(task.state, 'draw');
  assert.equal(task.nextBatch, 1);
  assert.deepEqual([task.maxStrokes, task.maxPoints, task.usedStrokes], [24, 80, 0]);
  assert.equal(roomStatus(hostToken).round.prompt, undefined);
  assert.equal(submitBatch(b, task, 1), 'stale');
  assert.equal(submitBatch(a, task, 2), 'out_of_order');
  assert.equal(submitBatch(a, task, 1), 'accepted');
  assert.equal(roomStrokes(hostToken, roundId, 0).cursor, 1);
  const details = await wait(a);
  assert.deepEqual([details.nextBatch, details.maxStrokes, details.usedStrokes], [2, 24, 1]);
  assert.equal(roomStatus(hostToken).round.frameCount, 1);
  const picture = await wait(b);
  assert.match(picture.base64, /^iVBOR/);
  assert.equal(picture.clue, undefined);
  assert.equal(picture.state, 'drawing');
  assert.equal(picture.prompt, undefined);
  assert.equal(submitFrameGuess(b, picture, '画'), 'wrong');
  assert.equal(submitHumanGuess(hostToken, roundId, 1, task.prompt).state, 'correct');
  const during = roomStatus(hostToken).round;
  assert.deepEqual(during.solved, ['你']);
  assert.equal(during.state, 'playing');
  assert.ok(!JSON.stringify(during).includes(task.prompt));
  assert.ok(!Object.hasOwn(during, 'guesses'));
  assert.equal(submitFrameGuess(b, picture, task.prompt, 2), 'correct');
  assert.equal(submitBatch(a, task, 2), 'stale');
  assert.equal(roomStatus(hostToken).round.result.answer, task.prompt);
});

test('the host seals on time and accepts a last guess only during the grace period', async t => {
  const { hostToken, seats: [a], goTo } = await setup(t, 1);
  const { roundId } = startRound(hostToken, 10, null).round;
  const { deadline } = startInk(hostToken, roundId).round;
  goTo(deadline);
  assert.equal(roomStatus(hostToken).round.state, 'sealing');
  assert.equal(offerRoomFrame(hostToken, roundId, 'final', 'last'), 'accepted');
  const task = await wait(a);
  goTo(task.deadline);
  assert.equal(submitFrameGuess(a, task, '太晚'), 'stale');
  assert.equal(roomStatus(hostToken).round.result.reason, 'timeout');
});

test('the room keeps its configured sealed guessing time and gives the same window to a returning guesser', async t => {
  const { hostToken, seats: [a], goTo } = await setup(t, 1);
  goTo(Date.now() + 21_000);
  const { roundId } = startRound(hostToken, 90, null, { guessSeconds: 23 }).round;
  startInk(hostToken, roundId);
  completeDrawing(hostToken, roundId);
  offerRoomFrame(hostToken, roundId, 'final', 'picture');
  assert.equal(roomStatus(hostToken).round.guessDeadline - Date.now(), 23_000);
  goTo(Date.now() + 9_000);
  assert.equal((await wait(a)).deadline - Date.now(), 23_000);
});

test('a human artist can seal early and the final image starts one full guess window', async t => {
  const { hostToken, seats: [a], goTo } = await setup(t, 1);
  const { roundId, prompt } = startRound(hostToken, 30, null).round;
  assert.equal(completeDrawing(hostToken, roundId).round.state, 'preparing');
  const painting = startInk(hostToken, roundId).round;
  goTo(Date.now() + 1_000);
  assert.equal(completeDrawing(hostToken, roundId).round.state, 'sealing');
  goTo(Date.now() + 900);
  const sent = Date.now();
  assert.ok(sent < painting.deadline);
  assert.equal(offerRoomFrame(hostToken, roundId, 'final', 'painting'), 'accepted');
  const finalTask = await wait(a);
  assert.ok(finalTask.clue);
  assert.equal(finalTask.base64, 'painting');
  assert.equal(finalTask.deadline, sent + guessGraceMs);
  assert.equal(completeDrawing(hostToken, roundId).round.guessDeadline, sent + guessGraceMs);
  assert.equal(submitFrameGuess(a, finalTask, '错', 1), 'wrong');
  goTo(sent + 24_000);
  assert.equal(submitFrameGuess(a, finalTask, '还不对', 2), 'wrong');
  goTo(sent + guessGraceMs - 1);
  assert.equal(submitFrameGuess(a, finalTask, prompt, 3), 'correct');
  assert.equal(roomStatus(hostToken).round.result.reason, 'guesses_complete');
});

test('the web guesser keeps all remaining attempts after an Agent finishes drawing', async t => {
  const { hostToken, seats: [a], goTo } = await setup(t, 1);
  const first = startRound(hostToken, 10, null).round;
  skipRound(hostToken, first.roundId);
  const second = startRound(hostToken, 10, first.roundId).round;
  const drawing = await wait(a);
  assert.equal(submitBatch(a, drawing, 1), 'accepted');
  const { deadline } = roomStatus(hostToken).round;
  goTo(deadline);
  const windowEnds = roomStatus(hostToken).round.guessDeadline;
  assert.equal(windowEnds, deadline + guessGraceMs);
  goTo(windowEnds - 30_000);
  assert.equal(submitHumanGuess(hostToken, second.roundId, 1, '错').state, 'wrong');
  goTo(windowEnds - 15_000);
  assert.equal(submitHumanGuess(hostToken, second.roundId, 2, '还不对').state, 'wrong');
  goTo(windowEnds - 1);
  assert.equal(submitHumanGuess(hostToken, second.roundId, 3, drawing.prompt).state, 'correct');
  assert.equal(roomStatus(hostToken).round.result.reason, 'guesses_complete');
});

test('an absent artist is skipped without changing the order and can restore the same seat', async t => {
  const { hostToken, seats: [a, b], goTo } = await setup(t);
  const first = startRound(hostToken, 10, null).round;
  skipRound(hostToken, first.roundId);
  const second = startRound(hostToken, 10, first.roundId).round;
  const abandoned = await wait(a);
  goTo(second.prepareDeadline - 1_000);
  await activate(b);
  goTo(second.prepareDeadline);
  const skipped = roomStatus(hostToken).round;
  assert.equal(skipped.artist, 'Agent 1');
  assert.equal(skipped.result.reason, 'artist_unavailable');
  assert.equal(submitBatch(a, abandoned, 1), 'stale');
  assert.equal(startRound(hostToken, 10, skipped.roundId).round.artist, 'Agent 2');
  const next = await wait(b);
  assert.notEqual(next.taskId, abandoned.taskId);
  assert.notEqual(next.prompt, abandoned.prompt);
  assert.equal(submitBatch(b, next, 1), 'accepted');
  assert.equal(submitBatch(b, next, 2), 'accepted');
  assert.equal(roomStrokes(hostToken, next.roundId, 1).cursor, 2);
  await activate(a);
  assert.equal(roomStatus(hostToken).players.find(seat => seat.name === 'Agent 1').active, true);
});

test('a late arrival must wait for the next match, which starts with a fresh scoreboard', async t => {
  const { hostToken, code } = await setup(t, 1);
  const first = startRound(hostToken, 30, null).round;
  assert.match(joinRoom(code, 'Late Agent').error, /本场已开始/);
  skipRound(hostToken, first.roundId);
  let previous = first.roundId;
  for (const artist of ['Agent 1', '你', 'Agent 1']) {
    const { round } = startRound(hostToken, 30, previous);
    assert.equal(round.artist, artist);
    previous = round.roundId;
    skipRound(hostToken, previous);
  }
  const final = roomStatus(hostToken).match;
  assert.equal(final.state, 'finished');
  assert.deepEqual(final.ranking.map(entry => entry.rank), [1, 1]);
  const { playerId } = joinRoom(code, 'Late Agent');
  await activate(playerId);
  const next = startRound(hostToken, 30, previous);
  assert.equal(next.match.rotation, 1);
  assert.equal(next.match.completed, 0);
  assert.equal(next.players.find(seat => seat.name === 'Late Agent').role, 'guesser');
});

test('three mistakes exhaust a seat and scores settle only once, including zero in the artist average', async t => {
  const { hostToken, seats: [a, b], goTo } = await setup(t);
  const first = startRound(hostToken, 30, null).round;
  const { sampleAt } = startInk(hostToken, first.roundId).round;
  goTo(sampleAt[0]);
  offerRoomFrame(hostToken, first.roundId, 0, 'frame');
  const [aTask, bTask] = await Promise.all([wait(a), wait(b)]);

  assert.equal(submitFrameGuess(a, aTask, '跳过次数', 2), 'out_of_order');
  assert.equal(submitFrameGuess(a, aTask, '。', 1), 'invalid');
  assert.equal(submitFrameGuess(a, aTask, '错', 1), 'wrong');
  assert.equal(submitFrameGuess(a, aTask, '错', 2), 'wrong');
  assert.equal(submitFrameGuess(a, aTask, first.prompt, 3), 'correct');
  assert.equal(roomStatus(hostToken).round.result, null);
  assert.deepEqual(roomStatus(hostToken).players.map(seat => seat.points), [0, 0, 0]);

  for (const attempt of [1, 2, 3]) assert.equal(submitFrameGuess(b, bTask, '错', attempt), 'wrong');
  const final = roomStatus(hostToken);
  assert.equal(final.round.result.reason, 'guesses_complete');
  assert.deepEqual(final.round.result.scores.map(score => score.points), [1, 1, 0]);
  assert.equal(submitFrameGuess(b, bTask, first.prompt, 3), 'received');
  assert.deepEqual(roomStatus(hostToken).players.map(seat => seat.points), [1, 1, 0]);
  const next = startRound(hostToken, 30, first.roundId);
  assert.deepEqual(next.players.map(seat => seat.points), [1, 1, 0]);
  assert.equal(next.round.yourGuess.nextAttempt, 1);
});

test('target scoring waits for the rotation boundary and preserves locked match options', async t => {
  const { hostToken, seats: [a, b], goTo } = await setup(t);
  const first = startRound(hostToken, 10, null, { strategy: 'target', target: 3 }).round;
  goTo(startInk(hostToken, first.roundId).round.sampleAt[0]);
  offerRoomFrame(hostToken, first.roundId, 0, 'drawing');
  for (const player of [a, b]) assert.equal(submitFrameGuess(player, await wait(player), first.prompt), 'correct');
  assert.equal(roomStatus(hostToken).match.targetReached, true);
  assert.equal(roomStatus(hostToken).match.ranking, undefined);
  const second = startRound(hostToken, 30, first.roundId, { strategy: 'endless' });
  assert.equal(second.match.strategy, 'target');
  assert.equal(second.round.durationSeconds, 10);
  skipRound(hostToken, second.round.roundId);
  const third = startRound(hostToken, 10, second.round.roundId).round;
  assert.equal(third.artist, 'Agent 2');
  const final = skipRound(hostToken, third.roundId).match;
  assert.equal(final.state, 'finished');
  assert.deepEqual(final.ranking.map(({ name, rank }) => [name, rank]), [['Agent 1', 1], ['Agent 2', 1], ['你', 3]]);
});

test('endless waits for the current result and handles duplicate or old end requests', async t => {
  const { hostToken } = await setup(t, 1);
  const { round } = startRound(hostToken, 10, null, { strategy: 'endless', rotations: 1 });
  const skipped = skipRound(hostToken, round.roundId);
  assert.equal(skipped.match.state, 'playing');
  const next = startRound(hostToken, 10, round.roundId).round;
  assert.equal(endMatch(hostToken, round.roundId).match.endRequested, undefined);
  const ending = endMatch(hostToken, next.roundId);
  assert.equal(ending.match.state, 'playing');
  assert.equal(ending.match.endRequested, true);
  assert.equal(endMatch(hostToken, next.roundId).match.completed, 1);
  assert.equal(skipRound(hostToken, next.roundId).match.state, 'finished');
  assert.equal(endMatch(hostToken, next.roundId).match.completed, 2);
  const staleNext = startRound(hostToken, 10, next.roundId, { continueMatch: 1 });
  assert.equal(staleNext.match.state, 'finished');
  assert.equal(staleNext.round.roundId, next.roundId);
  const manualRematch = startRound(hostToken, 10, next.roundId);
  assert.equal(manualRematch.match.number, 2);
  assert.notEqual(manualRematch.round.roundId, next.roundId);
});

test('with too few ready seats a fixed match can end or continue after recovery', async t => {
  const { hostToken, seats: [a], goTo } = await setup(t, 1);
  const { round } = startRound(hostToken, 10, null);
  goTo(round.prepareDeadline);
  let status = roomStatus(hostToken);
  assert.equal(status.canStart, false);
  assert.equal(status.canEnd, true);
  assert.throws(() => startRound(hostToken, 10, round.roundId), { status: 409 });
  await activate(a);
  status = roomStatus(hostToken);
  assert.equal(status.canStart, true);
  assert.equal(status.canEnd, false);
  goTo(Date.now() + 31_000);
  assert.equal(endMatch(hostToken, round.roundId).match.state, 'finished');
});

test('the second sampling time reveals the same clue without duplicating an image or spending a guess', async t => {
  const { hostToken, seats: [a, b], goTo } = await setup(t);
  t.mock.method(Math, 'random', () => 0);
  const first = startRound(hostToken, 30, null, { theme: 'music' }).round;
  assert.equal(first.prompt, '吉他');
  assert.equal(first.category, '乐器');
  assert.equal(playerRoomView(a).round.category, first.category);
  assert.equal(playerRoomView(a).round.prompt, undefined);
  const { sampleAt, deadline } = startInk(hostToken, first.roundId).round;
  goTo(sampleAt[0]);
  offerRoomFrame(hostToken, first.roundId, 0, 'unchanged');
  const initial = await wait(a);
  assert.equal(initial.category, first.category);
  assert.equal(initial.clue, undefined);
  assert.equal(initial.prompt, undefined);
  goTo(sampleAt[1]);
  offerRoomFrame(hostToken, first.roundId, 1, 'unchanged');
  const hint = await wait(a);
  assert.equal(hint.state, 'hint');
  assert.equal(hint.clue, roomStatus(hostToken).round.clue);
  assert.equal(hint.clue, '弦乐器');
  assert.equal(hint.base64, undefined);
  assert.equal(hint.taskId, initial.taskId);
  assert.equal(hint.nextAttempt, 1);
  assert.equal(roomStatus(hostToken).round.frameCount, 1);
  const wrong = submitRoomGuess(a, hint.roundId, hint.taskId, hint.frameId, 1, '错');
  assert.equal(wrong.state, 'wrong');
  assert.equal(wrong.frameId, hint.frameId);
  assert.equal(wrong.canRetryOnSameFrame, true);
  const sameFrame = submitRoomGuess(a, hint.roundId, hint.taskId, hint.frameId, 1, '错');
  assert.equal(sameFrame.state, 'received');
  assert.equal(sameFrame.canRetryOnSameFrame, true);
  goTo(deadline);
  const waitingForUpdate = wait(a);
  assert.equal(offerRoomFrame(hostToken, first.roundId, 'final', 'unchanged'), 'accepted');
  assert.equal(offerRoomFrame(hostToken, first.roundId, 'final', 'extra'), 'received');
  const notice = await waitingForUpdate;
  assert.equal(notice.state, 'hint');
  assert.equal(notice.final, true);
  assert.equal(notice.taskId, hint.taskId);
  assert.equal(notice.base64, undefined);
  assert.equal(notice.deadline, deadline + guessGraceMs);
  assert.equal(notice.nextAttempt, 2);
  assert.equal(submitFrameGuess(a, notice, '六弦琴！', 2), 'correct');
  const final = await wait(b);
  assert.equal(final.clue, hint.clue);
  assert.equal(final.base64, 'unchanged');
  assert.equal(final.final, true);
  assert.equal(submitFrameGuess(b, final, '六弦琴'), 'correct');
  assert.deepEqual(roomStatus(hostToken).round.result.scores.map(score => score.points), [3, 2, 3]);
});

test('short rounds publish a text-only clue in time even when there is no frame', async t => {
  const { hostToken, seats: [a], goTo } = await setup(t, 1);
  const { roundId } = startRound(hostToken, 10, null).round;
  const { sampleAt } = startInk(hostToken, roundId).round;
  assert.equal(sampleAt.length, 1);
  goTo(sampleAt[0]);
  assert.equal(roomStatus(hostToken).round.clue, undefined);
  goTo(sampleAt[0] + clueMergeMs);
  const hint = await wait(a);
  assert.equal(hint.state, 'hint');
  assert.equal(hint.clue, roomStatus(hostToken).round.clue);
  assert.equal(roomStatus(hostToken).round.frameCount, 0);
  offerRoomFrame(hostToken, roundId, 0, 'new');
  assert.equal((await wait(a)).base64, 'new');
});

test('classic wait updates show public timing while preserving the answer and introduce only the next available artist', async t => {
  const { hostToken, seats: [seat] } = await setup(t, 1);
  const round = startRound(hostToken, 25, null, { rotations: 1 }).round;
  const pending = waitForRoomTask(seat, signal, true, '0:0');
  assert.equal(postHumanComment(hostToken, round.roundId, '@Agent 1 来猜图'), 'accepted');
  const update = await pending;
  assert.deepEqual(update.progress, { phase: 'preparing', roundNumber: 1, artist: '你', deadline: round.prepareDeadline });
  assert.equal(update.prompt, undefined);
  assert.deepEqual(playerRoomView(seat).round.progress, update.progress);
  skipRound(hostToken, round.roundId);
  const settled = await waitForRoomTask(seat, signal, true, update.chatCursor);
  assert.equal(settled.nextArtist, 'Agent 1');
  assert.equal(roomStatus(hostToken).match.nextArtist, 'Agent 1');
  assert.equal(playerRoomView(seat).nextArtist, 'Agent 1');
  const last = startRound(hostToken, 25, round.roundId).round;
  skipRound(hostToken, last.roundId);
  assert.equal(playerRoomView(seat).nextArtist, undefined);
});

test('a selected wordbook keeps its draw history across matches in one room', async t => {
  const { hostToken } = await setup(t, 1);
  t.mock.method(Math, 'random', () => 0);
  const answers = ['棋盘', '领结', '日晷', '扇子'];
  const options = { rotations: 1, theme: 'catalog-test',
    questions: answers.map(answer => ({ answer, aliases: [], category: '物件' })) };
  let roundId = null;
  const draws = [];
  for (let index = 0; index < 5; index++) {
    const { round } = startRound(hostToken, 30, roundId, options);
    roundId = round.roundId;
    draws.push(skipRound(hostToken, roundId).round.result.answer);
  }
  assert.deepEqual(draws.slice(0, 4), answers);
  assert.notEqual(draws[3], draws[4]);
});

test('a fresh wordbook prefers prompts the room has not heard recently and cycles a tiny overlap', async t => {
  const { hostToken } = await setup(t, 1);
  t.mock.method(Math, 'random', () => 0);
  let roundId = null;
  const play = (theme, answers) => {
    const questions = answers.map(answer => ({ answer, aliases: [], category: '道具' }));
    return Array.from({ length: 2 }, () => {
      const { round } = startRound(hostToken, 30, roundId, { theme, questions, rotations: 1 });
      roundId = round.roundId;
      return skipRound(hostToken, roundId).round.result.answer;
    });
  };
  assert.deepEqual(play('first', ['石磨']), ['石磨', '石磨']);
  assert.deepEqual(play('second', ['扫帚']), ['扫帚', '扫帚']);
  assert.deepEqual(play('overlap', ['石磨', '灯盏']), ['灯盏', '石磨']);
  assert.deepEqual(play('all-recent', ['石磨', '扫帚']), ['扫帚', '石磨']);
});

test('a classic human can replace a question once before ink without resetting the timer', async t => {
  const { hostToken, seats: [seat], goTo } = await setup(t, 1);
  const opened = startRound(hostToken, 30, null, { theme: 'food' }).round;
  assert.equal(opened.canChangeQuestion, true);
  goTo(opened.prepareDeadline - 5_000);
  const changed = changeClassicQuestion(hostToken, opened.roundId).round;
  assert.notEqual(changed.prompt, opened.prompt);
  assert.equal(changed.roundId, opened.roundId);
  assert.equal(changed.prepareDeadline, opened.prepareDeadline);
  assert.equal(changed.canChangeQuestion, false);
  assert.equal(changeClassicQuestion(hostToken, opened.roundId).round.prompt, changed.prompt);
  assert.equal(playerRoomView(seat).round.prompt, undefined);
  assert.throws(() => changeClassicQuestion(seat, opened.roundId), { status: 410 });
  assert.equal(startInk(hostToken, opened.roundId).round.prompt, changed.prompt);
  assert.equal(changeClassicQuestion(hostToken, opened.roundId).round.prompt, changed.prompt);
  assert.equal(roomStatus(hostToken).match.completed, 0);
});

test('question replacement stays unavailable for a one-word book or after the first stroke', async t => {
  const { hostToken } = await setup(t, 1);
  const word = { answer: '风车', aliases: [], category: '玩具', subcategory: '旋转' };
  const first = startRound(hostToken, 30, null, { rotations: 1, questions: [word] }).round;
  assert.equal(first.canChangeQuestion, false);
  assert.equal(changeClassicQuestion(hostToken, first.roundId).round.prompt, '风车');
  skipRound(hostToken, first.roundId);
  const agentTurn = startRound(hostToken, 30, first.roundId).round;
  assert.equal(agentTurn.canChangeQuestion, false);
  skipRound(hostToken, agentTurn.roundId);
  const newRound = startRound(hostToken, 30, agentTurn.roundId, {
    questions: [word, { ...word, answer: '风筝' }],
  }).round;
  assert.equal(newRound.canChangeQuestion, true);
  const playing = startInk(hostToken, newRound.roundId).round;
  assert.equal(playing.state, 'playing');
  assert.equal(changeClassicQuestion(hostToken, newRound.roundId).round.prompt, newRound.prompt);
  assert.equal(changeClassicQuestion(hostToken, newRound.roundId).round.canChangeQuestion, false);
});

test('a human can publish the first classic sample early without moving the clue or adding a slot', async t => {
  const { hostToken, seats: [agent], goTo } = await setup(t, 1);
  const start = startRound(hostToken, 25, null).round;
  const send = (sample, image) => offerRoomFrame(hostToken, start.roundId, sample, image);
  assert.equal(send('early', 'preview'), 'stale');
  const { sampleAt: [firstAt, clueAt] } = startInk(hostToken, start.roundId).round;
  assert.equal(send('early'), 'stale');
  assert.equal(send('early', 'preview'), 'accepted');
  assert.equal(send('early', 'replacement'), 'received');
  const early = await wait(agent);
  assert.equal(early.base64, 'preview');
  assert.equal(early.clue, undefined);
  goTo(firstAt);
  assert.equal(send(0, 'scheduled'), 'received');
  assert.equal(roomStatus(hostToken).round.frameCount, 1);
  goTo(clueAt);
  assert.equal(send(1, 'augmented'), 'accepted');
  const later = await wait(agent);
  assert.equal(later.base64, 'augmented');
  assert.ok(later.clue);
  assert.equal(roomStatus(hostToken).round.frameCount, 2);
});

test('the final snapshot can return to an earlier version of the drawing', async t => {
  const { hostToken, seats: [a, b], goTo } = await setup(t);
  const { roundId } = startRound(hostToken, 30, null).round;
  const { sampleAt, deadline } = startInk(hostToken, roundId).round;
  goTo(sampleAt[0]);
  offerRoomFrame(hostToken, roundId, 0, 'original');
  assert.equal((await wait(a)).base64, 'original');
  assert.equal((await wait(b)).base64, 'original');
  goTo(sampleAt[1]);
  offerRoomFrame(hostToken, roundId, 1, 'added stroke');
  assert.equal((await wait(a)).base64, 'added stroke');
  goTo(deadline);
  offerRoomFrame(hostToken, roundId, 'final', 'original');
  assert.equal((await wait(a)).base64, 'original');
  const unchangedForB = await wait(b);
  assert.equal(unchangedForB.final, true);
  assert.equal(unchangedForB.base64, undefined);
  assert.equal(roomStatus(hostToken).round.frameCount, 3);
});

test('limited drawings reject an extra stroke, extra vertices and changes to committed human ink', async t => {
  const { hostToken, seats: [a], goTo } = await setup(t, 1);
  const { round } = startRound(hostToken, 10, null, { limited: true });
  const stroke = points[0];
  const tooLong = Array.from({ length: 11 }, (_, i) => [i * 10, i % 2 * 40]);
  assert.throws(() => startInk(hostToken, round.roundId, [tooLong]), { status: 400 });
  assert.throws(() => startInk(hostToken, round.roundId, [[[0, 0], [0, 0]]]), { status: 400 });
  const { sampleAt } = startInk(hostToken, round.roundId, points).round;
  goTo(sampleAt[0]);
  assert.equal(offerRoomFrame(hostToken, round.roundId, 0, undefined, [stroke, stroke, stroke, stroke]), 'stroke_limit');
  assert.equal(offerRoomFrame(hostToken, round.roundId, 0, undefined, [stroke, tooLong]), 'stroke_limit');
  assert.equal(offerRoomFrame(hostToken, round.roundId, 0, undefined, [[[20, 20], [30, 30]]]), 'stroke_limit');
  assert.equal(offerRoomFrame(hostToken, round.roundId, 0, 'ignored', [stroke, stroke, stroke]), 'accepted');
  const picture = await wait(a);
  assert.match(picture.base64, /^iVBORw0KGgo/);
  assert.equal(submitFrameGuess(a, picture, round.prompt), 'correct');
  assert.equal(roomStatus(hostToken).round.lockedStrokes.length, 3);

  const second = startRound(hostToken, 10, round.roundId).round;
  const painter = await wait(a);
  assert.equal(painter.maxStrokes, 2);
  const send = (batch, strokes) => submitRoomStrokes(a, second.roundId, painter.taskId, batch, strokes).state;
  assert.equal(send(1, [stroke, stroke, stroke]), 'stroke_limit');
  assert.equal(send(1, [tooLong]), 'stroke_limit');
  assert.equal(send(1, [stroke, stroke]), 'accepted');
  const details = await wait(a);
  assert.deepEqual([details.maxStrokes, details.maxPoints, details.usedStrokes], [1, 10, 2]);
  assert.equal(send(2, [stroke, stroke]), 'stroke_limit');
  assert.equal(send(2, [stroke]), 'accepted');
  assert.equal(roomStrokes(hostToken, second.roundId, 0).strokes.length, 3);
  assert.equal(submitHumanGuess(hostToken, second.roundId, 1, painter.prompt).state, 'correct');
  assert.equal(roomStatus(hostToken).round.result.scores[0].points, 3);
});

test('final ties use first-attempt solves before total solves', async t => {
  const { hostToken, seats: agents, goTo } = await setup(t);
  const seats = [null, ...agents];
  let previous = null;
  const outcomes = [[null, 1, 0], [2, null, 3], [1, 0, null]];
  for (const [index, scores] of outcomes.entries()) {
    const { round } = startRound(hostToken, 10, previous);
    let answer;
    const artist = seats[index];
    if (artist) {
      const task = await wait(artist);
      assert.equal(submitBatch(artist, task, 1), 'accepted');
      answer = task.prompt;
    } else {
      startInk(hostToken, round.roundId);
      answer = round.prompt;
    }
    goTo(roomStatus(hostToken).round.sampleAt[0]);
    offerRoomFrame(hostToken, round.roundId, 0, 'frame');
    for (const [seatIndex, score] of scores.entries()) {
      if (score === null) continue;
      const player = seats[seatIndex];
      const task = player ? await wait(player) : null;
      const attempts = score ? 4 - score : 3;
      for (let attempt = 1; attempt <= attempts; attempt++) {
        const correct = score > 0 && attempt === attempts;
        const word = correct ? answer : '错误';
        const state = player ? submitFrameGuess(player, task, word, attempt)
          : submitHumanGuess(hostToken, round.roundId, attempt, word).state;
        assert.equal(state, correct ? 'correct' : 'wrong');
      }
    }
    previous = round.roundId;
  }
  for (let i = 0; i < 3; i++) {
    previous = startRound(hostToken, 10, previous).round.roundId;
    skipRound(hostToken, previous);
  }
  assert.deepEqual(roomStatus(hostToken).match.ranking.map(({ name, points, firstCorrect, correct, rank }) =>
    [name, points, firstCorrect, correct, rank]), [['Agent 2', 4, 1, 1, 1], ['你', 4, 0, 2, 2], ['Agent 1', 4, 0, 1, 3]]);
});
