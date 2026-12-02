import { activityTask, assignmentsDone, setPhase, shortText, submitActivity } from './activities.mjs';
import { brush, drawingPng, maxDrawingPoints, maxDrawingStrokes, validDrawing } from './drawing.mjs';
import { normalizeAnswer } from './prompts.js';

export const minimum = 3;
const { relayDrawBonusMs, relaySeedMs, maxRelaySeedLength } = globalThis.doodleRoundSettings;
const shortSeeds = [
  '小猫钓鱼', '小狗放风筝', '机器人扫地', '青蛙打伞', '熊猫骑车', '企鹅吃冰淇淋',
  '兔子坐热气球', '章鱼弹钢琴', '恐龙背书包', '刺猬抱苹果', '鳄鱼刷牙', '猴子摘椰子',
  '海狮顶球', '树懒荡秋千', '鸭子划船', '松鼠举哑铃', '乌龟背蛋糕', '狐狸送信',
  '大象喷水洗车', '蜘蛛织围巾', '长颈鹿摘月亮', '小鸡学滑板', '蜗牛推购物车', '熊猫踢足球',
  '猫头鹰打电话', '袋鼠送包裹', '兔子修自行车', '章鱼穿雨靴',
];

function choosePhrase(previousPhrases) {
  let candidates = shortSeeds.filter(seed => !previousPhrases.has(seed));
  if (!candidates.length) {
    const last = [...previousPhrases].at(-1);
    previousPhrases.clear();
    candidates = shortSeeds.filter(seed => seed !== last);
  }
  const phrase = candidates[Math.floor(Math.random() * candidates.length)];
  previousPhrases.add(phrase);
  return phrase;
}

function beginStep(match, round, now) {
  const seats = [];
  round.assignments = new Map();
  for (const [index, chain] of round.chains.entries()) {
    if (chain.stoppedAt) continue;
    const seat = match.seats[(index + round.step - 1) % match.seats.length];
    seats.push(seat);
    round.assignments.set(seat.id, chain);
  }
  const phase = round.step % 2 === 0 ? 'relay_draw' : 'relay_text';
  setPhase(round, phase, now, match.durationSeconds * 1000 + (phase === 'relay_draw' ? relayDrawBonusMs : 0), seats);
}

export function start(match, round, now, { phraseHistory, selectQuestion }) {
  const phraseIndex = match.theme === 'mixed' ? Math.floor(Math.random() * match.seats.length) : -1;
  const phrase = phraseIndex >= 0 ? choosePhrase(phraseHistory) : null;
  const used = phrase ? [phrase] : [];
  round.chains = match.seats.map((seat, index) => {
    const answer = index === phraseIndex ? phrase : selectQuestion(used).answer;
    if (index !== phraseIndex) used.push(answer);
    const seed = { kind: 'seed', name: seat.name, text: answer };
    return match.playerSeeds
      ? { owner: seat.name, items: [], fallback: { ...seed, source: 'fallback' } }
      : { owner: seat.name, items: [seed] };
  });
  round.playerSeeds = match.playerSeeds;
  round.length = match.relayTransfers + 1;
  if (round.playerSeeds) {
    round.step = 1;
    round.assignments = new Map(match.seats.map((seat, index) => [seat.id, round.chains[index]]));
    setPhase(round, 'relay_seed', now, Math.min(match.durationSeconds * 1000, relaySeedMs), match.seats);
  } else {
    round.step = 2;
    beginStep(match, round, now);
  }
}

export function advance(match, round, now) {
  if (now < round.deadline && !assignmentsDone(round)) return false;
  if (round.phase === 'relay_seed') {
    for (const chain of round.chains) {
      if (!chain.items.length) chain.items.push(chain.fallback);
      delete chain.fallback;
    }
    round.step = 2;
    beginStep(match, round, now);
    return true;
  }
  for (const [id, task] of round.currentTasks) {
    if (task.done) continue;
    const chain = round.assignments.get(id);
    chain.stoppedAt = round.step;
    chain.missingName = match.seats.find(seat => seat.id === id).name;
  }
  if (round.step === round.length || round.chains.every(chain => chain.stoppedAt)) {
    for (const chain of round.chains) {
      if (chain.items.length !== round.length) continue;
      const last = chain.items.at(-1);
      if (normalizeAnswer(last.text) !== normalizeAnswer(chain.items[0].text)) continue;
      chain.restored = true;
      match.scores.get(last.seatId).points++;
    }
    round.state = 'finished';
    return true;
  }
  round.step++;
  beginStep(match, round, now);
  return true;
}

export function taskFor(round, seatId, forAgent = false) {
  const task = activityTask(round, seatId);
  if (!task) return;
  if (round.phase === 'relay_seed') return { ...task, maxTextLength: maxRelaySeedLength };
  const chain = round.assignments.get(seatId);
  const previous = chain.items.at(-1);
  const progress = { interaction: round.step - 1, totalInteractions: round.length - 1 };
  if (previous.strokes && forAgent) {
    previous.image ??= drawingPng(previous.strokes);
    return { ...task, ...progress, base64: previous.image };
  }
  return { ...task, ...progress, text: previous.text, strokes: previous.strokes,
    ...(task.state === 'relay_draw' ? { maxStrokes: maxDrawingStrokes, maxPoints: maxDrawingPoints, brush } : {}),
  };
}

export function view(round, seatId, { includeRelayReplay = true } = {}) {
  return {
    step: round.step, length: round.length, task: taskFor(round, seatId), playerSeeds: round.playerSeeds || undefined,
    replayAvailable: !includeRelayReplay && round.state === 'finished' ? true : undefined,
    replay: includeRelayReplay && round.state === 'finished' ? round.chains.map(({ owner, items, stoppedAt, missingName, restored }, index) => ({
      chainId: index + 1, owner, stoppedAt, missingName, restored, items: items.map(({ kind, name, strokes, text, source }) => ({ kind, name, strokes, text, source })),
    })) : undefined,
  };
}

export function submit(match, round, seat, taskId, payload) {
  return submitActivity(round, seat, taskId, payload, ({ text, strokes, randomSeed, skip }) => {
    if (skip === true) return 'invalid';
    if (round.phase === 'relay_seed') {
      const chain = round.assignments.get(seat.id);
      if (randomSeed === true) chain.items.push(chain.fallback);
      else {
        if (!shortText(text, maxRelaySeedLength)) return 'invalid';
        chain.items.push({ kind: 'seed', name: seat.name, text: text.trim().replace(/\s+/gu, ' '), source: 'player' });
      }
      return 'accepted';
    }
    const drawing = round.phase === 'relay_draw';
    if (drawing ? !validDrawing(strokes) : !shortText(text, 60)) return 'invalid';
    const entry = drawing ? { kind: 'draw', name: seat.name, strokes }
      : { kind: 'text', name: seat.name, seatId: seat.id, text: text.trim() };
    round.assignments.get(seat.id).items.push(entry);
    if (drawing) round.tasks.get(taskId).drawing = entry;
    match.scores.get(seat.id).points++;
    return 'accepted';
  });
}
