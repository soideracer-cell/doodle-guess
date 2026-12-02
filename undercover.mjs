import { activityTask, assignmentsDone, setPhase, shortText, submitActivity } from './activities.mjs';
import { drawingPng, maxDrawingPoints, validDrawing } from './drawing.mjs';
import { matchesAnswer, normalizeAnswer } from './prompts.js';

export const minimum = 4;
export const rounds = 3;
const discussionMs = 45_000;
const minimumVoteMs = 60_000;
const discussionClaim = { minimumAgentActionMs: 25_000 };
const voteClaim = { minimumAgentActionMs: 40_000 };
export const turnStrokes = 2;

function duration(match) {
  return match.durationSeconds * 1000;
}

function startTurn(match, round, now) {
  const artist = match.seats[round.turn % match.seats.length];
  round.artist = artist.name;
  round.turnStartStroke = round.strokes.length;
  setPhase(round, 'undercover_draw', now, duration(match), [artist]);
}

export function start(match, round, now, question) {
  match.undercoverSeats ??= new Set();
  if (match.undercoverSeats.size === match.seats.length) match.undercoverSeats.clear();
  const available = match.seats.filter(seat => !match.undercoverSeats.has(seat.id));
  round.spy = available[Math.floor(Math.random() * available.length)];
  match.undercoverSeats.add(round.spy.id);
  round.seats = match.seats;
  round.question = question;
  round.turn = 0;
  round.strokes = [];
  round.drawingTurns = [];
  round.messages = [];
  round.votes = new Map();
  startTurn(match, round, now);
}

function caughtSpy(round) {
  const counts = new Map();
  for (const voted of round.votes.values()) counts.set(voted, (counts.get(voted) ?? 0) + 1);
  const scores = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return scores[0]?.[0] === round.spy.id && scores[0][1] !== scores[1]?.[1];
}

function finish(match, round, outcome) {
  const scores = match.seats.map(seat => {
    const spy = seat === round.spy;
    const votedSpy = round.votes.get(seat.id) === round.spy.id;
    let points;
    if (outcome === 'escaped') points = spy ? 3 : 0;
    else if (outcome === 'guessed') points = spy ? 2 : Number(votedSpy);
    else points = spy ? 0 : votedSpy ? 2 : 1;
    match.scores.get(seat.id).points += points;
    const voted = match.seats.find(candidate => candidate.id === round.votes.get(seat.id));
    return { name: seat.name, role: spy ? 'spy' : 'civilian', points, votedFor: voted?.name ?? null };
  });
  round.result = { outcome, answer: round.question.answer, spy: round.spy.name, scores };
  round.state = 'finished';
}

export function advance(match, round, now) {
  if (round.phase === 'undercover_discuss') {
    if (now < round.deadline && !assignmentsDone(round)) return false;
    setPhase(round, 'undercover_vote', now, Math.max(minimumVoteMs, duration(match)), match.seats, voteClaim);
    return true;
  }
  if (now < round.deadline && !assignmentsDone(round)) return false;
  switch (round.phase) {
    case 'undercover_draw':
      round.drawingTurns.push({
        number: round.turn + 1, pass: Math.floor(round.turn / match.seats.length) + 1,
        name: round.artist, strokes: round.strokes.slice(round.turnStartStroke),
      });
      if (++round.turn < match.seats.length * 2) startTurn(match, round, now);
      else setPhase(round, 'undercover_discuss', now, discussionMs, match.seats, discussionClaim);
      break;
    case 'undercover_vote':
      if (caughtSpy(round)) setPhase(round, 'undercover_guess', now, duration(match), [round.spy]);
      else finish(match, round, 'escaped');
      break;
    case 'undercover_guess':
      finish(match, round, round.counterGuess && matchesAnswer(round.question, round.counterGuess) ? 'guessed' : 'caught');
      break;
  }
  return true;
}

function secretFor(round, seatId) {
  const spy = seatId === round.spy.id;
  return { role: spy ? 'spy' : 'civilian', category: round.question.category, prompt: spy ? undefined : round.question.answer };
}

export function taskFor(round, seatId, forAgent = false) {
  const task = activityTask(round, seatId);
  if (!task) return;
  const voteOptions = task.state === 'undercover_vote'
    ? round.seats.filter(seat => seat.id !== seatId).map(seat => seat.name) : undefined;
  let base64;
  if (forAgent && round.strokes.length) {
    if (round.imageCount !== round.strokes.length) {
      round.imageCount = round.strokes.length;
      round.image = drawingPng(round.strokes);
    }
    base64 = round.image;
  }
  return {
    ...task, ...secretFor(round, seatId), voteOptions, base64,
    ...(task.state === 'undercover_draw' ? { maxStrokes: turnStrokes, maxPoints: maxDrawingPoints } : {}),
    ...(['undercover_discuss', 'undercover_vote'].includes(task.state) ? { messages: round.messages, drawingTurnCount: round.drawingTurns.length } : {}),
  };
}

export function view(round, seatId, { includeUndercoverCanvas = true } = {}) {
  return {
    secret: secretFor(round, seatId),
    canvas: includeUndercoverCanvas ? round.strokes : undefined, messages: round.messages,
    drawingTurns: round.drawingTurns,
    pass: Math.min(2, Math.floor(round.turn / round.seats.length) + 1),
    artist: round.phase === 'undercover_draw' ? round.artist : undefined,
    task: taskFor(round, seatId), result: round.result,
  };
}

export function sharedStrokes(strokes) {
  if (validDrawing(strokes, { maxStrokes: turnStrokes })) {
    return strokes.map(stroke => Array.isArray(stroke) ? stroke : stroke.points);
  }
}

export function submit(match, round, seat, taskId, payload) {
  return submitActivity(round, seat, taskId, payload, ({ text, strokes, vote, skip }) => {
    if (skip === true) {
      const optional = round.phase === 'undercover_discuss' || round.phase === 'undercover_vote';
      return optional && text === undefined && strokes === undefined && vote === undefined ? 'accepted' : 'invalid';
    }
    switch (round.phase) {
      case 'undercover_draw': {
        const plain = sharedStrokes(strokes);
        if (!plain) return 'invalid';
        round.tasks.get(taskId).drawing = { strokes: plain, contextStrokeCount: round.strokes.length, maxStrokes: turnStrokes };
        round.strokes.push(...plain);
        break;
      }
      case 'undercover_discuss':
        if (!shortText(text, 60)) return 'invalid';
        round.messages.push({ name: seat.name, text: text.trim() });
        break;
      case 'undercover_vote': {
        const candidate = match.seats.find(other => other !== seat && other.name === vote);
        if (!candidate) return 'invalid';
        round.votes.set(seat.id, candidate.id);
        break;
      }
      case 'undercover_guess':
        if (!shortText(text, 60)) return 'invalid';
        round.counterGuess = normalizeAnswer(text);
        if (!round.counterGuess) return 'invalid';
        break;
    }
    return 'accepted';
  });
}
