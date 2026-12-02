import { activityTask, assignmentsDone, setPhase, submitActivity } from './activities.mjs';
import './round-settings.js';

const { bidWindowMs, minLimitedStrokes } = globalThis.doodleRoundSettings;

export function start(round, seats, now) {
  round.state = 'bidding';
  setPhase(round, 'classic_bid', now, bidWindowMs, seats, { allowClaim: false });
  round.auction = { bids: new Map(), taskIds: new Set([...round.currentTasks.values()].map(task => task.id)) };
}

export function taskFor(round, seatId) {
  const task = activityTask(round, seatId);
  return task && { ...task, category: round.question.category, minBid: minLimitedStrokes, maxBid: round.strokeLimit };
}

export function submit(_match, round, seat, taskId, { bid, skip }) {
  return submitActivity(round, seat, taskId, { bid, skip }, ({ bid: choice }) => {
    if (skip === true) return 'invalid';
    if (choice !== null && (!Number.isInteger(choice) || choice < minLimitedStrokes || choice > round.strokeLimit)) return 'invalid';
    round.auction.bids.set(seat.id, choice);
    return 'accepted';
  });
}

export function selectArtist(match, round, now) {
  if (now < round.deadline && !assignmentsDone(round)) return;
  const { seats } = match;
  const offset = round.index % seats.length;
  const priority = [...seats.slice(offset), ...seats.slice(0, offset)];
  let chosen = round.artist;
  let lowest = Infinity;
  const bids = round.auction.bids;
  for (const player of priority) {
    const bid = bids.get(player.id);
    if (bid != null && bid < lowest) {
      chosen = player;
      lowest = bid;
    }
  }
  const winningBid = Number.isFinite(lowest) ? lowest : null;
  round.strokeLimit = winningBid ?? round.strokeLimit;
  round.auction.result = { name: chosen.name, winningBid, strokeLimit: round.strokeLimit,
    bids: seats.map(({ id, name }) => ({ name, bid: bids.get(id) ?? null })) };
  return chosen;
}
