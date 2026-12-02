import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeRoom, createRoom, hostRelayReplay, hostUndercoverReplay, joinRoom, playerRelayChain, playerRoomView, playerUndercoverReplay, roomStatus, setRoomMute, startRound,
  submitHumanActivity, submitPlayerActivity, waitForRoomTask } from './rooms.mjs';

async function setup(t, count) {
  const { hostToken, code } = createRoom();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.after(() => closeRoom(hostToken));
  const seats = [];
  for (let i = 1; i <= count; i++) {
    const { playerId } = joinRoom(code, 'Agent ' + i);
    assert.ok(playerId);
    const controller = new AbortController();
    const waiting = waitForRoomTask(playerId, controller.signal);
    controller.abort();
    await waiting;
    seats.push(playerId);
  }
  return {
    hostToken, code, seats, status: () => roomStatus(hostToken), goTo(time) { now = time; },
    start: (mode, previous = null, options = {}) => startRound(hostToken, 10, previous, { mode, ...options }),
    send: (seat, task, payload) => seat
      ? submitPlayerActivity(seat, task.roundId, task.taskId, payload)
      : submitHumanActivity(hostToken, task.roundId, task.taskId, payload),
  };
}

const wait = seat => waitForRoomTask(seat, new AbortController().signal);
const sketch = [[[120, 70], [180, 140], [280, 120]]];

test('optional relay seeds stay private and timed-out seeds use the selected wordbook', async t => {
  const room = await setup(t, 2);
  const [a, b] = room.seats;
  const names = ['蓝钟', '黑棋', '纸琴'];
  const questions = names.map(answer => ({ answer, aliases: [], theme: 'custom', category: '道具', subcategory: '屋里的道具' }));
  const now = Date.now();
  room.goTo(now + 21_000); // Both Agents stopped polling before the round started.
  const alice = wait(a);
  const { round } = room.start('relay', null, { playerSeeds: true, theme: 'custom', questions });
  const human = round.task;
  const agent = await alice;
  assert.equal(round.step, 1);
  assert.equal(agent.state, 'relay_seed');
  assert.equal(agent.maxTextLength, 32);
  assert.equal(room.send(a, human, { text: '冒领其他人的出题' }), 'stale');
  assert.equal(room.send(null, human, { text: '长'.repeat(33) }), 'invalid');
  assert.equal(room.send(null, human, { text: '  河马煎鸡蛋  ' }), 'accepted');
  assert.equal(room.send(null, human, { text: '重试不会覆盖' }), 'received');
  assert.equal(room.send(a, agent, { randomSeed: true }), 'accepted');
  assert.deepEqual(room.status().players.map(player => player.points), [0, 0, 0]);
  assert.equal(room.status().round.replay, undefined);
  assert.ok(!JSON.stringify(playerRoomView(a)).includes('河马煎鸡蛋'));
  room.goTo(now + 36_000);
  const drawing = room.status().round;
  assert.equal(drawing.step, 2);
  assert.ok(names.includes(drawing.task.text));
  assert.match(drawing.absences.join(''), /Agent 2 缺席，本棒由系统补题/u);
  assert.equal((await wait(a)).text, '河马煎鸡蛋');
  const other = await wait(b);
  assert.equal(other.state, 'relay_draw');
  assert.ok(names.includes(other.text) && other.text !== drawing.task.text);
  assert.deepEqual(room.status().players.map(player => player.points), [0, 0, 0]);
});

test('relay freezes three seats, sends only the prior item, and lets other chains survive a timeout', async t => {
  const room = await setup(t, 2);
  t.mock.method(Math, 'random', () => 0);
  const [a, b] = room.seats;
  const first = room.start('relay').round;
  assert.equal(first.step, 2);
  assert.equal(first.length, 5);
  assert.equal(first.task.deadline - Date.now(), 25_000);
  assert.equal(first.replay, undefined);
  assert.match(joinRoom(room.code, 'Late').error, /本场已开始/);
  assert.equal(room.start('relay').round.roundId, first.roundId);
  const aDraw = await wait(a);
  const bDraw = await wait(b);
  assert.deepEqual(new Set([aDraw.text, bDraw.text, first.task.text]).size, 3);
  assert.equal(aDraw.text, '小猫钓鱼');
  assert.equal(aDraw.strokes, undefined);
  assert.deepEqual([aDraw.maxStrokes, aDraw.maxPoints], [24, 80]);
  assert.equal(room.send(a, bDraw, { strokes: sketch }), 'stale');
  assert.equal(room.send(b, bDraw, { strokes: sketch }), 'accepted');
  assert.equal(room.send(b, bDraw, { strokes: sketch }), 'received');
  assert.equal(room.send(null, first.task, { strokes: sketch }), 'accepted');
  assert.equal(room.status().round.step, 2);

  room.goTo(first.deadline);
  const second = room.status().round;
  assert.equal(second.step, 3);
  assert.equal(second.task.deadline - Date.now(), 10_000);
  assert.equal(second.replay, undefined);
  assert.equal(second.task.text, undefined);
  assert.deepEqual(second.task.strokes, sketch);
  assert.equal(room.send(a, aDraw, { strokes: sketch }), 'stale');
  const aText = await wait(a);
  assert.match(aText.base64, /^iVBORw0KGgo/);
  assert.equal(aText.text, undefined);
  assert.equal(room.send(a, aText, { text: '  ' }), 'invalid');
  assert.equal(room.send(a, aText, { text: '一幅画' }), 'accepted');
  assert.equal(room.send(null, second.task, { text: '另一幅画' }), 'accepted');

  const third = room.status().round;
  assert.equal(third.step, 4);
  assert.equal(third.task, undefined);
  assert.equal(third.replay, undefined);
  const [aRedraw, bRedraw] = await Promise.all([wait(a), wait(b)]);
  assert.equal(aRedraw.text, '另一幅画');
  assert.equal(bRedraw.text, '一幅画');
  assert.equal(room.send(a, aRedraw, { strokes: sketch }), 'accepted');
  assert.equal(room.send(b, bRedraw, { strokes: sketch }), 'accepted');

  const fourth = room.status().round;
  assert.equal(fourth.step, 5);
  const bLast = await wait(b);
  assert.equal(room.send(b, bLast, { text: bDraw.text + '。' }), 'accepted');
  assert.equal(room.status().players[2].points, 3);
  assert.equal(room.send(null, fourth.task, { text: '和起手词不同' }), 'accepted');
  const final = room.status();
  assert.equal(final.match.state, 'finished');
  assert.deepEqual(final.match.ranking.map(({ name, points }) => [name, points]), [['Agent 2', 4], ['你', 3], ['Agent 1', 2]]);
  assert.deepEqual(final.round.replay.map(({ owner, items, stoppedAt, restored }) => [owner, items.map(item => item.kind), stoppedAt, restored]), [
    ['你', ['seed'], 2, undefined],
    ['Agent 1', ['seed', 'draw', 'text', 'draw', 'text'], undefined, true],
    ['Agent 2', ['seed', 'draw', 'text', 'draw', 'text'], undefined, undefined],
  ]);
  assert.deepEqual(final.round.replay[1].items.map(item => item.name), ['Agent 1', 'Agent 2', '你', 'Agent 1', 'Agent 2']);
  assert.deepEqual(final.round.replay[2].items.map(item => item.name), ['Agent 2', '你', 'Agent 1', 'Agent 2', '你']);
  assert.equal(room.send(b, bLast, { text: bDraw.text }), 'received');
  assert.deepEqual(room.status().match.ranking, final.match.ranking);
});

test('relay keeps draws from the selected book distinct across matches when enough words remain', async t => {
  const room = await setup(t, 2);
  t.mock.method(Math, 'random', () => 0);
  const questions = ['甲题', '乙题', '丙题', '丁题', '戊题', '己题']
    .map(answer => ({ answer, aliases: [], category: '测试题本' }));
  const selections = [];
  let previous = null;
  for (let index = 0; index < 2; index++) {
    const { round } = room.start('relay', previous, { questions, theme: 'actions' });
    for (let step = 0; step < 3 && room.status().round.state !== 'finished'; step++) {
      room.goTo(room.status().round.deadline);
    }
    selections.push(...room.status().round.replay.map(chain => chain.items[0].text));
    previous = round.roundId;
  }
  assert.deepEqual(selections, questions.map(question => question.answer));
});

test('relay reports a skipped seat before the other chains finish their drawing step', async t => {
  const room = await setup(t, 2);
  const [, b] = room.seats;
  room.goTo(Date.now() + 21_000);
  playerRoomView(b);
  const round = room.start('relay').round;
  assert.equal(room.send(b, await wait(b), { strokes: sketch }), 'accepted');
  const notice = waitForRoomTask(b, new AbortController().signal, true);
  room.goTo(Date.now() + 15_000);
  assert.equal(room.status().round.step, 2);
  const update = await notice;
  assert.deepEqual(update.absences, ['Agent 1 缺席，这条接龙链已停止。']);
  assert.deepEqual(update.progress, { phase: 'relay_draw', pending: 1, deadline: round.task.deadline });
  assert.equal(room.send(null, round.task, { strokes: sketch }), 'accepted');
  assert.equal(room.status().round.step, 3);
});

test('relay requires three seats and still has four interactions with six players', async t => {
  const small = await setup(t, 1);
  assert.throws(() => small.start('relay'), { status: 409 });
  const room = await setup(t, 5);
  let { round } = room.start('relay');
  assert.equal(round.length, 5);
  for (const step of [2, 3, 4, 5]) {
    assert.equal(round.step, step);
    const payload = step % 2 === 0 ? { strokes: sketch } : { text: '下一棒题目' };
    for (const seat of room.seats) assert.equal(room.send(seat, await wait(seat), payload), 'accepted');
    assert.equal(room.send(null, round.task, payload), 'accepted');
    round = room.status().round;
  }
  assert.ok(round.replay.every(chain => chain.items.length === 5));
  assert.ok(room.status().match.ranking.every(entry => entry.points === 4 && entry.rank === 1));
});

test('relay optionally invites one active agent per match in room order and respects mute', async t => {
  const room = await setup(t, 2);
  let previous = null;
  const played = [];
  const phrases = [];
  t.mock.method(Math, 'random', () => 0);
  for (const nominee of [0, 1, null, 0]) {
    setRoomMute(room.hostToken, nominee === null);
    let { round } = room.start('relay', previous);
    for (const step of [2, 3, 4, 5]) {
      const payload = step % 2 === 0 ? { strokes: sketch } : { text: '下一棒' };
      for (const seat of room.seats) assert.equal(room.send(seat, await wait(seat), payload), 'accepted');
      assert.equal(room.send(null, round.task, payload), 'accepted');
      round = room.status().round;
    }
    previous = round.roundId;
    played.push(previous);
    phrases.push(round.replay[0].items[0].text);
    const settled = await Promise.all(room.seats.map(wait));
    assert.ok(settled.every(update => update.matchFinished));
    assert.deepEqual(settled.map(update => update.commentPrompt), room.seats.map((_, index) =>
      index === nominee ? { roundId: previous, optional: true } : undefined));
    assert.deepEqual(room.status().comments, []);
    const controller = new AbortController();
    const again = waitForRoomTask(room.seats[0], controller.signal);
    controller.abort();
    assert.equal((await again).commentPrompt, undefined);
  }
  const [seat] = room.seats;
  assert.equal(new Set(phrases).size, phrases.length);
  assert.equal(playerRelayChain(seat, played[0], 1), undefined);
  assert.deepEqual(room.status().earlierReplays.map(entry => entry.roundId), played.slice(1, 3));
  assert.equal(hostRelayReplay(room.hostToken, played[1]).chains.length, 3);
  assert.equal(playerRelayChain(seat, played[1], 1).items.length, 5);
  closeRoom(room.hostToken);
  assert.equal(playerRelayChain(seat, played[1], 1).items.length, 5);
});

test('undercover archives only revealed rounds and retains the four newest for the original room', async t => {
  const room = await setup(t, 3);
  const [seat] = room.seats;
  const played = [];
  let previous = null;
  for (let index = 0; index < 5; index++) {
    const { round } = room.start('undercover', previous, { modeRounds: 1 });
    assert.equal(hostUndercoverReplay(room.hostToken, round.roundId), undefined);
    assert.equal(playerUndercoverReplay(seat, round.roundId), undefined);
    for (let phase = 0; phase < 20; phase++) {
      const status = room.status();
      if (status.round.state === 'finished') break;
      room.goTo(status.round.deadline);
    }
    assert.equal(room.status().round.state, 'finished');
    previous = round.roundId;
    played.push(previous);
  }
  assert.equal(hostUndercoverReplay(room.hostToken, played[0]), undefined);
  assert.equal(playerUndercoverReplay(seat, played[0]), undefined);
  assert.deepEqual(playerRoomView(seat, undefined, true).replayIndex.map(entry => entry.roundId), played.slice(1));
  assert.ok(hostUndercoverReplay(room.hostToken, played[1]).result.answer);
  closeRoom(room.hostToken);
  assert.equal(playerUndercoverReplay(seat, played[1]).drawingTurns.length, 8);
});

const names = ['你', 'Agent 1', 'Agent 2', 'Agent 3'];

test('undercover advances an away drawing turn after 15 seconds and names the skipped seat', async t => {
  const room = await setup(t, 3);
  room.goTo(Date.now() + 21_000);
  const first = room.start('undercover').round;
  assert.equal(room.send(null, first.task, { strokes: sketch }), 'accepted');
  const absent = room.status().round;
  assert.equal(absent.artist, 'Agent 1');
  assert.equal(absent.deadline - Date.now(), 15_000);
  room.goTo(absent.deadline);
  const view = room.status();
  assert.equal(view.round.artist, 'Agent 2');
  assert.deepEqual(view.round.drawingTurns.at(-1).strokes, []);
  assert.deepEqual(view.absences, ['Agent 1 缺席，本次补画已跳过。']);
  room.goTo(Date.now() + 14_000);
  const returning = await wait(room.seats[1]);
  assert.equal(returning.deadline - Date.now(), 10_000);
  assert.equal(room.send(room.seats[1], returning, { strokes: sketch }), 'accepted');
});

async function drawUndercover(room, round, skipOne = false) {
  const participants = [null, ...room.seats];
  for (let turn = 0; turn < 8; turn++) {
    const index = turn % participants.length;
    const seat = participants[index];
    const task = seat ? await wait(seat) : round.task;
    assert.equal(round.artist, names[index]);
    assert.equal(round.pass, turn < 4 ? 1 : 2);
    assert.equal(task.maxStrokes, 2);
    assert.equal(task.voteOptions, undefined);
    if (skipOne && turn === 3) {
      room.goTo(round.deadline);
      assert.equal(room.send(seat, task, { strokes: sketch }), 'stale');
    } else {
      assert.equal(room.send(seat, task, { strokes: [...sketch, ...sketch, ...sketch] }), 'invalid');
      assert.equal(room.send(seat, task, { strokes: sketch }), 'accepted');
    }
    round = room.status().round;
  }
  assert.equal(round.phase, 'undercover_discuss');
  assert.equal(round.canvas.length, skipOne ? 7 : 8);
  return round;
}

test('undercover closes voting when the only unclaimed ballot reaches 15 seconds', async t => {
  const room = await setup(t, 3);
  t.mock.method(Math, 'random', () => 0);
  const [a, , c] = room.seats;
  const discussion = await drawUndercover(room, room.start('undercover').round);
  assert.equal(discussion.task.deadline - Date.now(), 45_000);
  room.goTo(discussion.task.deadline - 1);
  assert.equal(room.status().round.phase, 'undercover_discuss');
  room.goTo(discussion.task.deadline);
  const review = playerRoomView(a).round;
  const { task: vote } = review;
  assert.equal(vote.state, 'undercover_vote');
  assert.deepEqual(review.progress, { phase: 'undercover_vote', pending: 4, deadline: Math.max(vote.deadline, Date.now() + 15_000) });
  assert.equal(review.result, undefined);
  for (const [seat, task] of [[a, vote], [c, await wait(c)], [null, room.status().round.task]]) {
    assert.equal(room.send(seat, task, { vote: 'Agent 2' }), 'accepted');
  }
  const remaining = room.status().round;
  assert.equal(remaining.deadline - Date.now(), 15_000);
  assert.deepEqual(remaining.progress, { phase: 'undercover_vote', pending: 1, deadline: remaining.deadline });
  assert.equal(remaining.result, undefined);
  room.goTo(remaining.deadline);
  const finished = room.status();
  assert.equal(finished.round.state, 'finished');
  assert.equal(finished.round.result.scores.find(row => row.name === 'Agent 2').votedFor, null);
  assert.ok(finished.absences.includes('Agent 2 缺席，本次密投按弃权处理。'));
});

test('undercover grants a useful amount of time on a late first discussion or ballot task', async t => {
  const room = await setup(t, 3);
  const [seat] = room.seats;
  const discussion = await drawUndercover(room, room.start('undercover').round);
  room.goTo(discussion.task.deadline - 5_000);
  const talk = await wait(seat);
  assert.equal(talk.state, 'undercover_discuss');
  assert.equal(talk.deadline - Date.now(), 25_000);
  room.goTo(discussion.task.deadline);
  assert.equal((await wait(seat)).deadline, talk.deadline);
  assert.equal(room.send(seat, talk, { text: '我对照了两圈笔画。' }), 'accepted');
  const voting = room.status().round;
  assert.equal(voting.phase, 'undercover_vote');
  assert.equal(voting.task.deadline - Date.now(), 60_000);
  room.goTo(voting.task.deadline - 5_000);
  const ballot = await wait(seat);
  assert.equal(ballot.state, 'undercover_vote');
  assert.equal(ballot.deadline - Date.now(), 40_000);
  room.goTo(voting.task.deadline);
  assert.equal((await wait(seat)).deadline, ballot.deadline);
  assert.equal(room.send(seat, ballot, { vote: '你' }), 'accepted');
  assert.equal(room.status().round.state, 'finished');
});

test('undercover drawing history attributes only completed turns and marks a timeout without ink', async t => {
  const room = await setup(t, 3);
  const first = room.start('undercover').round;
  assert.deepEqual(first.drawingTurns, []);
  const agent = room.seats[0];
  assert.deepEqual(playerRoomView(agent).round.drawingTurns, []);
  const discuss = await drawUndercover(room, first, true);
  const expected = [...names, ...names].map((name, index) => ({
    number: index + 1, pass: index < 4 ? 1 : 2, name, strokes: index === 3 ? [] : sketch,
  }));
  assert.deepEqual(discuss.drawingTurns, expected);
  assert.deepEqual(discuss.drawingTurns.flatMap(turn => turn.strokes), discuss.canvas);
  for (const seat of room.seats) assert.deepEqual(playerRoomView(seat).round.drawingTurns, expected);
});

for (const { title, votes, guess, outcome, points } of [
  { title: 'civilian has unique maximum', votes: [1, 2, 1, 1], outcome: 'escaped', points: [3, 0, 0, 0] },
  { title: 'top vote ties', votes: [1, 0, 0, 1], outcome: 'escaped', points: [3, 0, 0, 0] },
  { title: 'everyone abstains', votes: [], outcome: 'escaped', points: [3, 0, 0, 0] },
  { title: 'spy guesses an alias', votes: [1, 0, 0, 0], guess: '六弦琴！', outcome: 'guessed', points: [2, 1, 1, 1] },
  { title: 'spy guesses wrong', votes: [1, 0, 0, 2], guess: '小提琴', outcome: 'caught', points: [0, 2, 2, 1] },
  { title: 'spy runs out of time', votes: [0, 0, 0], guess: null, outcome: 'caught', points: [0, 2, 2, 1] },
]) {
  test('undercover score when ' + title, async t => {
    const room = await setup(t, 3);
    t.mock.method(Math, 'random', () => 0);
    const start = room.start('undercover', null, { theme: 'music', modeRounds: 1 }).round;
    assert.equal(start.secret.role, 'spy');
    assert.equal(start.secret.category, '乐器');
    assert.equal(start.secret.prompt, undefined);
    assert.equal(start.result, undefined);
    for (const seat of room.seats) {
      const agent = playerRoomView(seat).round;
      assert.equal(agent.secret.role, 'civilian');
      assert.equal(agent.secret.prompt, '吉他');
      assert.equal(agent.task, undefined);
      assert.deepEqual(agent.canvas, []);
    }
    const discuss = await drawUndercover(room, start, true);
    assert.equal(room.send(null, discuss.task, { text: '线条像弦。' }), 'accepted');
    assert.equal(room.send(null, discuss.task, { text: '重复。' }), 'received');
    assert.deepEqual(playerRoomView(room.seats[0]).round.messages, [{ name: '你', text: '线条像弦。' }]);
    room.goTo(discuss.deadline);
    const vote = room.status().round;
    assert.equal(vote.phase, 'undercover_vote');
    assert.deepEqual(vote.task.voteOptions, names.slice(1));
    assert.equal(room.send(null, vote.task, { vote: '你' }), 'invalid');
    const seats = [null, ...room.seats];
    for (const [index, candidate] of votes.entries()) {
      if (candidate === index) continue;
      const seat = seats[index];
      const task = seat ? await wait(seat) : vote.task;
      assert.equal(task.messages[0].text, '线条像弦。');
      assert.deepEqual(task.voteOptions, names.filter((name, i) => i !== index));
      assert.equal(task.votes, undefined);
      assert.equal(room.send(seat, task, { vote: names[candidate] }), 'accepted');
      const other = playerRoomView(room.seats[2]).round;
      if (other.state !== 'finished') {
        assert.equal(other.result, undefined);
        assert.equal(other.votes, undefined);
      }
    }
    const remainingVote = room.status().round;
    if (remainingVote.phase === 'undercover_vote' && remainingVote.state !== 'finished') {
      room.goTo(remainingVote.progress.deadline);
    }
    if (guess !== undefined) {
      const reply = room.status().round;
      assert.equal(reply.task.state, 'undercover_guess');
      assert.equal(reply.task.prompt, undefined);
      assert.equal(reply.result, undefined);
      assert.equal(playerRoomView(room.seats[0]).round.task, undefined);
      if (guess === null) room.goTo(reply.deadline);
      else assert.equal(room.send(null, reply.task, { text: guess }), 'accepted');
    }
    const final = room.status();
    assert.equal(final.round.result.outcome, outcome);
    assert.equal(final.round.result.answer, '吉他');
    assert.equal(final.round.result.spy, '你');
    assert.deepEqual(final.round.result.scores.map(entry => entry.points), points);
    assert.equal(final.match.state, 'finished');
    assert.deepEqual(playerRoomView(room.seats[1]).round.result, final.round.result);
    assert.equal(final.match.completed, 1);
  });
}

test('undercover requires four ready seats and prefers fresh spies over the default three rounds', async t => {
  const small = await setup(t, 2);
  assert.throws(() => small.start('undercover'), { status: 409 });
  const room = await setup(t, 3);
  t.mock.method(Math, 'random', () => 0);
  const spies = [];
  let previous;
  for (let i = 0; i < 3; i++) {
    for (const seat of room.seats) playerRoomView(seat);
    const { match, round } = room.start('undercover', previous);
    assert.equal(match.modeRounds, 3);
    assert.equal(round.number, i + 1);
    if (i) assert.equal(playerRoomView(room.seats[0]).lastResult.number, i);
    const discussed = await drawUndercover(room, round);
    room.goTo(discussed.deadline);
    const vote = room.status().round;
    const controller = new AbortController();
    const waiting = Promise.all(room.seats.map(seat => waitForRoomTask(seat, controller.signal)));
    room.goTo(vote.deadline);
    const finished = room.status();
    controller.abort();
    await waiting;
    spies.push(finished.round.result.spy);
    assert.equal(finished.match.state, i === 2 ? 'finished' : 'playing');
    previous = round.roundId;
  }
  assert.deepEqual(spies, ['你', 'Agent 1', 'Agent 2']);
  assert.deepEqual(room.status().match.ranking.map(entry => entry.rank), [1, 1, 1, 4]);
});
