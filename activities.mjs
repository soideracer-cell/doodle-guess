import { randomUUID } from 'node:crypto';
import './round-settings.js';

const { absenceClaimMs } = globalThis.doodleRoundSettings;

export function active(seat, now = Date.now()) {
  return seat.kind === 'human' || seat.waiters > 0 || seat.activeUntil > now;
}

export function claimDeadline(seat, now) {
  return active(seat, now) ? null : now + absenceClaimMs;
}

export function noteAbsence(round, seatId, name, outcome) {
  (round.absentSeats ??= new Set()).add(seatId);
  (round.absences ??= []).push(name + ' 缺席，' + outcome + '。');
}

export function setPhase(round, phase, now, duration, seats, { allowClaim = true, minimumAgentActionMs = 0 } = {}) {
  round.phase = phase;
  round.deadline = now + duration;
  round.phaseDuration = duration;
  round.minimumAgentActionMs = minimumAgentActionMs;
  round.currentTasks = new Map();
  for (const seat of seats) {
    const claimBy = allowClaim ? claimDeadline(seat, now) : null;
    const task = { id: randomUUID(), seatId: seat.id, name: seat.name, done: false, claimBy, deadline: now + duration };
    round.tasks.set(task.id, task);
    round.currentTasks.set(seat.id, task);
    round.deadline = Math.max(round.deadline, claimBy ?? task.deadline);
  }
}

export function claimActivity(round, seatId, now) {
  const task = round.currentTasks.get(seatId);
  if (!task || task.done || task.expired || task.claimed) return false;
  const window = task.claimBy ? round.phaseDuration : round.minimumAgentActionMs;
  if (!window) return false;
  const wasAway = Boolean(task.claimBy);
  const deadline = Math.max(task.deadline, now + window);
  task.claimed = true;
  task.claimBy = null;
  if (!wasAway && deadline === task.deadline) return false;
  task.deadline = deadline;
  round.deadline = Math.max(round.deadline, deadline);
  return true;
}

export function expireActivity(round, now) {
  const outcomes = {
    relay_seed: '本棒由系统补题', relay_draw: '这条接龙链已停止', relay_text: '这条接龙链已停止',
    undercover_draw: '本次补画已跳过', undercover_discuss: '本次讨论未参加',
    undercover_vote: '本次密投按弃权处理', undercover_guess: '本次反猜未完成',
  };
  for (const task of round.currentTasks.values()) {
    if (task.done || task.expired || now < (task.claimBy ?? task.deadline)) continue;
    task.expired = true;
    if (task.claimBy) noteAbsence(round, task.seatId, task.name, outcomes[round.phase]);
  }
}

export function activityWakeAt(round) {
  const waiting = [...round.currentTasks.values()].filter(task => !task.done && !task.expired);
  return Math.min(round.deadline, ...waiting.map(task => task.claimBy ?? task.deadline));
}

export function activityTask(round, seatId) {
  const task = round.currentTasks.get(seatId);
  if (!task || task.done || task.expired || round.state === 'finished') return;
  return { state: round.phase, roundId: round.id, taskId: task.id, deadline: task.deadline };
}

export function submitActivity(round, seat, taskId, payload, handle) {
  const task = round.tasks.get(taskId);
  if (task?.seatId !== seat.id) return 'stale';
  if (task.done) return 'received';
  if (task.expired || round.state === 'finished' || round.currentTasks.get(seat.id) !== task) return 'stale';
  const state = handle(payload);
  if (state === 'accepted') task.done = true;
  return state;
}

export function assignmentsDone(round) {
  return [...round.currentTasks.values()].every(task => task.done || task.expired);
}

export function shortText(text, maxLength) {
  return typeof text === 'string' && text.trim().length > 0 && text.trim().length <= maxLength;
}
