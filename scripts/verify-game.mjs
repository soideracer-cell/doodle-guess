import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { openWordbooks } from '../wordbooks.mjs';

async function until(read, label, timeout = 12_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(80);
  } while (Date.now() < deadline);
  throw new Error('Timed out: ' + label);
}

function consoleConnection(socket) {
  let id = 0;
  const requests = new Map();
  socket.addEventListener('message', event => {
    const reply = JSON.parse(event.data);
    if (reply.id && requests.has(reply.id)) {
      requests.get(reply.id)(reply);
      requests.delete(reply.id);
    }
  });
  return async (method, params = {}) => {
    const key = ++id;
    const result = new Promise(resolve => requests.set(key, resolve));
    socket.send(JSON.stringify({ id: key, method, params }));
    const reply = await result;
    if (reply.error) throw new Error(reply.error.message);
    return reply.result;
  };
}

const only = process.argv[2];
const profile = await mkdtemp(resolve('.browser-test-'));
assert.equal(dirname(profile), process.cwd());
const server = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, DOODLE_PORT: '0', DOODLE_DATA_DIR: profile,
    ...(only === '--layout-stress' ? { DOODLE_MAX_AGENTS: '8' } : {}) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const chrome = spawn(process.env.DOODLE_CHROME ?? join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'), [
  '--headless=new', '--disable-extensions', '--disable-background-networking', '--no-first-run',
  '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
], { stdio: 'ignore', windowsHide: true });
const clients = [];
let socket;

try {
  const [[banner], devtools] = await Promise.all([
    once(server.stdout, 'data'),
    until(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0], 'Chrome'),
  ]);
  const base = banner.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const [page] = await (await fetch(`http://127.0.0.1:${devtools}/json/list`)).json();
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await once(socket, 'open');
  const cdp = consoleConnection(socket);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 960, deviceScaleFactor: 1, mobile: false });
  const evaluate = async expression => {
    const { result, exceptionDetails } = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const text = selector => evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent`);
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const enabled = selector => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el && !el.closest('[hidden]') && !el.disabled; })()`);
  const set = (selector, value) => evaluate(`document.querySelector(${JSON.stringify(selector)}).value = ${JSON.stringify(value)}`);
  const api = async (action, args = {}) => {
    const response = await fetch(base + '/api/room/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hostToken, ...args }),
    });
    const result = await response.json();
    assert.equal(response.ok, true, JSON.stringify(result));
    return result;
  };
  const pollStatus = (knownStatus, token = hostToken, options = {}, signal) => fetch(base + '/api/room/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hostToken: token, knownStatus, ...options }), signal,
  });
  await cdp('Page.navigate', { url: base });
  await until(async () => (await evaluate(`document.readyState === 'complete' && typeof room !== 'undefined'`))
    && await enabled('#create-room'), 'game page');
  await click('#create-room');
  assert.equal(await evaluate(`document.querySelector('#round-duration').valueAsNumber`), 60);
  const { code, hostToken } = await until(() => evaluate(`JSON.parse(localStorage.getItem('doodle.hostRoom'))`), 'browser room');
  const invite = await evaluate(`document.querySelector('#room-invite').value`);
  assert.match(invite, new RegExp(code));
  assert.ok(invite.includes(base + '/doodle-agent.mjs'));
  assert.match(invite, /收到 ended 后.*本次游戏专用临时目录里的 .doodle-frames/u);
  assert.ok(invite.includes('node doodle-agent.mjs ' + base + ' join ' + code));
  assert.ok(invite.includes(base + '/mcp') && invite.includes('join_room') && invite.includes('wait_for_room_task'));
  assert.equal(await evaluate(`document.querySelector('#room-code').value`), code);
  assert.equal(await evaluate(`document.querySelector('#room-endpoint').value`), base + '/mcp');

  async function connect(name, joining = true, savedId, identity) {
    const client = new Client({ name, version: '1.0.0' });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base)));
    const call = (tool, args) => client.callTool({ name: tool, arguments: args });
    const join = () => call('join_room', { code, name, ...identity });
    if (!joining) return { join };
    const joined = savedId ? null : (await join()).structuredContent;
    if (joined) assert.match(joined.instructions, /wait_for_room_task/);
    const playerId = savedId ?? joined.playerId;
    const sendRaw = (tool, task, extra) => call(tool, { playerId, roundId: task.roundId, taskId: task.taskId, ...extra });
    return {
      playerId,
      view: async (options) => (await call('get_room_view', { playerId, ...options })).structuredContent,
      replay: options => call('get_room_view', { playerId, ...options }),
      comment: async (roundId, text, messageId) =>
        (await call('post_room_comment', { playerId, roundId, text, messageId })).structuredContent.state,
      post: async payload => (await call('post_room_comment', { playerId, ...payload })).structuredContent,
      queue: async payload => (await call('queue_room_comment', { playerId, ...payload })).structuredContent,
      favorite: async (roundId, chainId) => (await call('choose_relay_favorite', { playerId, roundId, chainId })).structuredContent,
      drawingTurn: (drawingTurn, drawingTurnMode) => call('get_room_view', { playerId, drawingTurn, drawingTurnMode }),
      wait: async (updates, chatCursor, afterFrameId, includeChat, compact) => {
        const task = await call('wait_for_room_task', { playerId, updates, chatCursor, afterFrameId, includeChat, compact });
        assert.ok(!task.isError, JSON.stringify(task));
        const { instructions, state } = task.structuredContent;
        const submitTool = state === 'draw' ? 'submit_room_strokes' : ['drawing', 'hint'].includes(state) ? 'submit_room_guess'
          : (/^(relay_|undercover_)/.test(state) || state === 'classic_bid') ? 'submit_room_activity' : null;
        if (submitTool) {
          assert.ok(instructions.includes(submitTool));
          assert.match(instructions, /playerId、roundId 和 taskId/);
          const { action, deadline, remainingSeconds, serverNow, roundId, taskId } = task.structuredContent;
          assert.equal(action.tool, submitTool);
          assert.deepEqual(Object.entries(action.arguments).slice(0, 3), Object.entries({ playerId, roundId, taskId }));
          assert.ok(['strokes', 'guess', 'text', 'vote', 'bid'].includes(action.inputField));
          assert.equal(remainingSeconds, Math.max(0, Math.ceil((deadline - serverNow) / 1000)));
        }
        return { ...task.structuredContent, image: task.content.find(item => item.type === 'image') };
      },
      sendRaw,
      send: async (tool, task, extra) => (await sendRaw(tool, task, extra)).structuredContent,
    };
  }
  const [a, b, late] = ['--protocol', '--agent-script', '--legacy-agent', '--wordbooks', '--room-feedback', '--layout-stress', '--theme', '--spectating', '--seat-file', '--match-report', '--bulk-words'].includes(only)
    ? [] : [await connect('甲'), await connect('乙'), await connect('迟到', false)];
  const firstWait = new Map();
  const trackFirstWait = agent => {
    const pending = agent.wait();
    // Cleanup may close a client before its first task is consumed.
    void pending.catch(() => {});
    firstWait.set(agent, pending);
  };
  if (a && b) {
    trackFirstWait(a);
    if (only !== '--absence') trackFirstWait(b);
    await until(() => enabled('#next'), 'both MCP seats ready');
    if (only !== '--absence') {
      await until(async () => (await api('status')).players.every(seat => seat.active), 'three ready players');
      await set('#round-duration', '10');
    }
  }

  const getTask = agent => {
    if (!firstWait.has(agent)) return agent.wait();
    const task = firstWait.get(agent);
    firstWait.delete(agent);
    return task;
  };
  async function getPicture(agent) {
    let task = await getTask(agent);
    while (task.state === 'hint') task = await agent.wait();
    assert.equal(task.state, 'drawing');
    return task;
  }
  const stroke = [[[100, 90], [220, 160], [340, 90]]];
  const guess = (agent, task, answer, attempt = task.nextAttempt) => agent.send('submit_room_guess', task,
    { frameId: task.frameId, guess: answer, attempt });
  const batch = (agent, task, n) => agent.send('submit_room_strokes', task, { batch: n, strokes: stroke });
  async function drawOnPage(offset = 0, height = 50) {
    const origin = await evaluate(`(() => { const r = document.querySelector('#drawing').getBoundingClientRect(); return {x: r.left + 80, y: r.top + 80}; })()`);
    const { x, y } = { x: origin.x + offset, y: origin.y };
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 90, y: y + height, button: 'left', buttons: 1 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 90, y: y + height, button: 'left', buttons: 0 });
  }
  async function nextOnPage() {
    const id = (await api('status')).round?.roundId;
    await until(() => enabled('#next'), 'next button');
    await click('#next');
    return until(async () => {
      const state = await api('status');
      return state.round && state.round.roundId !== id && state;
    }, 'new round ID');
  }
  async function skipOnPage() {
    await until(() => enabled('#skip-round'), 'skip button');
    await click('#skip-round');
    return until(async () => {
      const state = await api('status');
      return state.round.state === 'finished' && state;
    }, 'skip settles the round');
  }
  if (only === '--mode-combinations') {
    await click('#next-settings');
    await click('#host-spectates');
    await click('#limited-auction');
    await click('#auto-seal-agent');
    await click('#only-category');
    await set('#theme', 'small-things');
    await set('#secondary-theme', 'partners');
    await set('#guess-attempts', '1');
    await set('#rotations', '2');
    const players = [a, b];
    for (let index = 0; index < 4; index++) {
      const byRotation = index < 2 ? 'small-things' : 'partners';
      const game = await nextOnPage();
      assert.equal(game.round.state, 'bidding');
      assert.equal(game.round.book, byRotation);
      assert.equal(game.round.bidTask, undefined);
      assert.equal(game.round.prompt, undefined);
      const offers = await Promise.all(players.map(agent => index === 0 ? getTask(agent) : agent.wait()));
      assert.ok(offers.every(task => task.state === 'classic_bid' && !task.prompt));
      const winner = index % 2;
      for (const [seat, task] of offers.entries()) {
        assert.equal((await players[seat].send('submit_room_activity', task, { bid: seat === winner ? 2 : null })).state, 'accepted');
      }
      const painter = players[winner];
      const reader = players[1 - winner];
      const outline = await painter.wait();
      assert.equal(outline.maxStrokes, 1);
      assert.equal((await batch(painter, outline, 1)).state, 'accepted');
      const detail = await painter.wait();
      assert.equal(detail.maxStrokes, 1);
      assert.equal((await batch(painter, detail, 2)).state, 'accepted');
      const finalFrame = await reader.wait();
      assert.equal(finalFrame.final, true);
      assert.equal(finalFrame.clue, undefined);
      assert.equal(finalFrame.remainingAttempts, 1);
      assert.equal((await guess(reader, finalFrame, outline.prompt)).pointsAwarded, 3);
      const settled = await api('status');
      assert.equal(settled.round.state, 'finished');
      assert.deepEqual(settled.round.result.scores.map(row => row.points).sort(), [3, 4]);
    }
    const classic = await api('status');
    assert.equal(classic.match.state, 'finished');
    assert.deepEqual(classic.match.ranking.map(row => row.points), [14, 14]);
    assert.ok(classic.match.ranking.every(row => row.name !== '你'));
    await until(() => enabled('#next-settings'), 'next match setup is visible');
    await click('#next-settings');
    assert.equal(await enabled('#game-mode'), true);
    await set('#game-mode', 'relay');
    await evaluate("document.querySelector('#game-mode').dispatchEvent(new Event('change'))");
    await set('#relay-transfers', '6');
    await click('#player-seeds');
    const relay = await nextOnPage();
    assert.equal(relay.match.number, 2);
    assert.equal(relay.match.relayTransfers, 6);
    assert.equal(relay.round.task.state, 'relay_seed');
    assert.equal(relay.match.size, 3);
    assert.deepEqual(relay.players.map(player => player.points), [0, 0, 0]);
    for (let step = 1; step <= 7; step++) {
      const { round } = await api('status');
      const tasks = await Promise.all(players.map(agent => agent.wait()));
      assert.equal(round.step, step);
      const submission = step === 1 ? { text: '房间玩法切换测试' }
        : step % 2 === 0 ? { strokes: stroke } : { text: '房间玩法切换测试' };
      for (const [seat, task] of tasks.entries()) {
        assert.equal(task.state, round.task.state);
        assert.equal((await players[seat].send('submit_room_activity', task, submission)).state, 'accepted');
      }
      assert.equal((await api('activity', { roundId: round.roundId, taskId: round.task.taskId, ...submission })).state, 'accepted');
    }
    const final = await api('status');
    assert.equal(final.match.state, 'finished');
    assert.ok(final.round.replay.every(chain => chain.restored && chain.items.length === 7));
    assert.deepEqual(final.match.ranking.map(row => row.points), [7, 7, 7]);
    assert.equal((await a.view()).lastMatch.mode, 'classic');
    assert.equal((await b.view()).lastMatch.completed, 4);
    await api('close');
    console.log('Cross-mode combinations: two-agent spectating, bid budgets, books, one-guess seal, and same-seats six-step relay passed.');
  }
  if (only === '--agent-auto-seal') {
    assert.equal(await evaluate("document.querySelector('#auto-seal-agent').checked"), false);
    await click('#auto-seal-agent');
    await set('#round-duration', '70');
    await set('#guess-seconds', '20');
    const humanRound = await nextOnPage();
    assert.equal(humanRound.match.autoSealAgent, true);
    assert.equal(await evaluate("document.querySelector('#auto-seal-agent').disabled"), true);
    await skipOnPage();
    const agentRound = await nextOnPage();
    const outline = await getTask(a);
    assert.equal(outline.autoSeal, true);
    assert.equal(outline.nextBatch, 1);
    assert.equal((await batch(a, outline, 1)).state, 'accepted');
    const first = await getPicture(b);
    assert.equal(first.final, undefined);
    const second = await a.wait();
    assert.equal(second.nextBatch, 2);
    assert.match(second.instructions, /立即封笔/u);
    const now = Date.now();
    const payload = { batch: 2, strokes: [[[140, 250], [260, 340], [430, 190]]] };
    assert.equal((await a.send('submit_room_strokes', second, payload)).state, 'accepted');
    const final = await b.wait(false, undefined, first.frameId);
    assert.equal(final.final, true);
    assert.equal(final.state, 'drawing');
    assert.equal(final.image.mimeType, 'image/png');
    assert.notEqual(final.frameId, first.frameId);
    assert.ok(final.deadline - now >= 19_000 && final.deadline - now <= 21_000);
    await until(async () => (await text('#clock-label')) === '猜词剩余', 'browser shows full sealed guess time');
    assert.equal((await a.send('submit_room_strokes', second, payload)).state, 'received');
    assert.equal((await guess(b, final, outline.prompt)).state, 'correct');
    await until(() => enabled('#submit-human-guess'), 'host still has their guess');
    await set('#human-guess', outline.prompt);
    await click('#submit-human-guess');
    const result = await until(async () => {
      const current = await api('status');
      return current.round.state === 'finished' && current;
    }, 'both seats score after automatic seal');
    assert.equal(result.round.roundId, agentRound.round.roundId);
    assert.deepEqual(result.round.result.scores.map(row => row.points), [3, 3, 3]);
    assert.equal(result.round.batchCount, 2);
    await api('close');
    console.log('Browser and independent MCP: optional two-batch automatic seal, unchanged guessing time and duplicate-safe receipt.');
  }
  if (only === '--guess-attempts') {
    const invalid = await fetch(base + '/api/room/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostToken, guessAttempts: 4 }),
    });
    assert.equal(invalid.status, 400);
    await set('#theme', 'partners');
    await set('#rotations', '1');
    await set('#guess-attempts', '2');
    await evaluate("document.querySelector('#guess-attempts').dispatchEvent(new Event('change'))");
    assert.match(await text('#lobby-status'), /每人猜 2 次/u);
    const first = await nextOnPage();
    assert.equal(first.match.guessAttempts, 2);
    assert.equal(await evaluate("document.querySelector('#guess-attempts').disabled"), true);
    await drawOnPage();
    await until(() => enabled('#complete-drawing'), 'human artist can seal the image');
    await click('#complete-drawing');
    const [firstA, firstB] = await Promise.all([getPicture(a), getPicture(b)]);
    assert.deepEqual([firstA.remainingAttempts, firstB.remainingAttempts], [2, 2]);
    const wrong = await guess(a, firstA, '不相干的猜词');
    assert.equal(wrong.answerLength, [...first.round.prompt].length);
    assert.equal(wrong.nextAttempt, 2);
    assert.equal(wrong.canRetryOnSameFrame, true);
    const exhausted = await guess(a, firstA, '仍然不对', 2);
    assert.equal(exhausted.remainingAttempts, 0);
    assert.equal(exhausted.nextAttempt, null);
    assert.equal((await guess(a, firstA, first.round.prompt, 3)).state, 'exhausted');
    assert.equal((await guess(b, firstB, '不相干的说法')).state, 'wrong');
    assert.equal((await guess(b, firstB, first.round.prompt, 2)).pointsAwarded, 2);
    assert.equal((await api('status')).round.state, 'finished');

    const locked = await api('start', { roundId: first.round.roundId, durationSeconds: 10, guessAttempts: 1 });
    assert.equal(locked.match.guessAttempts, 2);
    const artist = await a.wait();
    assert.equal(artist.state, 'draw');
    await batch(a, artist, 1);
    const detail = await a.wait();
    await batch(a, detail, 2);
    await until(() => enabled('#submit-human-guess'), 'host guesser sees Agent image');
    assert.match(await text('#human-guess-label'), /还剩 2 次/u);
    await set('#human-guess', '不对的答案');
    await click('#submit-human-guess');
    await until(async () => (await text('#human-guess-label')).includes('还剩 1 次'), 'host has one guess left');
    assert.match(await text('#human-guess-label'), /标准说法/u);
    await set('#human-guess', '再猜错一次');
    await click('#submit-human-guess');
    await until(async () => !await enabled('#submit-human-guess'), 'exhausted human cannot submit again');
    await skipOnPage();
    await nextOnPage();
    await skipOnPage();

    await set('#guess-attempts', '1');
    const single = await nextOnPage();
    assert.equal(single.match.guessAttempts, 1);
    await drawOnPage();
    await until(() => enabled('#complete-drawing'), 'single guess drawing ready');
    await click('#complete-drawing');
    const [singleA, singleB] = await Promise.all([a.wait(), b.wait()]);
    assert.deepEqual([singleA.remainingAttempts, singleB.remainingAttempts], [1, 1]);
    const once = await guess(a, singleA, '不对');
    assert.equal(once.nextAttempt, null);
    assert.equal(once.answerLength, undefined);
    assert.equal((await guess(b, singleB, single.round.prompt)).pointsAwarded, 3);
    assert.equal((await api('status')).round.state, 'finished');
    await api('close');
    console.log('Browser and independent MCP: one and two attempts, locked limits, final-try hints and standard points passed.');
  }
  if (only === '--auto-next') {
    await set('#rotations', '1');
    await click('#auto-next');
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 1, mobile: true });
    await nextOnPage();
    const first = await skipOnPage();
    await until(() => enabled('#pause-next'), 'auto next countdown appears for a live settlement');
    assert.match(await text('#auto-next-countdown'), /[678] 秒后继续/u);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await click('#pause-next');
    assert.equal(await enabled('#pause-next'), false);
    await delay(8200);
    assert.equal((await api('status')).round.roundId, first.round.roundId);
    const second = await nextOnPage();
    assert.equal(second.round.artist, '甲');
    await skipOnPage();
    await until(() => enabled('#pause-next'), 'second live settlement arms auto next');
    const third = await until(async () => {
      const current = await api('status');
      return current.round.roundId !== second.round.roundId && current;
    }, 'third round starts automatically');
    assert.equal(third.round.artist, '乙');
    await skipOnPage();
    assert.equal((await api('status')).match.state, 'finished');
    const staleTimer = await api('start', { roundId: third.round.roundId, continueMatch: third.match.number });
    assert.equal(staleTimer.round.roundId, third.round.roundId);
    assert.equal(staleTimer.match.state, 'finished');
    assert.equal(await enabled('#pause-next'), false);
    await cdp('Page.reload');
    await until(async () => (await text('#next')) === '再来一场', 'next match remains manual after reload');
    assert.equal(await evaluate("document.querySelector('#auto-next').checked"), true);
    assert.equal(await enabled('#pause-next'), false);

    await nextOnPage();
    const reviewing = await skipOnPage();
    await until(() => enabled('#pause-next'), 'same preference continues next match');
    await click('#open-classic-replay');
    await until(() => evaluate("document.querySelector('#classic-replay').open"), 'replay opens');
    assert.equal(await enabled('#pause-next'), false);
    await cdp('Page.reload');
    await until(async () => (await text('#next')) === '下一局', 'restores settled round');
    assert.equal(await enabled('#pause-next'), false);
    assert.equal((await api('status')).round.roundId, reviewing.round.roundId);
    await api('close');
    console.log('Browser and independent MCP: optional auto next can pause, avoids interrupting replay, and stops at the match boundary.');
  }
  if (only === '--bulk-words') {
    await click('#open-wordbooks');
    await until(() => evaluate("document.querySelector('#wordbooks-dialog').open"), 'wordbook editor opens');
    await click('#new-wordbook');
    await set('#wordbook-name', '手工玩具词本');
    await set('#wordbook-entry [name=answer]', '纸风车');
    await set('#wordbook-entry [name=aliases]', '风车');
    await evaluate("document.querySelector('#wordbook-bulk').open = true");
    await set('#wordbook-bulk-text', ['风车。', '  纸灯笼  ', '', '纸灯笼！', ' ＡＢＣ 积木 ', '风筝'].join(String.fromCharCode(10)));
    await click('#save-wordbook');
    assert.match(await text('#wordbook-bulk-status'), /加入草稿/);
    assert.ok(!(await api('wordbooks')).books.some(book => book.name === '手工玩具词本'));
    await click('#add-bulk-words');
    await until(async () => (await text('#wordbook-bulk-status')).includes('已加入 3 条，跳过 2 条'), 'duplicate aliases and answers skipped');
    assert.equal(await text('#wordbook-count'), '显示 4 / 4 条');

    await set('#wordbook-bulk-text', ['新词不能先加入', '字'.repeat(61)].join(String.fromCharCode(10)));
    await click('#add-bulk-words');
    await until(async () => (await text('#wordbook-bulk-status')).includes('第 2 行'), 'invalid line reported');
    assert.equal(await text('#wordbook-count'), '显示 4 / 4 条');

    await set('#wordbook-bulk-text', Array.from({ length: 1497 }, (_, index) => '玩具' + index).join(String.fromCharCode(10)));
    await click('#add-bulk-words');
    await until(async () => (await text('#wordbook-bulk-status')).includes('还可加入 1496 条'), 'book cap reported');
    assert.equal(await text('#wordbook-count'), '显示 4 / 4 条');

    await set('#wordbook-bulk-text', '');
    await click('#save-wordbook');
    await until(async () => (await text('#wordbook-status')) === '整本已保存。', 'bulk draft saved');
    const book = (await api('wordbooks')).books.find(item => item.name === '手工玩具词本');
    assert.deepEqual(book.entries.map(entry => entry.answer), ['纸风车', '纸灯笼', 'ABC 积木', '风筝']);
    assert.deepEqual(book.entries[0].aliases, ['风车']);
    console.log('Browser wordbooks: bulk paste, shared normalization, no partial additions, and persistent draft saved.');
  }
  if (only === '--match-report') {
    const reader = await connect('甲<script>');
    const second = await connect('乙&丙');
    await set('#rotations', '1');
    await until(() => enabled('#next'), 'two report test seats joined');
    await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
    assert.equal(await enabled('#save-match-report'), false);
    const revealed = [];
    for (let turn = 0; turn < 3; turn++) {
      await nextOnPage();
      const settled = await skipOnPage();
      revealed.push(settled.round.result.answer);
    }
    await until(() => enabled('#save-match-report'), 'report becomes available on final ranking');
    await click('#save-match-report');
    const html = await until(() => readFile(join(profile, '你画我猜-第1场-战报.html'), 'utf8').catch(() => null), 'saved offline match report');
    for (const answer of revealed) assert.ok(html.includes('「' + answer + '」'));
    assert.match(html, /甲&lt;script&gt;/);
    assert.match(html, /乙&amp;丙/);
    assert.match(html, /比赛完场 · 已结算 3 局/);
    assert.equal(html.split('已跳过本轮').length - 1, 3);
    assert.doesNotMatch(html, /<script\b|hostToken|playerId/);
    assert.equal((await reader.view()).history, undefined);

    await nextOnPage();
    const settled = await skipOnPage();
    const answered = settled.round.result.answer;
    const nowPlaying = await nextOnPage();
    const nextArtist = nowPlaying.round.artist === '甲<script>' ? reader : second;
    const privateTask = await nextArtist.wait();
    assert.equal(privateTask.state, 'draw');
    assert.notEqual(privateTask.prompt, answered);
    await evaluate("document.querySelector('#room-tools').open = true");
    await click('#close-room');
    await until(() => enabled('#save-closed-report'), 'closed report can be downloaded');
    await click('#save-closed-report');
    const closed = await until(() => readFile(join(profile, '你画我猜-第2场-关房战报.html'), 'utf8').catch(() => null), 'saved offline closed report');
    assert.ok(closed.includes('「' + answered + '」'));
    assert.ok(!closed.includes('「' + privateTask.prompt + '」'));
    assert.match(closed, /中途关房 · 已结算 1 局/);
    assert.equal(closed.split('已跳过本轮').length - 1, 1);
    assert.doesNotMatch(closed, /<script\b|hostToken|playerId/);
    console.log('Browser and independent MCP: standalone match and interrupted reports omit secrets and escape markup.');
  }
  if (only === '--auction') {
    await click('#limited-auction');
    await set('#limited-strokes', '4');
    const opened = await nextOnPage();
    const { round } = opened;
    assert.equal(round.state, 'bidding');
    assert.equal(opened.match.limitedAuction, true);
    assert.equal(round.prompt, undefined);
    assert.equal(round.artist, undefined);
    const [first, second] = await Promise.all([getTask(a), getTask(b)]);
    assert.equal(first.action.inputField, 'bid');
    assert.equal(first.maxBid, 4);
    assert.equal(second.category, round.category);
    const downloaded = join(profile, 'bid-agent.mjs');
    await writeFile(downloaded, await fetch(base + '/doodle-agent.mjs').then(response => response.text()));
    await writeFile(join(profile, 'bid-task.json'), JSON.stringify(first));
    const { stdout } = await promisify(execFile)(process.execPath,
      [downloaded, base, 'submit', '@bid-task.json', '2'], { cwd: profile });
    assert.equal(JSON.parse(stdout).state, 'accepted');
    assert.equal((await b.view()).round.bidResult, undefined);
    assert.equal((await b.send('submit_room_activity', second, { bid: 3 })).state, 'accepted');
    await until(() => enabled('#submit-bid'), 'host quote action');
    await set('#bid-amount', '4');
    await click('#submit-bid');
    const painter = await a.wait();
    assert.equal(painter.state, 'draw');
    assert.equal(painter.totalStrokeLimit, 2);
    assert.equal((await a.send('submit_room_activity', first, { bid: 5 })).state, 'received');
    await until(async () => (await text('#bid-result')).includes('甲 用 2 笔作画'), 'bids become visible after the window');
    assert.equal((await batch(a, painter, 1)).state, 'accepted');
    assert.equal((await batch(a, painter, 2)).state, 'accepted');
    const image = await getPicture(b);
    assert.equal((await guess(b, image, painter.prompt)).state, 'correct');
    await until(() => enabled('#submit-human-guess'), 'host becomes a guesser');
    await set('#human-guess', painter.prompt);
    await click('#submit-human-guess');
    await until(() => enabled('#open-classic-replay'), 'winning bid round settles');
    const outcome = (await api('status')).round.result;
    assert.deepEqual(outcome.scores.map(({ name, points }) => [name, points]), [['甲', 4], ['你', 3], ['乙', 3]]);
    const battle = await b.replay({ roundId: round.roundId });
    assert.equal(battle.structuredContent.scoring.bidBonus, 1);
    await api('close');
    console.log('Auction integrated: private bids, script submission, smallest bid wins, drawing budget and bonus are consistent.');
  }
  if (only === '--active-clock') {
    await nextOnPage();
    await skipOnPage();
    const playing = await nextOnPage();
    const painter = await getTask(a);
    assert.equal(painter.state, 'draw');
    await batch(a, painter, 1);
    const firstPicture = await getPicture(b);
    await until(() => enabled('#submit-human-guess'), 'first outline paints and unlocks guess form');
    await evaluate(`(() => {
      globalThis.tickCalls = 0;
      const tickOriginal = tick;
      tick = () => { tickCalls++; tickOriginal(); };
      globalThis.blockSecondBatch = true;
      globalThis.strokeFailures = 0;
      const fetchOriginal = fetch;
      globalThis.fetch = async (url, options) => {
        if (url === '/api/room/strokes' && blockSecondBatch && JSON.parse(options.body).after === 1) {
          strokeFailures++;
          throw new Error('模拟最后一批画作断线');
        }
        return fetchOriginal(url, options);
      };
    })()`);
    await delay(2200);
    const ticks = await evaluate('tickCalls');
    assert.ok(ticks >= 2 && ticks <= 4, 'active observer updates roughly every second, saw ' + ticks);
    const detail = await a.wait();
    await a.send('submit_room_strokes', detail, { batch: 2, strokes: [[[130, 290], [230, 325], [330, 295]]] });
    const finalPicture = await b.wait(false, undefined, firstPicture.frameId);
    assert.equal(finalPicture.state, 'drawing');
    assert.notEqual(finalPicture.frameId, firstPicture.frameId);
    assert.equal((await guess(b, finalPicture, painter.prompt)).state, 'correct');
    assert.equal((await api('guess', { roundId: playing.round.roundId, guess: painter.prompt, attempt: 1 })).state, 'correct');
    await until(async () => (await text('#clock-label')) === '已结算' && await evaluate('strokeFailures > 0'), 'room settles during the dropped second batch');
    assert.equal(await evaluate('board.cursor'), 1);
    await evaluate('globalThis.blockSecondBatch = false');
    await until(() => evaluate("board.cursor === 2 && strokes.length === 2 && !document.querySelector('#game-error').textContent"), 'missing batch arrives after settlement despite idle timer');
    await api('close');
    console.log('Active guess clock renders ' + ticks + ' times in 2.2 seconds, and final ink retries after settlement.');
  }
  if (only === '--idle-dom') {
    await until(() => evaluate("document.querySelector('#theme optgroup') && !document.querySelector('#lobby-modes').hidden"), 'stable room and wordbook labels');
    await evaluate(`(() => {
      globalThis.controlWrites = 0;
      globalThis.tickCalls = 0;
      const original = tick;
      tick = () => { tickCalls++; original(); };
      const observer = new MutationObserver(records => { controlWrites += records.length; });
      observer.observe(document.querySelector('#lobby-modes'), { subtree: true, attributes: true, attributeFilter: ['aria-pressed'] });
    })()`);
    await delay(2_050);
    assert.equal(await evaluate('controlWrites'), 0);
    assert.equal(await evaluate('tickCalls'), 0);
    await api('avatar', { name: '甲', avatar: 8 });
    await until(() => evaluate('controlWrites > 0'), 'real room changes still refresh the board');
    const applied = await evaluate('controlWrites');
    await delay(1_200);
    assert.equal(await evaluate('controlWrites'), applied);
    await api('close');
    await Promise.all(firstWait.values());
    console.log('Unchanged long polls leave game controls untouched, and a real event still updates the page.');
  }
  if (only === '--challenge-budgets') {
    await click('#limited');
    await set('#limited-strokes', '2');
    await set('#rotations', '1');
    const first = await nextOnPage();
    assert.equal(first.round.strokeLimit, 2);
    assert.equal(first.match.limitedStrokes, 2);
    async function placeLine(offset) {
      await drawOnPage(offset);
      await drawOnPage(offset + 25);
      await until(() => enabled('#finish-stroke'), 'valid polygon taps in custom challenge');
      await click('#finish-stroke');
    }
    await placeLine(0);
    await until(async () => (await text('#stroke-budget')).startsWith('1 / 2'), 'first custom stroke');
    await placeLine(85);
    await until(async () => (await text('#stroke-budget')).startsWith('2 / 2'), 'two-stroke budget exhausted');
    await drawOnPage(160);
    assert.equal(await evaluate('board.polyline.length'), 0);
    await skipOnPage();
    for (const [agent, expected] of [[a, 2], [b, 2]]) {
      await nextOnPage();
      const task = await agent.wait();
      assert.equal(task.state, 'draw');
      assert.equal(task.totalStrokeLimit, expected);
      assert.equal(task.maxStrokes, 1);
      assert.equal((await agent.send('submit_room_strokes', task, { batch: 1, strokes: [...stroke, ...stroke] })).state, 'stroke_limit');
      assert.equal((await batch(agent, task, 1)).state, 'accepted');
      assert.equal((await agent.wait()).maxStrokes, 1);
      assert.equal((await batch(agent, task, 2)).state, 'accepted');
      await skipOnPage();
    }
    await until(() => enabled('#limited-strokes'), 'settlement unlocks the stroke setting');
    await set('#limited-strokes', '5');
    const next = await nextOnPage();
    assert.equal(next.round.strokeLimit, 5);
    await skipOnPage();
    await nextOnPage();
    const longer = await a.wait();
    assert.equal(longer.totalStrokeLimit, 5);
    assert.equal(longer.maxStrokes, 2);
    assert.equal((await a.send('submit_room_strokes', longer, { batch: 1, strokes: [...stroke, ...stroke] })).state, 'accepted');
    assert.equal((await a.wait()).maxStrokes, 3);
    assert.equal((await a.send('submit_room_strokes', longer, { batch: 2, strokes: [...stroke, ...stroke, ...stroke] })).state, 'accepted');
    await api('close');
    console.log('Two- and five-stroke options enforce the exact human and Agent budgets and preserve batch ordering.');
  }

  if (only === '--postgame') {
    await click('#post-game-prompt');
    await set('#rotations', '1');
    const playMatch = async muted => {
      let ended;
      for (let index = 0; index < 3; index++) {
        const { round, match } = await nextOnPage();
        assert.equal(match.postGamePrompt, true);
        if (index !== 0) assert.equal((await getTask(index === 1 ? a : b)).state, 'draw');
        if (index === 2 && muted) await api('mute', { muted: true });
        if (index === 2 && match.number === 2) assert.equal((await a.post({ roundId: round.roundId, text: '结算时收到的公聊' })).state, 'accepted');
        await skipOnPage();
        ended = round.roundId;
      }
      return ended;
    };
    const firstRoundId = await playMatch(false);
    const [first, other] = await Promise.all([a.wait(true, '0:0'), b.wait(true, '0:0')]);
    assert.deepEqual(first.commentPrompt, { roundId: firstRoundId, optional: true });
    assert.match(first.instructions, /先看本场战报/u);
    assert.equal(other.commentPrompt, undefined);
    const pending = b.wait(true, '0:0', undefined, true, true);
    const note = await a.post({ text: '我先聊聊刚才的画', replayRoundId: firstRoundId });
    const conversation = await pending;
    assert.equal(conversation.chat.at(-1).id, note.id);
    assert.match(conversation.instructions, /继续候场。 想接话再回。/u);
    const secondRoundId = await playMatch(false);
    const [again, second] = await Promise.all([a.wait(true, '0:0'), b.wait(true, '0:0')]);
    assert.equal(again.commentPrompt, undefined);
    assert.deepEqual(second.commentPrompt, { roundId: secondRoundId, optional: true });
    const fromFinal = second.chat.find(entry => entry.text === '结算时收到的公聊');
    assert.ok(fromFinal);
    for (let number = 1; number <= 31; number++) {
      assert.equal((await a.post({ text: '后续公聊 ' + number })).state, 'accepted');
    }
    assert.ok(!(await b.view()).comments.some(entry => entry.id === fromFinal.id));
    const reply = await b.post({ text: '回复收到的结算公聊', replyTo: fromFinal.id });
    assert.equal(reply.state, 'accepted');
    assert.equal((await a.view()).comments.at(-1).replyTo, fromFinal.id);
    await playMatch(true);
    const locked = await Promise.all([a.wait(true, '0:0'), b.wait(true, '0:0', undefined, true, true)]);
    assert.ok(locked.every(update => update.matchFinished && !update.commentPrompt));
    assert.ok(locked[1].brief.roundId === locked[0].brief.roundId && locked[1].instructions.length < locked[0].instructions.length);
    await api('close');
    console.log('Optional classic post-game prompt rotates once per match, public first message wakes peers, mute prevents prompting.');
  }
  if (only === '--rotate-wordbooks') {
    await set('#theme', 'seasons');
    await set('#secondary-theme', 'professions');
    await evaluate("document.querySelector('#secondary-theme').dispatchEvent(new Event('change'))");
    assert.match(await text('#lobby-status'), /轮换 职业现场/u);
    const catalog = await api('wordbooks');
    const main = new Set(catalog.books.find(book => book.id === 'seasons').entries.map(word => word.answer));
    const extra = catalog.books.find(book => book.id === 'professions');
    const alternate = new Set(extra.entries.map(word => word.answer));
    await set('#rotations', '2');
    for (let index = 0; index < 6; index++) {
      const { match, round } = await nextOnPage();
      assert.equal(match.secondaryTheme, 'professions');
      assert.equal(round.book, index < 3 ? 'seasons' : 'professions');
      assert.equal(match.rotation, index < 3 ? 1 : 2);
      assert.equal(await evaluate("document.querySelector('#secondary-theme').disabled"), true);
      const painter = [null, a, b][index % 3];
      const prompt = painter ? (await getTask(painter)).prompt : round.prompt;
      assert.ok((index < 3 ? main : alternate).has(prompt));
      if (index === 0) {
        const next = await api('wordbooks', { operation: 'save', id: extra.id, revision: catalog.revision,
          book: { name: extra.name, entries: [{ answer: '轮换新版本', aliases: [], category: '编辑后', hint: '测试专用' }] } });
        assert.equal(next.books.find(book => book.id === extra.id).entries.length, 1);
      }
      if (index === 3) {
        await click('#change-prompt');
        const changed = await until(async () => {
          const state = (await api('status')).round;
          return state.prompt !== prompt && state;
        }, 'replacement stays within the alternate book');
        assert.ok(alternate.has(changed.prompt));
        assert.match(await text('#round-status'), /职业现场/u);
      }
      await skipOnPage();
    }
    await cdp('Page.reload');
    await until(() => evaluate("document.querySelector('#secondary-theme').value === 'professions' && document.querySelector('#next').textContent === '再来一场'"), 'second book choice persists');
    for (let index = 0; index < 4; index++) {
      const { round } = await nextOnPage();
      if (index === 3) assert.equal(round.prompt, '轮换新版本');
      await skipOnPage();
    }
    await api('close');
    console.log('Classic rotates books across six rounds; both snapshots, replacement, saved setup and next-match book reload passed.');
  }

  if (only === '--seat-file') {
    const script = join(profile, 'seat-agent.mjs');
    await writeFile(script, await fetch(base + '/doodle-agent.mjs').then(response => response.text()));
    const run = async (...args) => JSON.parse((await promisify(execFile)(process.execPath, [script, ...args], { cwd: profile })).stdout);
    const filename = '我 的席位.json';
    const joined = await run(base, 'join', code, '保存席位', 'CLI', '测试', '--save-seat', filename);
    const seatPath = join(profile, filename);
    const seat = JSON.parse(await readFile(seatPath, 'utf8'));
    assert.equal(resolve(joined.seatFile), seatPath);
    assert.deepEqual(seat, { address: base, playerId: joined.playerId, code, name: '保存席位' });
    await assert.rejects(run(base, 'join', code, '不会重复入房', '--save-seat', filename), /席位文件已存在/u);
    assert.deepEqual((await api('status')).players.map(player => player.name), ['你', '保存席位']);
    const use = (...args) => run('--seat', filename, ...args);
    assert.equal((await use('view', '--no-chat')).state, 'waiting');
    assert.equal((await use('say', '沿用保存的席位')).state, 'accepted');
    const pictureRequest = use('wait', '0:0', '--compact', '--no-chat');
    const { round } = await nextOnPage();
    await drawOnPage();
    await until(() => enabled('#complete-drawing'), 'draw for the saved seat');
    await click('#complete-drawing');
    const task = await pictureRequest;
    assert.equal(task.action.arguments.playerId, seat.playerId);
    await writeFile(join(profile, 'seat-task.json'), JSON.stringify(task));
    const mismatched = { ...task, action: { ...task.action, arguments: { ...task.action.arguments, playerId: randomUUID() } } };
    await writeFile(join(profile, 'different-seat-task.json'), JSON.stringify(mismatched));
    await assert.rejects(use('submit', '@different-seat-task.json', round.prompt), /playerId 不一致/u);
    assert.equal((await use('submit', '@seat-task.json', round.prompt)).state, 'correct');
    await api('close');
    assert.equal((await use('wait')).state, 'ended');
    assert.deepEqual(JSON.parse(await readFile(seatPath, 'utf8')), seat);
    console.log('Downloaded script saves a seat locally, reuses it across commands and does not overwrite or join twice.');
  }

  if (only === '--focus-canvas') {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 768, deviceScaleFactor: 1, mobile: false });
    const { round } = await nextOnPage();
    await until(() => enabled('#focus-canvas'), 'focus button during the host turn');
    const width = () => evaluate("document.querySelector('.paper').getBoundingClientRect().width");
    const normal = await width();
    await click('#focus-canvas');
    assert.ok(await width() > normal + 80);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.side-column')).display"), 'none');
    await drawOnPage();
    await until(() => enabled('#complete-drawing'), 'draw while zoomed');
    const controlBottom = await evaluate("document.querySelector('#complete-drawing').getBoundingClientRect().bottom");
    assert.ok(controlBottom <= 768, 'completion button at y=' + controlBottom + ', canvas width ' + await width());
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    assert.equal(await width(), normal);
    assert.equal(await evaluate('strokes.length'), 1);
    assert.equal(await evaluate("document.activeElement.id"), 'focus-canvas');
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 1, mobile: true });
    await click('#focus-canvas');
    assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth"));
    await click('#complete-drawing');
    await until(() => evaluate("!document.querySelector('.game').hasAttribute('data-drawing-focus')"), 'focus exits automatically when drawing is sealed');
    const pictures = await Promise.all([getPicture(a), getPicture(b)]);
    for (const [agent, picture] of [[a, pictures[0]], [b, pictures[1]]]) {
      assert.equal((await guess(agent, picture, round.prompt)).state, 'correct');
    }
    await api('close');
    console.log('Focus canvas enlarges desktop, keeps submit available, preserves ink and restores the room on Escape or seal.');
  }

  if (only === '--spectating') {
    const a = await connect('甲');
    trackFirstWait(a);
    await until(() => enabled('#next'), 'one Agent is enough to play with the host');
    await click('#host-spectates');
    assert.equal(await enabled('#next'), false);
    assert.match(await text('#lobby-status'), /有 1 位 Agent 入房/u);
    const rejected = await fetch(base + '/api/room/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostToken, hostSpectates: true }),
    });
    assert.equal(rejected.status, 409);
    assert.match((await rejected.json()).error, /至少需要 2 位 Agent/u);
    const b = await connect('乙');
    trackFirstWait(b);
    await set('#rotations', '1');
    await set('#round-duration', '10');
    for (const [artistName, artist, guesser] of [['甲', a, b], ['乙', b, a]]) {
      const started = await nextOnPage();
      assert.equal(started.match.hostSpectates, true);
      assert.equal(started.match.size, 2);
      assert.equal(started.round.artist, artistName);
      assert.equal(started.round.prompt, undefined);
      assert.equal(started.round.yourGuess, undefined);
      const painter = await getTask(artist);
      assert.equal(painter.state, 'draw');
      assert.equal((await batch(artist, painter, 1)).state, 'accepted');
      assert.deepEqual(await api('guess', { roundId: started.round.roundId, attempt: 1, guess: painter.prompt }), { state: 'stale' });
      const picture = await getPicture(guesser);
      await until(() => evaluate("strokes.length > 0 && document.querySelector('#human-guess-form').hidden"), 'spectator sees the image without a guess form');
      assert.equal(await text('#score-rows .seat-card .seat-status'), '房主观战');
      assert.equal(await evaluate("Boolean(document.querySelector('#score-rows .seat-card:first-child .seat-score'))"), false);
      assert.equal((await guess(guesser, picture, painter.prompt)).state, 'correct');
      await until(() => enabled('#next'), 'spectated round settles');
    }
    const final = await api('status');
    assert.equal(final.match.state, 'finished');
    assert.deepEqual(final.match.ranking.map(row => [row.name, row.points]), [['甲', 6], ['乙', 6]]);
    assert.deepEqual(final.round.result.scores.map(row => row.name).sort(), ['乙', '甲'].sort());
    await click('#host-spectates');
    const resumed = await nextOnPage();
    assert.equal(resumed.round.artist, '你');
    assert.equal(resumed.match.hostSpectates, undefined);
    assert.equal(resumed.match.size, 3);
    assert.equal(await evaluate("document.querySelector('#room-code').value"), code);
    await api('close');
    console.log('Host spectating: minimum seats, no answer leakage or host score, both Agents rotate, and host rejoins in the same room.');
  }

  if (only === '--quiet-wait') {
    const pending = b.wait(true, '0:0', undefined, false);
    const reminder = await a.post({ text: '@乙 看一眼这轮的画' });
    assert.equal(await Promise.race([pending.then(() => 'unexpected'), delay(320, 'waiting')]), 'waiting');
    await set('#rotations', '1');
    const { round } = await nextOnPage();
    await drawOnPage();
    await until(() => enabled('#complete-drawing'), 'draw before testing quiet client');
    await click('#complete-drawing');
    const [aTask, bTask] = await Promise.all([getPicture(a), pending]);
    assert.equal(bTask.state, 'drawing');
    assert.equal(bTask.chat, undefined);
    assert.equal(bTask.chatCursor, undefined);
    assert.equal((await guess(a, aTask, round.prompt)).state, 'correct');
    assert.equal((await guess(b, bTask, round.prompt)).state, 'correct');
    const downloaded = join(profile, 'quiet-agent.mjs');
    await writeFile(downloaded, await fetch(base + '/doodle-agent.mjs').then(response => response.text()));
    const { stdout } = await promisify(execFile)(process.execPath,
      [downloaded, base, 'wait', b.playerId, '0:0', '--compact', '--no-chat'], { cwd: profile });
    const brief = JSON.parse(stdout);
    assert.equal(brief.brief.answer, round.prompt);
    assert.equal(brief.chat, undefined);
    assert.doesNotMatch(brief.instructions, /想接话/u);
    for (let n = 0; n < 2; n++) {
      await nextOnPage();
      await skipOnPage();
    }
    const final = await b.wait(true, '0:0', undefined, false);
    assert.equal(final.matchFinished, true);
    assert.equal(final.chat, undefined);
    await api('close');
    assert.equal((await b.wait(true, '0:0', undefined, false)).chat, undefined);
    const replayedChat = await b.wait(true, '0:0');
    assert.equal(replayedChat.state, 'ended');
    assert.equal(replayedChat.chat[0].id, reminder.id);
    console.log('Quiet wait retains drawing, brief, settlement and unconsumed chat across the browser and CLI.');
  }
  if (only === '--chat-delta') {
    await until(() => enabled('#send-comment'), 'host chat before match');
    for (let i = 1; i <= 36; i++) {
      const reply = await a.post({ text: '记录 #' + i + ' ' + '画纸上出现了很长的一条线。'.repeat(10) });
      assert.equal(reply.sequence, i);
    }
    await until(async () => (await text('#comment-list')).includes('记录 #36 '), 'browser reads capped chat history');
    assert.equal(await evaluate("document.querySelector('#comment-list').children.length"), 30);
    assert.ok(!(await text('#comment-list')).includes('记录 #6 '));
    const before = await pollStatus('', hostToken, { commentsAfter: 36 });
    const tag = before.headers.get('X-Doodle-Status-Tag');
    const data = await before.json();
    assert.deepEqual(data.commentChanges, { first: 7, entries: [] });
    assert.equal(data.commentSequence, 36);
    assert.equal((await pollStatus(tag, hostToken, { commentsAfter: 36 })).status, 204);
    const missed = await pollStatus(tag, hostToken, { commentsAfter: 35 });
    assert.equal(missed.status, 200);
    assert.equal((await missed.json()).commentChanges.entries[0].sequence, 36);
    const overflow = (await (await pollStatus(tag, hostToken, { commentsAfter: 1 })).json()).commentChanges;
    assert.equal(overflow.reset, true);
    assert.equal(overflow.entries.length, 30);
    const ahead = (await (await pollStatus(tag, hostToken, { commentsAfter: 999 })).json()).commentChanges;
    assert.deepEqual(ahead, overflow);
    await api('avatar', { name: '甲', avatar: 4 });
    const small = await pollStatus(tag, hostToken, { commentsAfter: 36 });
    assert.equal(small.status, 200);
    const size = Buffer.byteLength(await small.text());
    const full = JSON.stringify(await api('status'));
    assert.ok(size < Buffer.byteLength(full) / 5);
    const player = await b.view({ includeComments: false, chatCursor: '35:35' });
    assert.equal(player.comments, undefined);
    assert.equal(player.chat[0].sequence, 36);
    const agentLight = Buffer.byteLength(JSON.stringify(await b.view({ includeComments: false })));
    const agentFull = Buffer.byteLength(JSON.stringify(await b.view()));
    assert.ok(agentLight < agentFull / 5);
    await cdp('Page.reload');
    await until(async () => (await text('#comment-list')).includes('记录 #36 '), 'new browser poll resumes from full recent list');
    assert.equal(await evaluate("document.querySelector('#comment-list').children.length"), 30);
    const last = await b.post({ text: '最后一条消息' });
    await until(async () => (await text('#comment-list')).includes('最后一条消息'), 'browser merges one new message');
    assert.ok(!(await text('#comment-list')).includes('记录 #7 '));
    await api('close');
    const ended = await a.view({ includeComments: false, chatCursor: '36:36' });
    assert.equal(ended.comments, undefined);
    assert.equal(ended.chat[0].id, last.id);
    console.log('Chat payload, browser: ' + size + ' vs ' + Buffer.byteLength(full)
      + ' bytes; Agent view: ' + agentLight + ' vs ' + agentFull + ' bytes.');
  }
  if (only === '--lobby-modes') {
    const activeMode = () => evaluate("document.querySelector('#lobby-modes [aria-pressed=true]').dataset.lobbyMode");
    const select = mode => click(`#lobby-modes [data-lobby-mode=${mode}]`);
    await until(() => enabled('#lobby-modes button'), 'initial mode picker');
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.board-header')).display"), 'none');
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.match-log')).display"), 'none');
    assert.equal(await activeMode(), 'classic');
    await until(() => evaluate("document.querySelector('.lobby-spot').naturalWidth === 660"), 'generated lobby art loads');
    const art = await fetch(base + '/assets/lobby-sketchbook.webp');
    assert.equal(art.headers.get('content-type'), 'image/webp');
    assert.ok((await art.arrayBuffer()).byteLength < 40_000);
    await select('undercover');
    assert.equal(await activeMode(), 'undercover');
    assert.equal(await enabled('#next'), false);
    assert.match(await text('#lobby-status'), /至少需要 4 人/u);
    await select('relay');
    assert.equal(await activeMode(), 'relay');
    assert.equal(await enabled('#next'), true);
    await click('#next-settings');
    assert.equal(await evaluate("document.querySelector('#room-tools').open && document.activeElement.id === 'game-mode'"), true);
    assert.equal(await evaluate("document.querySelector('#room-settings-panel').hidden"), true);
    await evaluate("const tab = document.querySelector('#match-settings-tab'); tab.focus(); tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));");
    assert.equal(await evaluate("document.activeElement.id === 'room-settings-tab' && document.querySelector('#match-settings-panel').hidden"), true);
    assert.equal(await enabled('#close-room'), true);
    await evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));");
    assert.equal(await evaluate("document.activeElement.id === 'match-settings-tab' && document.querySelector('#room-settings-panel').hidden"), true);
    await evaluate("document.querySelector('#room-tools').open = false");
    if (process.env.DOODLE_CAPTURE_LAYOUT === '1') {
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      await writeFile(resolve('.lobby-desktop-review.png'), Buffer.from(data, 'base64'));
    }
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 1, mobile: true });
    const fit = () => evaluate(`(() => {
      const paper = document.querySelector('.paper').getBoundingClientRect();
      const buttons = [...document.querySelectorAll('[data-lobby-mode]')];
      return buttons.every(button => {
        const box = button.getBoundingClientRect();
        return box.left >= paper.left && box.right <= paper.right && box.bottom <= paper.bottom && box.height >= 44;
      });
    })()`);
    assert.equal(await fit(), true);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 1, mobile: true });
    assert.equal(await fit(), true);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 1, mobile: true });
    assert.ok(await evaluate("document.querySelector('.seat-card').getBoundingClientRect().bottom") < 760);
    if (process.env.DOODLE_CAPTURE_LAYOUT === '1') {
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      await writeFile(resolve('.lobby-mobile-review.png'), Buffer.from(data, 'base64'));
    }
    await select('classic');
    await set('#rotations', '1');
    for (let n = 0; n < 3; n++) {
      await nextOnPage();
      assert.equal(await enabled('#lobby-modes button'), false);
      await skipOnPage();
    }
    await until(() => enabled('#lobby-modes button'), 'mode picker comes back after match');
    assert.equal(await enabled('#open-classic-replay'), true);
    assert.equal(await evaluate("!document.querySelector('#lobby-modes').closest('.paper')"), true);
    await select('relay');
    await evaluate("document.querySelector('[data-lobby-mode=relay]').focus()");
    await api('avatar', { name: '甲', avatar: 7 });
    await until(() => evaluate("document.querySelectorAll('.seat-avatar')[1].dataset.avatarSlot === '7'"), 'unrelated poll updates room data');
    assert.equal(await evaluate("document.activeElement.dataset.lobbyMode"), 'relay');
    assert.equal((await nextOnPage()).match.mode, 'relay');
    assert.equal(await enabled('#lobby-modes button'), false);
    await api('close');
    await Promise.all(firstWait.values());
    console.log('Lobby mode picker: seat counts, settings, desktop/mobile fit, replay retained and in-room rematch.');
  }
  if (only === '--chat-defer') {
    const { round } = await nextOnPage();
    await until(() => enabled('#comment-defer'), 'active turn supports deferred chat');
    await set('#comment-text', '这句话到揭晓才公开');
    await click('#comment-defer');
    assert.equal(await text('#send-comment'), '排队');
    await evaluate(`(() => {
      const original = fetch;
      globalThis.fetch = async (url, options) => {
        const response = await original(url, options);
        if (url.endsWith('/comment-after-round')) throw new Error('Lost deferred comment receipt');
        return response;
      };
    })()`);
    await click('#send-comment');
    await until(async () => (await text('#comment-status')).includes('Lost deferred comment receipt'), 'deferred receipt lost');
    const payload = { roundId: round.roundId, text: '@乙 只在揭晓后收到', messageId: randomUUID() };
    const sent = await a.queue(payload);
    assert.equal(sent.state, 'queued');
    assert.deepEqual(await a.queue(payload), sent);
    const downloaded = join(profile, 'doodle-agent.mjs');
    await writeFile(downloaded, await fetch(base + '/doodle-agent.mjs').then(response => response.text()));
    const cliText = '下载脚本也能等到揭晓';
    const { stdout } = await promisify(execFile)(process.execPath,
      [downloaded, base, 'say', a.playerId, cliText, '--after-round', round.roundId, '--id', randomUUID()], { cwd: profile });
    assert.equal(JSON.parse(stdout).state, 'queued');
    assert.equal((await b.view({ chatCursor: '0:0' })).comments.length, 0);
    await cdp('Page.reload');
    await until(async () => (await text('#send-comment')) === '排队' && await enabled('#comment-defer'), 'draft timing restored');
    assert.equal(await evaluate("document.querySelector('#comment-text').value"), '这句话到揭晓才公开');
    await click('#send-comment');
    await until(async () => (await text('#comment-status')) === '已排队，本局揭晓后公开。', 'retry keeps the original receipt');
    assert.equal((await api('status')).comments.length, 0);
    const agentWait = b.wait(true, '0:0');
    await skipOnPage();
    const reveal = await agentWait;
    assert.equal(reveal.brief.answer, round.prompt);
    assert.deepEqual(reveal.chat.map(message => message.text), ['这句话到揭晓才公开', payload.text, cliText]);
    await until(async () => (await text('#comment-list')).includes(payload.text), 'deferred messages published on the page');
    assert.equal(await evaluate("document.querySelector('#comment-list').children.length"), 3);
    assert.ok(!(await enabled('#comment-defer')));
    const next = await nextOnPage();
    await until(() => enabled('#comment-defer'), 'new round for protected draft');
    await set('#comment-text', '这句仍在草稿里');
    await click('#comment-defer');
    await skipOnPage();
    await click('#send-comment');
    await until(async () => (await text('#comment-status')).includes('这局已结束'), 'stale draft cannot become immediate chat');
    assert.ok(!(await a.view()).comments.some(entry => entry.text === '这句仍在草稿里'));
    const invisible = await a.queue({ roundId: next.round.roundId, text: '没有待揭晓结果' });
    assert.equal(invisible.state, 'no_reveal_pending');
    await api('close');
    console.log('Deferred chat in browser and MCP: missed receipt, reload, exactly once, ordered delivery and stale-draft protection.');
  }
  if (only === '--touch') {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 2, mobile: true });
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    await set('#rotations', '1');
    const moving = await nextOnPage();
    await until(() => enabled('#touch-scroll'), 'touch drawing turn');
    assert.ok(await evaluate("matchMedia('(any-pointer: coarse)').matches"));
    const mode = () => evaluate("getComputedStyle(document.querySelector('#drawing')).touchAction");
    const press = (type, touchPoints) => cdp('Input.dispatchTouchEvent', { type, touchPoints });
    const position = () => evaluate(`(() => {
      const rect = document.querySelector('#drawing').getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 3), y: Math.round(rect.top + rect.height * .68), id: 1 };
    })()`);
    assert.equal(await mode(), 'none');
    assert.ok(await evaluate("[...document.querySelectorAll('.toolbar button:not([hidden])')].every(button => button.getBoundingClientRect().height >= 44)"));
    await click('#touch-scroll');
    assert.equal(await mode(), 'pan-y pinch-zoom');
    const swipe = await position();
    await evaluate("window.swipeEnded = false; addEventListener('scrollend', () => { window.swipeEnded = true; }, { once: true });");
    await press('touchStart', [swipe]);
    await press('touchMove', [{ ...swipe, y: swipe.y - 44 }]);
    await press('touchMove', [{ ...swipe, y: swipe.y - 94 }]);
    await press('touchEnd', []);
    await until(() => evaluate('window.swipeEnded && scrollY > 20'), 'finger scroll crosses the paused canvas');
    assert.equal(await evaluate('strokes.length'), 0);
    assert.equal((await api('status')).round.state, 'preparing');
    await evaluate("new Promise(resolve => { if (!scrollY) return resolve(); addEventListener('scrollend', resolve, { once: true }); scrollTo(0, 0); })");
    await click('#touch-scroll');
    assert.equal(await mode(), 'none');
    const origin = await position();
    assert.equal(await evaluate(`document.elementFromPoint(${origin.x}, ${origin.y}).id`), 'drawing');
    await press('touchStart', [origin]);
    await press('touchMove', [{ ...origin, x: origin.x + 46, y: origin.y - 27 }]);
    await press('touchEnd', []);
    assert.equal(await evaluate('strokes.length'), 1);
    assert.ok(await evaluate('strokes[0].points.length >= 2'));
    await until(() => enabled('#complete-drawing'), 'seal touch ink');
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    const buttonBottom = await evaluate("document.querySelector('#complete-drawing').getBoundingClientRect().bottom");
    assert.ok(buttonBottom <= 760, 'mobile drawing completion stays in view at y=' + buttonBottom);
    if (process.env.DOODLE_CAPTURE_LAYOUT === '1') {
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      await writeFile(resolve('.touch-review.png'), Buffer.from(data, 'base64'));
    }
    await click('#touch-scroll');
    assert.equal(await mode(), 'pan-y pinch-zoom');
    await click('#complete-drawing');
    await until(async () => (await api('status')).round.state === 'sealing', 'touch drawing sealed');
    assert.equal(await evaluate("document.querySelector('#touch-scroll').getAttribute('aria-pressed')"), 'false');
    assert.equal(await evaluate("document.querySelector('#touch-scroll').hidden"), true);
    const pictures = await Promise.all([getPicture(a), getPicture(b)]);
    for (const [agent, picture] of [[a, pictures[0]], [b, pictures[1]]]) {
      assert.equal((await guess(agent, picture, moving.round.prompt)).state, 'correct');
    }
    await nextOnPage();
    await skipOnPage();
    await nextOnPage();
    await skipOnPage();
    await evaluate("document.querySelector('#limited').checked = true");
    await nextOnPage();
    await until(() => enabled('#touch-scroll'), 'limited touch drawing turn');
    const point = await position();
    await press('touchStart', [point]);
    await press('touchMove', [{ ...point, x: point.x + 36 }]);
    await press('touchEnd', []);
    assert.equal(await evaluate('board.polyline.length'), 0);
    await press('touchStart', [point]);
    await press('touchStart', [point, { id: 2, x: point.x + 50, y: point.y - 25 }]);
    await press('touchEnd', []);
    assert.equal(await evaluate('board.polyline.length'), 1);
    await press('touchStart', [{ ...point, x: point.x + 24 }]);
    await press('touchEnd', []);
    assert.equal(await evaluate('board.polyline.length'), 2);
    await click('#finish-stroke');
    await until(async () => (await api('status')).round.lockedStrokes.length === 1, 'only the two primary taps make a polyline');
    await api('close');
    console.log('Isolated Chrome touch gestures: mobile canvas scroll, real touches, PNG guesses and secondary-finger rejection.');
  }
  if (only === '--layout-stress') {
    const names = Array.from({ length: 8 }, (_, index) => '长昵称测试玩家涂鸦冒险社第' + (index + 1) + '号');
    for (const name of names) await connect(name);
    const guest = await connect('超额报名', false);
    const seatsFull = await guest.join();
    assert.equal(seatsFull.isError, true);
    assert.match(seatsFull.content[0].text, /席位已满/);
    await until(() => evaluate("document.querySelectorAll('#score-rows .seat-card').length === 9"), 'full room standings');
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 768, deviceScaleFactor: 1, mobile: false });
    const checkWidth = () => evaluate(`document.documentElement.scrollWidth <= innerWidth`);
    assert.equal(await checkWidth(), true);
    const commentBottom = await evaluate("document.querySelector('#send-comment').getBoundingClientRect().bottom");
    assert.ok(commentBottom <= 768, 'the full room chat button starts on screen at y=' + commentBottom);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
    assert.equal(await checkWidth(), true);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#score-rows .seat-name')].map(node => node.textContent)"), ['你', ...names]);
    const opened = await nextOnPage();
    assert.equal(opened.match.size, 9);
    await skipOnPage();
    await api('close');
    console.log('Full room with eight long Agent names passed desktop and narrow layouts, seating and capacity checks.');
  }
  if (only === '--theme') {
    const colors = () => evaluate(`(() => {
      const style = selector => getComputedStyle(document.querySelector(selector));
      return { scheme: style('html').colorScheme, board: style('.board').backgroundColor,
        paper: style('.paper').backgroundColor, ink: style('.board').color };
    })()`);
    const light = await colors();
    assert.equal(light.scheme, 'light');
    await click('#dark-theme');
    const dark = await colors();
    assert.equal(dark.scheme, 'dark');
    assert.equal(dark.paper, light.paper);
    assert.notEqual(dark.board, light.board);
    const luminance = color => {
      const rgb = color.match(/\d+/g).map(channel => Number(channel) / 255);
      return rgb.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
        .reduce((result, channel, index) => result + channel * [0.2126, 0.7152, 0.0722][index], 0);
    };
    assert.ok((luminance(dark.ink) + 0.05) / (luminance(dark.board) + 0.05) >= 4.5);
    await cdp('Page.reload');
    await until(() => evaluate("document.documentElement.dataset.theme === 'dark' && Boolean(room)"), 'room and dark theme after reload');
    assert.equal(await evaluate("document.querySelector('#dark-theme').checked"), true);
    if (process.env.DOODLE_CAPTURE_LAYOUT === '1') {
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      await writeFile(resolve('.dark-review.png'), Buffer.from(data, 'base64'));
    }
    await evaluate("document.querySelector('#room-tools').open = true");
    await click('#dark-theme');
    assert.deepEqual(await colors(), light);
    await api('close');
    console.log('Dark preference persists across reload with readable panels and an unchanged paper color.');
  }
  if (only === '--room-feedback') {
    const steady = await pollStatus('');
    const initialTag = steady.headers.get('X-Doodle-Status-Tag');
    assert.ok(initialTag);
    const idleStart = performance.now();
    assert.equal((await pollStatus(initialTag, hostToken, { waitForChange: true })).status, 204);
    assert.ok(performance.now() - idleStart >= 650, 'unchanged status waits before sending 204');
    const liveStart = performance.now();
    const controller = new AbortController();
    const interrupted = assert.rejects(pollStatus(initialTag, hostToken, { waitForChange: true }, controller.signal), { name: 'AbortError' });
    const live = [
      pollStatus(initialTag, hostToken, { waitForChange: true }),
      pollStatus(initialTag, hostToken, { waitForChange: true }),
    ];
    await delay(100);
    controller.abort();
    await interrupted;
    const changedAt = performance.now();
    assert.equal((await api('mute', { muted: true })).muted, true);
    const [pushed, other] = await Promise.all(live);
    assert.equal(pushed.status, 200);
    assert.equal(other.status, 200);
    assert.equal(pushed.headers.get('X-Doodle-Status-Tag'), other.headers.get('X-Doodle-Status-Tag'));
    assert.equal((await pushed.json()).commentWindow.muted, true);
    assert.equal((await other.json()).commentWindow.muted, true);
    assert.ok(performance.now() - liveStart < 700, 'room changes wake a held status request');
    console.log('Host status notification after change: ' + Math.round(performance.now() - changedAt) + ' ms');
    await api('mute', { muted: false });
    const star = await connect('星光', true, undefined, { platform: 'Antigravity', model: 'Gemini' });
    const blue = await connect('蓝鲸', true, undefined, { platform: 'CLI', model: 'DeepSeek' });
    await connect('纸星星', true, undefined, { platform: 'ChatGPT' });
    await connect('线稿', true, undefined, { platform: 'Anthropic', model: 'Claude' });
    await until(() => evaluate(`['gemini', 'deepseek', 'chatgpt', 'claude'].every(model =>
      document.querySelector('[data-model-family="' + model + '"]'))`), 'self-declared avatar families');
    const notice = blue.wait(true, '0:0');
    await set('#comment-text', '@蓝鲸 欢迎！');
    await click('#send-comment');
    const received = await notice;
    assert.equal(received.reason, 'lobby');
    assert.equal(received.chat[0].text, '@蓝鲸 欢迎！');
    assert.deepEqual((await blue.wait(true, '0:0')).chat, received.chat);
    assert.doesNotMatch(await text('#score-rows'), /Antigravity|Gemini|DeepSeek/);
    await evaluate("globalThis.stableHostCard = document.querySelector('#score-rows .seat-card')");
    await evaluate(`(() => {
      const select = document.querySelectorAll('#avatar-settings select')[1];
      select.value = '7';
      select.dispatchEvent(new Event('change'));
    })()`);
    await until(() => evaluate(`document.querySelectorAll('#score-rows .seat-avatar')[1].dataset.avatarSlot === '7'`), 'host avatar override');
    assert.equal(await evaluate("stableHostCard === document.querySelector('#score-rows .seat-card')"), true);
    const post = { text: '大家好', messageId: randomUUID() };
    const sent = await star.post(post);
    assert.equal(sent.state, 'accepted');
    assert.ok(sent.id && Number.isSafeInteger(sent.sequence));
    assert.deepEqual(await star.post(post), { ...sent, state: 'received' });
    await until(() => enabled('#comment-list button[aria-label="回复 星光"]'), 'reply control');
    await click('#comment-list button[aria-label="回复 星光"]');
    await set('#comment-text', '欢迎星光');
    const replying = star.wait(true, received.chatCursor);
    await click('#send-comment');
    const reply = await replying;
    assert.equal(reply.chat[0].text, '欢迎星光');
    assert.equal(reply.chat[0].replyName, '星光');
    const ordered = await blue.wait(true, received.chatCursor);
    assert.deepEqual(ordered.chat.map(message => message.text), ['大家好', '欢迎星光']);
    assert.equal(ordered.chat[0].id, sent.id);
    assert.ok(ordered.chat[0].sequence < ordered.chat[1].sequence);
    await click('#mute-room');
    await until(async () => (await blue.view()).commentWindow.muted, 'mute propagates');
    assert.equal(await star.comment(null, '这条不公开'), 'muted');
    await click('#mute-room');
    await until(async () => !(await blue.view()).commentWindow.muted, 'unmute propagates');
    for (let n = 0; n < 10; n++) {
      assert.equal((await api('comment', { text: '聊天滚动检查 ' + n })).state, 'accepted');
    }
    await until(async () => (await text('#comment-list')).includes('聊天滚动检查 9'), 'scrollable chat history');
    await evaluate(`(() => {
      const chat = document.querySelector('#comment-list');
      globalThis.firstChatRow = chat.firstElementChild;
      chat.scrollTop = 0;
    })()`);
    assert.equal(await blue.comment(null, '滑动时来的新消息'), 'accepted');
    await until(() => enabled('#new-comments'), 'new message badge while reading older chat');
    assert.match(await text('#new-comments'), /1 条新消息/);
    assert.equal(await evaluate("document.querySelector('#comment-list').firstElementChild === firstChatRow && document.querySelector('#comment-list').scrollTop === 0"), true);
    await click('#new-comments');
    assert.equal(await enabled('#new-comments'), false);
    assert.equal(await evaluate(`(() => {
      const chat = document.querySelector('#comment-list');
      return chat.scrollHeight - chat.clientHeight - chat.scrollTop < 8;
    })()`), true);
    await click('#comment-list button[aria-label="回复 蓝鲸"]');
    await set('#comment-text', '恢复后只发一次');
    await evaluate(`(() => {
      document.querySelector('#comment-text').dispatchEvent(new Event('input'));
      const original = fetch;
      globalThis.fetch = async (url, options) => {
        const response = await original(url, options);
        if (url === '/api/room/comment') throw new Error('comment receipt lost');
        return response;
      };
    })()`);
    await click('#send-comment');
    await until(async () => (await text('#comment-status')).includes('receipt lost'), 'server accepted before the browser lost the receipt');
    assert.equal((await api('status')).comments.filter(message => message.text === '恢复后只发一次').length, 1);
    await cdp('Page.reload');
    await until(async () => await enabled('#send-comment')
      && await evaluate("document.querySelector('#comment-text').value") === '恢复后只发一次', 'comment text survives page reload');
    assert.equal(await enabled('#cancel-reply'), true);
    await click('#send-comment');
    await until(async () => (await text('#comment-status')).includes('发言已记录'), 'retry acknowledges the original comment');
    const savedComments = (await api('status')).comments.filter(message => message.text === '恢复后只发一次');
    assert.equal(savedComments.length, 1);
    assert.equal(savedComments[0].replyName, '蓝鲸');
    assert.equal(await evaluate("sessionStorage.getItem('doodle.commentDraft') === null"), true);

    const round = await nextOnPage();
    const baselineChat = await blue.view({ chatCursor: '0:0' });
    const hearing = blue.wait(true, baselineChat.chatCursor);
    assert.equal((await api('comment', { text: '@蓝鲸 我先起笔' })).state, 'accepted');
    const phase = await hearing;
    assert.equal(phase.progress.artist, '你');
    assert.equal(phase.progress.phase, 'preparing');
    assert.ok(phase.progress.remainingSeconds > 0);
    assert.match(phase.instructions, /当前环节约剩/);
    assert.equal(await star.comment(round.round.roundId, '这轮玩得开心'), 'accepted');
    await skipOnPage();
    const brief = await star.wait(true, reply.chatCursor);
    const normal = await blue.wait(true, ordered.chatCursor);
    assert.ok(normal.chat.some(message => message.text === '这轮玩得开心'));
    assert.equal(brief.reason, 'round_closed');
    assert.equal(brief.nextArtist, '星光');
    assert.equal(brief.brief.answer, round.round.prompt);
    assert.equal(brief.brief.scores.length, 5);
    await nextOnPage();
    const unrevealed = await star.wait();
    assert.equal(unrevealed.state, 'draw');
    assert.notEqual(unrevealed.prompt, round.round.prompt);
    await evaluate(`(() => {
      const original = fetch;
      globalThis.fetch = async (url, options) => {
        const response = await original(url, options);
        if (url === '/api/room/close') await new Promise(resolve => setTimeout(resolve, 600));
        return response;
      };
      document.querySelector('#room-tools').open = true;
    })()`);
    await click('#close-room');
    await until(() => enabled('#closed-room-report summary'), 'browser reads the close receipt after an intervening 410 poll');
    const hostSummary = await text('#closed-report-summary');
    assert.ok(hostSummary.includes('中途关房') && hostSummary.includes('「' + round.round.prompt + '」'));
    assert.ok(!hostSummary.includes('「' + unrevealed.prompt + '」'));
    assert.equal(await evaluate("document.querySelector('#closed-report-ranks').rows.length"), 5);
    const { report: hostReceipt } = await api('close');
    assert.equal(hostReceipt.answer, round.round.prompt);
    assert.equal(hostReceipt.round, undefined);
    await cdp('Page.reload');
    await until(async () => (await text('#closed-report-summary')) === hostSummary, 'host close report stays after page reload');
    const report = await star.view();
    assert.equal(report.state, 'ended');
    assert.equal(report.complete, false);
    assert.equal(report.round.result.answer, round.round.prompt);
    console.log('Browser and MCP: declared avatars, optional mentions/replies, mute, reveal brief and interrupted-match report passed.');
  }
  if (only === '--wordbooks') {
    const catalog = await api('wordbooks');
    const manifest = await api('wordbooks', { operation: 'catalog' });
    assert.deepEqual(manifest, { revision: catalog.revision, books: catalog.books.map(({ id, name }) => ({ id, name })) });
    const manifestSize = Buffer.byteLength(JSON.stringify(manifest));
    const catalogSize = Buffer.byteLength(JSON.stringify(catalog));
    assert.ok(manifestSize < catalogSize / 10);
    await cdp('Page.enable');
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const original = fetch;
      globalThis.bookRequests = [];
      globalThis.fetch = (url, options) => {
        if (url.endsWith('/wordbooks')) bookRequests.push(JSON.parse(options.body).operation ?? 'editor');
        return original(url, options);
      };
    })()` });
    await cdp('Page.reload');
    await until(() => evaluate("globalThis.bookRequests?.includes('catalog') && document.querySelector('#theme optgroup')"), 'lobby loads only names');
    assert.deepEqual(await evaluate('bookRequests'), ['catalog']);
    console.log('Wordbook browse payload: ' + manifestSize + ' versus ' + catalogSize + ' bytes.');
    assert.ok(catalog.books.find(book => book.id === 'scenes').entries.length >= 20);
    assert.equal(catalog.books.find(book => book.id === 'actions').entries.length, 55);
    assert.equal(catalog.books.find(book => book.id === 'odd-relay').entries.length, 36);
    assert.equal(catalog.books.find(book => book.id === 'professions').entries.length, 48);
    assert.equal(catalog.books.find(book => book.id === 'seasons').entries.length, 48);
    assert.equal(catalog.books.find(book => book.id === 'partners').entries.length, 36);
    assert.equal(catalog.books.find(book => book.id === 'small-things').entries.length, 48);
    const legacyDir = join(profile, 'legacy-catalog');
    await mkdir(legacyDir);
    await writeFile(join(legacyDir, 'wordbooks.json'), JSON.stringify({
      ...catalog, books: catalog.books.filter(book => !['scenes', 'actions', 'odd-relay', 'professions', 'seasons', 'partners', 'small-things'].includes(book.id)),
    }));
    const migrated = await openWordbooks(legacyDir);
    assert.ok(migrated.pool('scenes').some(question => question.answer === '猫偷鱼'));
    assert.equal(migrated.pool('actions').length, 55);
    assert.equal(migrated.pool('actions'), migrated.pool('actions'));
    assert.equal(migrated.pool('odd-relay').length, 36);
    assert.equal(migrated.pool('professions').length, 48);
    assert.equal(migrated.pool('seasons').length, 48);
    assert.equal(migrated.pool('partners').length, 36);
    assert.equal(migrated.pool('small-things').length, 48);
    assert.ok(migrated.pool('mixed').every(question => !['scenes', 'actions', 'odd-relay', 'professions', 'seasons', 'partners', 'small-things'].includes(question.theme)));
    await click('#open-wordbooks');
    await until(() => evaluate("document.querySelector('#wordbooks-dialog').open"), 'wordbook editor');
    assert.deepEqual(await evaluate('bookRequests'), ['catalog', 'open']);
    const editable = await api('wordbooks', { operation: 'open', id: 'partners' });
    assert.deepEqual(editable.books, manifest.books);
    assert.equal(editable.book.id, 'partners');
    assert.equal(editable.book.entries.length, 36);
    assert.ok(editable.books.every(book => book.entries === undefined));
    const editableSize = Buffer.byteLength(JSON.stringify(editable));
    assert.ok(editableSize < catalogSize * 0.2);
    console.log('Single-book editor payload: ' + editableSize + ' versus ' + catalogSize + ' bytes.');
    await set('#wordbook-pick', 'partners');
    await evaluate("document.querySelector('#wordbook-pick').dispatchEvent(new Event('change'))");
    await until(async () => (await text('#wordbook-count')) === '显示 36 / 36 条', 'select another wordbook by id');
    assert.deepEqual(await evaluate('bookRequests'), ['catalog', 'open', 'open']);
    const { root: sampleRoot } = await cdp('DOM.getDocument');
    const { nodeId: sampleInput } = await cdp('DOM.querySelector', { nodeId: sampleRoot.nodeId, selector: '#import-wordbook' });
    await cdp('DOM.setFileInputFiles', { nodeId: sampleInput, files: [resolve('词本样例.json')] });
    await until(async () => (await text('#wordbook-status')).includes('已导入草稿'), 'shipped sample imported');
    await click('#save-wordbook');
    await until(async () => (await text('#wordbook-status')) === '整本已保存。', 'shipped sample saved');
    await click('#new-wordbook');
    await set('#wordbook-name', '验收词本');
    await set('#wordbook-entry [name=answer]', '纸风车');
    await set('#wordbook-entry [name=aliases]', '风车');
    await set('#wordbook-entry [name=hint]', '会在风里转动');
    await set('#wordbook-entry [name=category]', '手工玩具');
    await click('#close-wordbooks');
    await click('#open-wordbooks');
    await until(() => evaluate("document.querySelector('#wordbooks-dialog').open"), 'reopen unsaved wordbook');
    assert.equal(await evaluate("document.querySelector('#wordbook-entry [name=answer]').value"), '纸风车');
    await evaluate(`(() => {
      const original = confirm;
      globalThis.confirm = () => false;
      const picker = document.querySelector('#wordbook-pick');
      picker.value = 'odd-relay';
      picker.dispatchEvent(new Event('change'));
      globalThis.confirm = original;
    })()`);
    assert.equal(await evaluate("document.querySelector('#wordbook-pick').value"), '');
    assert.equal(await evaluate("document.querySelector('#wordbook-entry [name=answer]').value"), '纸风车');
    await click('#save-wordbook');
    await until(async () => (await text('#wordbook-status')) === '整本已保存。', 'created wordbook');
    const bookId = await evaluate(`document.querySelector('#wordbook-pick').value`);
    assert.equal(await evaluate(`Array.from(document.querySelector('#theme').options).find(option => option.value === ${JSON.stringify(bookId)}).parentElement.label`), '自建词本');
    assert.ok(bookId);
    await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
    await click('#export-wordbook');
    const exported = join(profile, '验收词本.json');
    const data = await until(() => readFile(exported, 'utf8').then(JSON.parse).catch(() => null), 'exported JSON');
    assert.equal(data.entries[0].answer, '纸风车');
    assert.deepEqual(data.entries[0].aliases, ['风车']);
    assert.equal(data.entries[0].category, '手工玩具');
    await evaluate(`(() => {
      const search = document.querySelector('#wordbook-filter');
      search.value = '手工 转动';
      search.dispatchEvent(new Event('input'));
    })()`);
    assert.equal(await text('#wordbook-count'), '显示 1 / 1 条');
    await evaluate(`(() => {
      const search = document.querySelector('#wordbook-filter');
      search.value = '没有这个词';
      search.dispatchEvent(new Event('input'));
    })()`);
    assert.equal(await text('#wordbook-count'), '显示 0 / 1 条');
    const { root } = await cdp('DOM.getDocument');
    const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '#import-wordbook' });
    await cdp('DOM.setFileInputFiles', { nodeId, files: [exported] });
    await until(async () => (await text('#wordbook-status')).includes('已导入草稿'), 'wordbook imported');
    await set('#wordbook-name', '导入副本');
    await click('#save-wordbook');
    await until(async () => (await text('#wordbook-status')) === '整本已保存。', 'imported copy saved');
    const saved = (await openWordbooks(profile)).list();
    assert.equal(saved.books.find(book => book.name === '导入副本').entries[0].hint, '会在风里转动');
    await click('#close-wordbooks');

    const guest = await connect('词本验收');
    await set('#theme', bookId);
    await set('#rotations', '1');
    const human = await nextOnPage();
    assert.equal(human.round.prompt, '纸风车');
    assert.equal(human.round.category, '手工玩具');
    await drawOnPage();
    await until(() => enabled('#complete-drawing'), 'seal custom word');
    await click('#complete-drawing');
    const picture = await getPicture(guest);
    assert.equal((await guess(guest, picture, '风车')).state, 'correct');
    await until(async () => (await api('status')).round.state === 'finished', 'edited match first round');

    await click('#open-wordbooks');
    await until(() => evaluate(`document.querySelector('#wordbooks-dialog').open`), 'reopen editor during match');
    await evaluate(`(() => { const list = document.querySelector('#wordbook-entries'); list.value = '0'; list.dispatchEvent(new Event('change')); })()`);
    await click('#delete-word');
    await set('#wordbook-entry [name=answer]', '新题目');
    await click('#wordbook-entry [type=submit]');
    await click('#save-wordbook');
    await until(async () => (await text('#wordbook-status')) === '整本已保存。', 'updated wordbook during match');
    await click('#close-wordbooks');
    await nextOnPage();
    assert.equal((await guest.wait()).prompt, '纸风车');
    await skipOnPage();
    assert.equal((await nextOnPage()).round.prompt, '新题目');

    const path = join(profile, 'wordbooks.json');
    const external = await api('wordbooks');
    const editedBook = external.books.find(book => book.id === bookId);
    editedBook.entries[0].answer = '先改磁盘';
    await writeFile(path, '\uFEFF' + JSON.stringify(external));
    const staleSave = await fetch(base + '/api/room/wordbooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostToken, operation: 'save', id: bookId,
        revision: external.revision, book: { name: '旧草稿', entries: [{ answer: '旧题' }] } }),
    });
    assert.equal(staleSave.status, 409);
    assert.match(await readFile(path, 'utf8'), /先改磁盘/u);
    editedBook.entries[0].answer = '磁盘里的新词';
    await writeFile(path, '\uFEFF' + JSON.stringify(external));
    await evaluate("document.querySelector('#room-tools').open = true");
    await click('#reload-wordbooks');
    await until(async () => (await text('#local-wordbooks-status')).includes('已重读词库'), 'external JSON reloaded');
    assert.equal((await api('status')).round.prompt, '新题目');
    const afterReload = await api('wordbooks');
    assert.equal(afterReload.books.find(book => book.id === bookId).entries[0].answer, '磁盘里的新词');
    assert.ok(afterReload.revision > external.revision);
    await writeFile(path, '{invalid');
    await click('#reload-wordbooks');
    await until(async () => (await text('#local-wordbooks-status')).includes('无法重读'), 'malformed file displayed');
    assert.deepEqual(await api('wordbooks'), afterReload);
    assert.equal(await readFile(path, 'utf8'), '{invalid');
    await writeFile(path, JSON.stringify(afterReload));
    await evaluate("document.querySelector('#room-tools').open = false");
    await skipOnPage();
    await nextOnPage();
    assert.equal((await guest.wait()).prompt, '新题目');
    await skipOnPage();
    assert.equal((await nextOnPage()).round.prompt, '磁盘里的新词');
    console.log('Browser wordbooks: import/export, aliases, external JSON reload, conflict protection and frozen match pools passed.');
  }
  if (only === '--legacy-agent') {
    const script = resolve('dist/Doodle-Windows-Agent-Final/app/doodle-agent.mjs');
    const run = promisify(execFile);
    const legacy = async (...args) => JSON.parse((await run(process.execPath, [script, base, ...args], { cwd: profile })).stdout);
    const { playerId } = await legacy('join', code, '旧版客户端', 'CLI');
    assert.ok(playerId);
    await set('#round-duration', '25');
    await set('#rotations', '1');
    const guessing = legacy('wait', playerId, '0:0');
    const opened = await nextOnPage();
    await drawOnPage();
    await until(() => enabled('#send-first-frame'), 'legacy receives an early frame');
    await click('#send-first-frame');
    const guessedPicture = await guessing;
    assert.equal(guessedPicture.state, 'drawing');
    const png = await readFile(guessedPicture.imagePaths[0]);
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    const { taskId, frameId, roundId, nextAttempt: attempt } = guessedPicture;
    assert.equal((await legacy('call', 'submit_room_guess', JSON.stringify({
      playerId, taskId, frameId, roundId, attempt, guess: opened.round.prompt,
    }))).state, 'correct');
    await until(async () => (await api('status')).round.state === 'finished', 'legacy guess settles round');
    await nextOnPage();
    const drawing = await legacy('wait', playerId, '0:0');
    assert.equal(drawing.state, 'draw');
    const submitBatch = (batch, strokes) => legacy('call', 'submit_room_strokes', JSON.stringify({
      playerId, roundId: drawing.roundId, taskId: drawing.taskId, batch, strokes,
    }));
    assert.equal((await submitBatch(1, stroke)).state, 'accepted');
    assert.equal((await legacy('wait', playerId)).nextBatch, 2);
    assert.equal((await submitBatch(2, [[[260, 245], [420, 255]]])).state, 'accepted');
    await until(() => enabled('#submit-human-guess'), 'browser can guess legacy default strokes');
    await set('#human-guess', drawing.prompt);
    await click('#submit-human-guess');
    await until(async () => (await api('status')).match.state === 'finished', 'legacy advances two rounds to match end');
    assert.equal((await legacy('view', playerId)).state, 'finished');
    await api('comment', { text: '感谢旧版客户端一起玩' });
    await api('close');
    const closed = await legacy('wait', playerId, '0:0');
    assert.equal(closed.state, 'ended');
    assert.equal(closed.chat.at(-1).text, '感谢旧版客户端一起玩');
    console.log('Previously packaged Agent script: existing invitation, current PNG, guesses, plain coordinates and post-close chat passed.');
  }
  if (only === '--agent-script') {
    const work = join(profile, 'agent-client');
    await mkdir(work);
    const file = 'doodle-agent.mjs';
    const link = await evaluate(`document.querySelector('a[download]').href`);
    assert.equal(link, base + '/' + file);
    const download = await fetch(link);
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition'), /^attachment/);
    await writeFile(join(work, file), Buffer.from(await download.arrayBuffer()));
    const run = promisify(execFile);
    const cli = async (...args) => JSON.parse((await run(process.execPath, [file, base, ...args], { cwd: work })).stdout);
    await assert.rejects(cli('join', 'invalid', '测试'), { code: 1 });
    assert.ok((await cli('tools')).tools.some(tool => tool.name === 'submit_room_guess'));
    const { playerId } = await cli('join', code, '脚本画手', 'Antigravity', 'Gemini Test');
    await until(() => evaluate(`Boolean(document.querySelector('[data-model-family="gemini"]'))`), 'self-declared avatar');
    const firstTask = cli('wait', playerId);
    assert.equal(await Promise.race([firstTask.then(() => 'returned'), delay(21_000, 'waiting')]), 'waiting');
    const { round } = await nextOnPage();
    await until(async () => (await text('#prompt')) === round.prompt, 'script test browser prompt');
    await drawOnPage();
    await until(() => enabled('#complete-drawing'), 'host can seal for script');
    await click('#complete-drawing');
    const task = await firstTask;
    assert.equal(task.state, 'drawing');
    assert.equal(task.final, true);
    assert.equal(task.roundId, round.roundId);
    assert.equal(task.imagePaths.length, 1);
    assert.equal(dirname(task.imagePaths[0]), join(work, '.doodle-frames'));
    assert.equal((await readFile(task.imagePaths[0])).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    const { action } = task;
    assert.deepEqual([action.tool, action.inputField, task.role], ['submit_room_guess', 'guess', 'guesser']);
    const guessInput = { ...action.arguments, [action.inputField]: round.prompt };
    const stale = await cli('call', action.tool, JSON.stringify({ ...guessInput, taskId: randomUUID() }));
    assert.equal(stale.state, 'stale');
    assert.match(stale.instructions, /wait_for_room_task/);
    await writeFile(join(work, 'guess.json'), JSON.stringify(guessInput));
    const help = (await run(process.execPath, [file, '--help'], { cwd: work })).stdout;
    assert.match(help, /call submit_room_guess '@guess\.json'/u);
    const { stdout } = await run('powershell.exe', [
      '-NoProfile', '-Command', "& $env:DOODLE_TEST_NODE doodle-agent.mjs $env:DOODLE_TEST_URL call submit_room_guess '@guess.json'",
    ], { cwd: work, env: { ...process.env, DOODLE_TEST_NODE: process.execPath, DOODLE_TEST_URL: base } });
    const guessed = JSON.parse(stdout);
    assert.equal(guessed.state, 'correct');
    assert.equal(guessed.points, 3);
    await writeFile(join(work, 'guess-task.json'), '\uFEFF' + JSON.stringify(task));
    const repeat = await cli('submit', '@guess-task.json', round.prompt, '--attempt', '1');
    assert.equal(repeat.state, 'received');
    assert.equal((await cli('view', playerId)).round.result.answer, round.prompt);

    const brief = await cli('wait', playerId);
    assert.equal(brief.brief.answer, round.prompt);
    const nextTask = cli('wait', playerId);
    await nextOnPage();
    const draw = await nextTask;
    assert.equal(draw.state, 'draw');
    const compactDraw = await cli('wait', playerId, '--compact');
    assert.deepEqual(compactDraw.action, draw.action);
    assert.equal(compactDraw.prompt, draw.prompt);
    assert.equal(compactDraw.deadline, draw.deadline);
    assert.match(compactDraw.instructions, /用 action 提交/u);
    const bytes = reply => Buffer.byteLength(JSON.stringify(reply));
    assert.ok(bytes(compactDraw) < bytes(draw));
    console.log('Drawing task CLI bytes: ' + bytes(compactDraw) + ' versus full ' + bytes(draw));
    const sendPreview = (task, strokes, includePreview = true) => cli('call', task.action.tool, JSON.stringify({
      ...task.action.arguments, [task.action.inputField]: strokes, includePreview,
    }));
    await writeFile(join(work, 'draw-task.json'), JSON.stringify(compactDraw));
    await writeFile(join(work, 'strokes.json'), JSON.stringify(stroke));
    const previewNextBatch = () => cli('preview', '@draw-task.json', '@strokes.json');
    const [attemptPreview, concurrentPreview] = await Promise.all([previewNextBatch(), previewNextBatch()]);
    assert.equal(attemptPreview.state, 'preview');
    assert.deepEqual(attemptPreview.imagePaths, concurrentPreview.imagePaths);
    assert.equal((await readFile(attemptPreview.imagePaths[0])).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal((await api('status')).round.batchCount, 0);
    assert.equal((await cli('view', playerId)).round.state, 'preparing');
    const firstPreview = await cli('submit', '@draw-task.json', '@strokes.json', '--preview');
    assert.deepEqual([firstPreview.state, firstPreview.batch, firstPreview.batchStrokes, firstPreview.usedStrokes], ['accepted', 1, 1, 1]);
    const secondTask = await cli('wait', playerId);
    assert.equal(secondTask.action.arguments.batch, 2);
    const secondPreview = await sendPreview(secondTask, [[[250, 250], [450, 350]]]);
    assert.deepEqual([secondPreview.state, secondPreview.batch, secondPreview.usedStrokes], ['accepted', 2, 2]);
    const outline = await readFile(firstPreview.imagePaths[0]);
    const cumulative = await readFile(secondPreview.imagePaths[0]);
    assert.equal(outline.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(attemptPreview.imagePaths[0], firstPreview.imagePaths[0]);
    assert.deepEqual(await readFile(attemptPreview.imagePaths[0]), outline);
    assert.notDeepEqual(outline, cumulative);
    assert.equal((await api('status')).round.frameCount, 2);
    const retry = await sendPreview(draw, [[[70, 30], [80, 60]]]);
    assert.equal(retry.state, 'received');
    assert.deepEqual(await readFile(retry.imagePaths[0]), outline);
    const lightRetry = await sendPreview(draw, stroke, false);
    assert.equal(lightRetry.state, 'received');
    assert.equal(lightRetry.imagePaths, undefined);
    await until(() => enabled('#submit-human-guess'), 'browser can guess script drawing');
    await set('#human-guess', draw.prompt);
    await click('#submit-human-guess');
    await until(async () => (await api('status')).round.state === 'finished', 'script drawing settled');
    assert.equal((await cli('view', playerId)).leaderboard.find(player => player.name === '脚本画手').points, 6);
    assert.equal((await cli('wait', playerId)).brief.answer, draw.prompt);
    const replay = await cli('replay', playerId, draw.roundId);
    assert.equal(replay.answer, draw.prompt);
    assert.ok(replay.imagePaths.length);
    await api('comment', { text: '这局可以聊聊' });
    const openingComment = (await cli('view', playerId)).comments.at(-1);
    const comment = ['say', playerId, '我也想聊聊这张画', '--reply', openingComment.id, '--replay', draw.roundId, '--id', randomUUID()];
    const said = await cli(...comment);
    assert.equal(said.state, 'accepted');
    assert.deepEqual(await cli(...comment), { ...said, state: 'received' });
    const onBoard = (await api('status')).comments.at(-1);
    assert.equal(onBoard.replyTo, openingComment.id);
    assert.equal(onBoard.replay.roundId, draw.roundId);
    assert.equal(onBoard.id, said.id);
    const readThrough = (await cli('view', playerId, '0:0')).chatCursor;
    assert.ok(readThrough);
    let waitAttempts = 0;
    const flaky = createServer(async (request, response) => {
      waitAttempts++;
      if (waitAttempts === 1) {
        response.writeHead(503, { 'Content-Type': 'text/plain' });
        return response.end('temporary outage');
      }
      if (waitAttempts === 2) {
        request.socket.destroy();
        return;
      }
      try {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const upstream = await fetch(base + '/mcp', {
          method: 'POST', body: Buffer.concat(chunks), signal: AbortSignal.timeout(30_000),
          headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        });
        response.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('Content-Type') ?? 'application/json' });
        response.end(Buffer.from(await upstream.arrayBuffer()));
      } catch {
        response.writeHead(502);
        response.end();
      }
    }).listen(0, '127.0.0.1');
    await once(flaky, 'listening');
    let lastReply;
    try {
      const proxy = 'http://127.0.0.1:' + flaky.address().port;
      const closing = run(process.execPath, [file, proxy, 'wait', playerId, readThrough], { cwd: work });
      void closing.catch(() => {});
      await until(() => waitAttempts >= 3, 'downloaded agent retries two transient failures');
      await api('comment', { text: '下次再玩' });
      await api('close');
      const { stdout, stderr } = await closing;
      assert.match(stderr, /原席位重连/u);
      assert.equal(waitAttempts, 3);
      lastReply = JSON.parse(stdout);
    } finally {
      flaky.closeAllConnections();
      await new Promise(resolve => flaky.close(resolve));
    }
    assert.equal(lastReply.chat.at(-1).text, '下次再玩');
    const ended = await cli('wait', playerId, lastReply.chatCursor);
    assert.equal(ended.state, 'ended');
    assert.equal(ended.chat, undefined);
    assert.equal((await cli('view', playerId, '0:0')).comments.at(-1).text, '下次再玩');
    console.log('Downloaded standalone script: join, continuous wait, PNG, guess, drawing, leaderboard and room close passed.');
  }
  if (only === '--reconnect') {
    const opened = await nextOnPage();
    await evaluate(`(() => {
      const original = fetch;
      let intercepted = false;
      globalThis.fetch = (url, options) => {
        if (!intercepted && url === '/api/room/status') {
          intercepted = true;
          return new Promise((_, reject) => options.signal.addEventListener('abort',
            () => reject(options.signal.reason), { once: true }));
        }
        return original(url, options);
      };
    })()`);
    await until(async () => (await text('#room-status')).includes('正在重试'), 'hung room request times out', 8_000);
    await until(async () => !(await text('#room-status')).includes('正在重试'), 'room polling reconnects');
    assert.equal((await api('status')).round.roundId, opened.round.roundId);
    assert.equal(await evaluate(`document.querySelector('#room-code').value`), code);
    await api('close');
    await Promise.all(firstWait.values());
    console.log('Browser detects a hung room status request and reconnects to the same round.');
  }
  if (only === '--turn-alerts') {
    await evaluate(`(() => {
      globalThis.notesPlayed = 0;
      globalThis.AudioContext = class {
        state = 'running';
        currentTime = 0;
        destination = {};
        createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
        createOscillator() { return { frequency: { value: 0 }, connect() {}, start() { globalThis.notesPlayed++; }, stop() {} }; }
      };
    })()`);
    await nextOnPage();
    assert.equal(await evaluate("document.querySelector('#turn-sounds').checked"), false);
    assert.equal(await evaluate('notesPlayed'), 0);
    await evaluate("document.querySelector('#room-tools').open = true");
    await click('#turn-sounds');
    await until(() => evaluate('notesPlayed === 2'), 'two notes cue the host draw');
    await skipOnPage();
    await nextOnPage();
    assert.equal(await evaluate('notesPlayed'), 2);
    const artist = await getTask(a);
    assert.equal(artist.state, 'draw');
    assert.equal((await batch(a, artist, 1)).state, 'accepted');
    await until(() => evaluate('notesPlayed === 4'), 'host is alerted once the guessing canvas arrives');
    await delay(320);
    assert.equal(await evaluate('notesPlayed'), 4);
    await evaluate("document.querySelector('#room-tools').open = true");
    await click('#turn-sounds');
    assert.equal(await evaluate("localStorage.getItem('doodle.turnSounds')"), 'off');
    await api('close');
    await Promise.all(firstWait.values());
    console.log('Optional browser cues occur once for the human drawing or guessing task.');
  }
  if (only === '--custom-presets') {
    const openManager = () => evaluate("document.querySelector('#room-tools').open = document.querySelector('#custom-presets').open = true");
    const pick = async name => {
      await set('#game-preset', 'saved:' + name);
      await evaluate("document.querySelector('#game-preset').dispatchEvent(new Event('change'))");
    };
    const values = () => evaluate("['#game-mode', '#theme', '#round-duration', '#rotations'].map(id => document.querySelector(id).value)");
    const save = async name => {
      await set('#custom-preset-name', name);
      await click('#save-custom-preset');
      await until(async () => (await text('#custom-preset-status')).includes('已保存'), 'custom preset saved');
    };
    await openManager();
    await set('#theme', 'food');
    await set('#round-duration', '31');
    await set('#rotations', '1');
    await save('快速美食');
    await set('#theme', 'professions');
    await set('#round-duration', '84');
    await save('慢慢画职业');
    await pick('快速美食');
    assert.deepEqual(await values(), ['classic', 'food', '31', '1']);
    await cdp('Page.reload');
    await until(() => evaluate("document.querySelector('#custom-preset-options').children.length === 2 && Boolean(status?.players.length)"), 'presets survive browser reload');
    await openManager();
    await pick('慢慢画职业');
    assert.deepEqual(await values(), ['classic', 'professions', '84', '1']);
    await set('#custom-preset-name', '快速美食');
    await click('#save-custom-preset');
    assert.match(await text('#custom-preset-status'), /同名设置已存在/u);
    await pick('快速美食');
    const { match, round } = await nextOnPage();
    assert.equal(match.theme, 'food');
    assert.equal(round.durationSeconds, 31);
    await openManager();
    assert.equal(await enabled('#save-custom-preset'), false);
    assert.equal(await enabled('#delete-custom-preset'), false);
    await skipOnPage();
    for (let index = 0; index < 2; index++) {
      await nextOnPage();
      await skipOnPage();
    }
    await until(() => enabled('#game-preset'), 'finished match unlocks custom setup');
    await openManager();
    await pick('慢慢画职业');
    await click('#delete-custom-preset');
    assert.match(await text('#custom-preset-status'), /已删除/u);
    assert.equal(await evaluate("document.querySelector('#custom-preset-options').children.length"), 1);
    await api('close');
    await Promise.all(firstWait.values());
    console.log('Saved setups coexist, persist on reload, apply to a real match and unlock safely at settlement.');
  }

  if (only === '--mode-settings') {
    const selectMode = mode => evaluate(`(() => {
      const picker = document.querySelector('#game-mode');
      picker.value = ${JSON.stringify(mode)};
      picker.dispatchEvent(new Event('change'));
    })()`);
    const current = () => evaluate(`['#game-mode', '#theme', '#round-duration', '#guess-seconds', '#rotations']
      .map(selector => document.querySelector(selector).value)`);
    await set('#round-duration', '27');
    await set('#guess-seconds', '35');
    await set('#theme', 'food');
    await set('#rotations', '1');
    for (let index = 0; index < 3; index++) {
      await nextOnPage();
      await skipOnPage();
    }
    await until(() => evaluate("!document.querySelector('#game-mode').disabled"), 'classic finishes before switching settings');
    await selectMode('relay');
    await set('#round-duration', '31');
    await set('#theme', 'actions');
    await nextOnPage();
    for (let step = 2; step <= 5; step++) {
      const { round } = await api('status');
      assert.equal(round.step, step);
      const [aTask, bTask] = await Promise.all([a.wait(), b.wait()]);
      const payload = step % 2 === 0 ? { strokes: stroke } : { text: '动作接龙' };
      assert.equal((await a.send('submit_room_activity', aTask, payload)).state, 'accepted');
      assert.equal((await b.send('submit_room_activity', bTask, payload)).state, 'accepted');
      assert.equal((await api('activity', { roundId: round.roundId, taskId: round.task.taskId, ...payload })).state, 'accepted');
    }
    await until(() => evaluate("!document.querySelector('#game-mode').disabled"), 'relay finishes before switching settings');
    await selectMode('classic');
    assert.deepEqual(await current(), ['classic', 'food', '27', '35', '1']);
    await cdp('Page.reload');
    await until(() => evaluate("typeof room !== 'undefined' && document.querySelector('#next').textContent === '再来一场'"), 'same room opens again');
    assert.equal((await current())[0], 'relay');
    assert.equal((await current())[1], 'actions');
    assert.equal((await current())[2], '31');
    await selectMode('classic');
    assert.deepEqual(await current(), ['classic', 'food', '27', '35', '1']);
    await api('close');
    await Promise.all(firstWait.values());
    console.log('Browser remembers source settings for classic and relay across matches and reload.');
  }
  if (['--actions', '--professions', '--seasons', '--partners', '--small-things'].includes(only)) {
    const theme = only.slice(2);
    const { books } = await api('wordbooks');
    const book = books.find(book => book.id === theme);
    const entries = book.entries;
    await set('#game-preset', theme);
    await evaluate(`document.querySelector('#game-preset').dispatchEvent(new Event('change'))`);
    const seconds = theme === 'small-things' ? 45 : theme === 'actions' ? 60 : 75;
    await until(async () => (await text('#lobby-status')).includes('经典 · ' + book.name + ' · ' + seconds + ' 秒'), 'themed preset in lobby');
    const { round, match } = await nextOnPage();
    assert.equal(match.theme, theme);
    const entry = entries.find(word => word.answer === round.prompt);
    assert.ok(entry && entry.category === round.category);
    await drawOnPage();
    await until(() => enabled('#complete-drawing'), 'action round can be sealed');
    await click('#complete-drawing');
    const [imageA, imageB] = await Promise.all([getPicture(a), getPicture(b)]);
    assert.equal((await guess(a, imageA, '不相干的猜词')).state, 'wrong');
    const second = await guess(a, imageA, '又一个猜词', 2);
    assert.equal(second.answerLength, theme === 'small-things' ? undefined : [...entry.answer].length);
    assert.equal((await guess(a, imageA, entry.aliases[0] ?? entry.answer, 3)).state, 'correct');
    assert.equal((await guess(b, imageB, entry.answer)).state, 'correct');
    await until(async () => (await api('status')).round.result?.answer === entry.answer, 'action round settles');
    await api('close');
    console.log('Browser and independent MCP clients: themed preset, topic, clue policy and answer aliases passed.');
  }
  if (only === '--presets') {
    await click('#next-settings');
    await set('#game-preset', 'undercover');
    await evaluate(`document.querySelector('#game-preset').dispatchEvent(new Event('change'))`);
    await until(async () => (await text('#lobby-status')).includes('至少需要 4 人'), 'undercover minimum in lobby');
    assert.equal(await enabled('#next'), false);
    assert.match(await text('#hint'), /邀请 Agent/u);
    assert.match(await text('#feedback'), /还需邀请 1 位/u);
    assert.equal(await evaluate("document.querySelector('#game-preset').selectedOptions[0].textContent"), '卧底画家 · 3 局');
    await set('#game-preset', 'scenes');
    await evaluate(`document.querySelector('#game-preset').dispatchEvent(new Event('change'))`);
    await until(async () => (await text('#lobby-status')).includes('经典 · 场景挑战 · 90 秒'), 'lobby shows selected preset');
    assert.equal(await evaluate("document.querySelector('#game-preset').selectedOptions[0].textContent"), '经典场景 · 1 大轮');
    assert.equal(await evaluate("document.querySelector('#rotations').valueAsNumber"), 1);
    await set('#round-duration', '75');
    await evaluate("document.querySelector('#round-duration').dispatchEvent(new Event('change', { bubbles: true }))");
    assert.equal(await evaluate("document.querySelector('#game-preset').value"), '');
    await set('#game-preset', 'scenes');
    await evaluate("document.querySelector('#game-preset').dispatchEvent(new Event('change'))");
    const start = await nextOnPage();
    assert.equal(start.match.mode, 'classic');
    assert.equal(start.match.theme, 'scenes');
    assert.equal(start.round.durationSeconds, 90);
    assert.equal(start.match.guessSeconds, 60);
    await until(() => enabled('#change-prompt'), 'host can replace a difficult prompt before ink');
    await click('#change-prompt');
    await until(async () => !(await enabled('#change-prompt')) && (await text('#prompt')) !== start.round.prompt, 'single question replacement');
    const newQuestion = (await api('status')).round;
    assert.equal(newQuestion.roundId, start.round.roundId);
    assert.equal(newQuestion.prepareDeadline, start.round.prepareDeadline);
    assert.equal(newQuestion.canChangeQuestion, false);
    await drawOnPage();
    await until(() => enabled('#complete-drawing'), 'replacement question ready to draw');
    await until(() => evaluate(`document.querySelector('#game-preset').disabled`), 'in-progress presets locked');
    assert.equal(await evaluate("document.querySelector('#game-preset').value"), 'scenes');
    await api('close');
    await Promise.all(firstWait.values());
    await cdp('Page.reload');
    await until(() => evaluate(`typeof room !== 'undefined' && !document.querySelector('#create-room').disabled`), 'new room after closing');
    assert.equal(await evaluate(`document.querySelector('#round-duration').valueAsNumber`), 90);
    assert.equal(await evaluate(`document.querySelector('#theme').value`), 'scenes');
    console.log('Browser starts the scene preset, locks presets during play and remembers the last setup.');
  }
  if (only === '--ink-draft') {
    await set('#round-duration', '60');
    const start = await nextOnPage();
    await until(() => enabled('#brushes [data-ink=accent]'), 'paint controls');
    await click('#brushes [data-ink=accent]');
    await click('#brushes [data-width=bold]');
    await evaluate(`(() => {
      PointerEvent.prototype.getCoalescedEvents = function () {
        return [{ clientX: this.clientX - 35, clientY: this.clientY - 10 }, this];
      };
      const setItem = Storage.prototype.setItem;
      globalThis.inkWrites = 0;
      Storage.prototype.setItem = function (key, value) {
        if (this === sessionStorage && key === 'doodle.inkDraft') inkWrites++;
        return setItem.call(this, key, value);
      };
    })()`);
    await drawOnPage();
    await drawOnPage(40);
    await until(() => evaluate('strokes.length === 2'), 'two host strokes');
    assert.ok(await evaluate('strokes.every(stroke => stroke.points.length >= 3)'));
    assert.ok(await evaluate('inkWrites <= 1'));
    await until(() => evaluate("JSON.parse(sessionStorage.getItem('doodle.inkDraft'))?.strokes.length === 2"), 'coalesced draft contains both strokes');
    const { deadline } = (await api('status')).round;
    await cdp('Page.reload');
    await until(() => evaluate(`typeof strokes !== 'undefined' && strokes.length === 2 && !document.querySelector('#complete-drawing').hidden`), 'ink reloaded from tab storage');
    assert.deepEqual(await evaluate('strokes.map(({ color, width }) => [color, width])'), [['accent', 13], ['accent', 13]]);
    assert.equal((await api('status')).round.deadline, deadline);
    await click('#undo');
    await evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide'))");
    assert.equal(await evaluate("JSON.parse(sessionStorage.getItem('doodle.inkDraft'))?.strokes.length"), 1);
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true }))`);
    assert.equal(await evaluate('strokes.length'), 2);
    await click('#clear');
    assert.equal(await evaluate('strokes.length'), 0);
    assert.equal(await enabled('#undo'), true);
    await click('#undo');
    assert.deepEqual(await evaluate('strokes.map(({ color, width }) => [color, width])'), [['accent', 13], ['accent', 13]]);
    await click('#redo');
    assert.equal(await evaluate('strokes.length'), 0);
    await click('#undo');
    await drawOnPage(90);
    assert.equal(await evaluate('strokes.length'), 3);
    assert.equal(await enabled('#redo'), false);
    await skipOnPage();
    await until(() => evaluate(`sessionStorage.getItem('doodle.inkDraft') === null`), 'settled draft cleared');
    assert.equal((await api('status')).round.roundId, start.round.roundId);
    await api('close');
    await Promise.all(firstWait.values());
    console.log('Browser restores host ink, stroke styles and existing countdown after reload.');
  }
  if (only === '--agent-frames') {
    await evaluate(`(() => {
      const originalFetch = fetch;
      globalThis.fetch = (url, options) => {
        if (url === '/api/room/frame') throw new Error('Host frame uploads disabled for this check');
        return originalFetch(url, options);
      };
    })()`);
    await set('#theme', 'scenes');
    await set('#round-duration', '30');
    await set('#rotations', '1');
    const opening = await nextOnPage();
    assert.match(opening.round.category, /场景$/u);
    await skipOnPage();
    const { round } = await nextOnPage();
    const painter = await getTask(a);
    assert.equal(painter.state, 'draw');
    const firstPicture = getTask(b);
    assert.equal((await batch(a, painter, 1)).state, 'accepted');
    const outline = await firstPicture;
    assert.equal(outline.state, 'drawing');
    await until(() => evaluate('strokes.length === 1'), 'browser shows the full outline batch');
    assert.equal((await b.replay({ roundId: round.roundId })).isError, true);
    assert.equal((await b.post({ text: '未结算画作', replayRoundId: round.roundId })).state, 'stale_replay');
    await b.wait(true); // Acknowledge the skipped previous round before the new-frame wait.
    const waitingForNew = b.wait(true, undefined, outline.frameId);
    assert.equal(await Promise.race([waitingForNew.then(() => 'duplicate'), delay(250, 'waiting')]), 'waiting');
    assert.equal(painter.brush.colors.accent, '#b34a35');
    const detail = [{ points: [[450, 300], [650, 500]], color: 'accent', width: painter.brush.widths.bold }];
    assert.equal((await a.send('submit_room_strokes', painter, { batch: 2, strokes: detail })).state, 'accepted');
    const cumulative = await waitingForNew;
    assert.equal(cumulative.state, 'drawing');
    assert.equal(cumulative.roundId, round.roundId);
    assert.notEqual(cumulative.frameId, outline.frameId);
    assert.notEqual(cumulative.image.data, outline.image.data);
    assert.equal(cumulative.nextAttempt, 1);
    assert.equal((await a.send('submit_room_strokes', painter, { batch: 2, strokes: detail })).state, 'received');
    assert.equal((await api('status')).round.frameCount, 2);
    await until(() => evaluate('strokes.length === 2'), 'browser shows both drawing batches');
    assert.deepEqual(await evaluate('Array.from(ctx.getImageData(550, 400, 1, 1).data)'), [179, 74, 53, 255]);
    assert.deepEqual(await evaluate(`(async () => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + ${JSON.stringify(cumulative.image.data)};
      await image.decode();
      const copy = document.createElement('canvas');
      copy.width = image.width; copy.height = image.height;
      const pixel = copy.getContext('2d');
      pixel.drawImage(image, 0, 0);
      return [...pixel.getImageData(275, 200, 1, 1).data];
    })()`), [179, 74, 53, 255]);
    assert.equal((await guess(b, outline, '试猜词条')).state, 'wrong');
    assert.equal(await evaluate("document.querySelectorAll('.seat-last-guess').length"), 0);
    assert.ok(!(await api('status')).players.some(seat => seat.lastGuess));
    assert.equal((await guess(b, cumulative, painter.prompt, 2)).state, 'correct');
    for (const [index, wrong] of ['第一次试玩猜词', '第二次试玩猜词'].entries()) {
      await set('#human-guess', wrong);
      await click('#submit-human-guess');
      await until(async () => (await text('#human-guess-label')).includes('还剩 ' + (2 - index) + ' 次'), 'browser guess budget updated');
    }
    assert.ok((await text('#human-guess-label')).includes('标准说法 ' + [...painter.prompt].length + ' 字'));
    await set('#human-guess', painter.prompt);
    await click('#submit-human-guess');
    await until(async () => (await api('status')).round.state === 'finished', 'same round settles');
    await until(() => evaluate("document.querySelectorAll('.seat-last-guess[data-correct]').length === 2"), 'settled guess phrases appear on the score cards');
    assert.ok((await text('#score-rows')).includes(painter.prompt));
    const { brief } = await b.wait(true);
    assert.deepEqual(brief.scores.filter(row => row.isYou).map(row => [row.name, row.role]), [['乙', 'guesser']]);
    assert.equal(brief.pointsBreakdown.find(row => row.isYou).name, '乙');
    assert.ok(!JSON.stringify(brief).includes(a.playerId));
    assert.equal(brief.classicReplayId, round.roundId);
    const recap = await b.replay({ roundId: round.roundId });
    assert.deepEqual(recap.structuredContent.scoring, { artistPoints: 2, guesserPoints: 3, guesserCount: 2 });
    assert.equal(recap.content.find(entry => entry.type === 'image').data, cumulative.image.data);
    const openingReplay = await b.replay({ roundId: round.roundId, classicFrame: 'first' });
    assert.equal(openingReplay.content.find(entry => entry.type === 'image').data, outline.image.data);
    assert.deepEqual(recap.structuredContent.guessers.find(row => row.isYou).attempts.map(entry => entry.frameNumber), [1, 2]);
    assert.deepEqual(recap.structuredContent.guessers.find(row => row.isYou).attempts.map(entry => entry.text), ['试猜词条', painter.prompt]);
    await click('#open-classic-replay');
    await until(() => evaluate(`document.querySelector('#classic-replay-picture').complete && !document.querySelector('#classic-replay-content').hidden`), 'replay picture opens');
    assert.match(await text('#classic-replay-guesses'), /试猜词条/);
    assert.match(await text('#classic-replay-scoring'), /画手得 2 分.*按 2 位猜手/u);
    await click('#replay-frame-picker [data-replay-frame=first]');
    await until(async () => (await text('#classic-replay-caption')).includes('第一张公开画面'), 'opening frame visible');
    assert.equal(await evaluate(`document.querySelector('#classic-replay-picture').getAttribute('src')`), 'data:image/png;base64,' + outline.image.data);
    await click('#replay-frame-picker [data-replay-frame=last]');
    await until(async () => (await text('#classic-replay-caption')).includes('最后一张公开画面'), 'final frame visible again');
    await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
    await click('#save-replay-picture');
    const savedPicture = await until(() => readFile(join(profile, '你画我猜-第1场-第2局.png')).catch(() => null), 'downloaded replay PNG');
    assert.deepEqual(savedPicture, Buffer.from(cumulative.image.data, 'base64'));
    const exportLoads = () => evaluate("performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('/replay-export.js')).length");
    assert.equal(await exportLoads(), 0);
    await click('#save-replay-report');
    const savedReport = await until(() => readFile(join(profile, '你画我猜-第1场-第2局.html'), 'utf8').catch(() => null), 'offline replay report');
    assert.match(savedReport, /data:image\/png;base64,/u);
    assert.match(savedReport, /试猜词条/u);
    assert.match(savedReport, /画手得 2 分/u);
    assert.doesNotMatch(savedReport, /<script\b/u);
    assert.equal(await exportLoads(), 1);
    if (process.env.DOODLE_CAPTURE_LAYOUT === '1') {
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      await writeFile(resolve('.replay-review.png'), Buffer.from(data, 'base64'));
    }
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate(`document.querySelector('#classic-replay').scrollWidth <= document.querySelector('#classic-replay').clientWidth`), true);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 960, deviceScaleFactor: 1, mobile: false });
    await click('#replay-to-chat');
    await until(() => evaluate(`document.activeElement.id === 'comment-text' && !document.querySelector('#cancel-replay-reference').hidden`), 'replay attaches a chat reference');
    await set('#comment-text', '这局的朱红线画得好');
    await click('#send-comment');
    const sharedClip = await until(async () => (await b.view()).comments.find(message => message.replay?.roundId === round.roundId), 'replay reference reaches Agent');
    assert.equal(sharedClip.text, '这局的朱红线画得好');
    await until(() => enabled('.comment-replay'), 'clickable replay reference');
    await click('.comment-replay');
    await until(async () => (await text('#classic-replay-title')).includes(painter.prompt), 'chat can open linked replay');
    await click('#classic-replay button');
    await nextOnPage();
    await click('#match-log-list button');
    await until(async () => (await text('#classic-replay-title')).includes(painter.prompt), 'history reopens settled round');
    await click('#classic-replay button');
    assert.deepEqual((await a.view()).leaderboard.filter(row => row.isYou).map(row => row.name), ['甲']);
    await skipOnPage();
    await click('#next-settings');
    await set('#game-mode', 'relay');
    await nextOnPage();
    await until(() => enabled('#earlier-replays summary'), 'previous classic replays after switching modes');
    await click('#earlier-replays summary');
    await click('#earlier-replay-list li:nth-child(2) button');
    await until(async () => (await text('#classic-replay-title')).includes(painter.prompt), 'earlier match replay opens');
    await click('#classic-replay [data-replay-round=previous]');
    await until(async () => (await text('#classic-replay-title')).startsWith('第 1 局'), 'open previous classic replay');
    assert.equal(await evaluate("document.querySelector('#classic-replay [data-replay-round=previous]').hidden"), true);
    await click('#classic-replay [data-replay-round=next]');
    await until(async () => (await text('#classic-replay-title')).includes(painter.prompt), 'return to the original classic replay');
    await api('close');
    assert.deepEqual((await b.view()).leaderboard.filter(row => row.isYou).map(row => row.name), ['乙']);
    assert.equal((await b.replay({ roundId: round.roundId })).structuredContent.roundId, round.roundId);
    const otherRoom = await api('create');
    const outsider = await connect('另一房间', true, undefined, { code: otherRoom.code });
    assert.equal((await outsider.replay({ roundId: round.roundId })).isError, true);
    console.log('Browser and MCP: two server-published batches, wait without repeated images, and settled replay passed.');
  }
  if (!only || ['--classic', '--layout'].includes(only)) {
    const desktop = await evaluate(`(() => {
      const board = document.querySelector('#drawing').getBoundingClientRect();
      const standings = document.querySelector('#scoreboard').getBoundingClientRect();
      const comments = document.querySelector('#comment-list').parentElement.getBoundingClientRect();
      const stage = document.querySelector('.board').getBoundingClientRect();
      return { board: board.width, aside: standings.left - board.right,
        commentsBelow: comments.top >= standings.bottom && comments.top < stage.bottom,
        names: [...document.querySelectorAll('.seat-name')].map(seat => seat.textContent) };
    })()`);
    assert.ok(desktop.board > 600 && desktop.aside > 0 && desktop.commentsBelow);
    assert.deepEqual(desktop.names, ['你', '甲', '乙']);
    await evaluate(`(() => {
      document.querySelector('#match-settings-tab').click();
      document.querySelector('#room-tools').open = false;
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('denied'); } }, configurable: true });
    })()`);
    await click('#copy-room-invite');
    await until(() => evaluate(`document.querySelector('#room-tools').open && document.activeElement.id === 'room-invite'`), 'invite selection when clipboard is unavailable');
    await evaluate(`delete navigator.clipboard`);
    assert.equal(await text('#copy-room-invite'), '已选中，请复制');
    assert.equal(await evaluate("document.querySelector('#room-settings-tab').getAttribute('aria-selected')"), 'true');
    if (only === '--layout') await until(async () => (await text('#copy-room-invite')) === '复制邀请', 'copy action label returns');
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    assert.equal(await evaluate("document.querySelector('#room-tools').open"), false);
    assert.equal(await evaluate("document.activeElement === document.querySelector('#room-tools summary')"), true);
    await click('#room-tools summary');
    await evaluate(`document.querySelector('#drawing').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
    assert.equal(await evaluate("document.querySelector('#room-tools').open"), false);
    if (process.env.DOODLE_CAPTURE_LAYOUT === '1') {
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      await writeFile(resolve('.layout-review.png'), Buffer.from(data, 'base64'));
    }
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 768, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate(`document.querySelector('#next').getBoundingClientRect().bottom <= innerHeight
      && document.querySelector('#send-comment').getBoundingClientRect().bottom <= innerHeight`), true);
    if (process.env.DOODLE_CAPTURE_LAYOUT === '1') {
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      await writeFile(resolve('.compact-review.png'), Buffer.from(data, 'base64'));
    }
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth
      && document.querySelector('#scoreboard').getBoundingClientRect().top > document.querySelector('#drawing').getBoundingClientRect().bottom`), true);
    if (process.env.DOODLE_CAPTURE_LAYOUT === '1') {
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      await writeFile(resolve('.mobile-review.png'), Buffer.from(data, 'base64'));
    }
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 960, deviceScaleFactor: 1, mobile: false });
    console.log('Desktop board, standings and lower-right comments passed, along with the mobile layout.');
  }
  if (only === '--layout') {
    await api('close');
    await Promise.all(firstWait.values());
  }
  if (!only || only === '--classic') {
    let previous = null;
    assert.equal(await a.comment(undefined, '大家好'), 'accepted');
    await until(async () => (await text('#comment-list')).includes('大家好'), 'lobby chat appears immediately');
    for (const [index, artist] of ['你', '甲', '乙', '你', '甲', '乙'].entries()) {
      await until(() => enabled('#next'), 'next round button');
      await click('#next');
      const state = await until(async () => {
        const current = await api('status');
        return current.round?.roundId !== previous && current.round && current;
      }, 'round begins');
      const { round, match } = state;
      const { roundId } = round;
      assert.equal(round.artist, artist);
      assert.equal(match.rotation, Math.floor(index / 3) + 1);
      assert.equal(match.turn, index % 3 + 1);
      assert.equal((await api('start', { roundId: previous })).round.roundId, roundId);
      if (index === 0) {
        const messageId = randomUUID();
        assert.equal(await a.comment(roundId, '准备好猜了', messageId), 'accepted');
        assert.equal(await a.comment(roundId, '重复发言', messageId), 'received');
        assert.deepEqual((await b.view()).comments.map(entry => entry.text), ['大家好', '准备好猜了']);
        await until(async () => (await text('#comment-help')).includes('实时公开'), 'browser shows live chat');
        await set('#comment-text', '我还在画');
        await click('#send-comment');
        await until(async () => (await text('#comment-status')).includes('发言已记录'), 'browser confirms live chat');
        assert.deepEqual((await b.view()).comments.map(entry => entry.text), ['大家好', '准备好猜了', '我还在画']);
        await click('#mute-room');
        await until(async () => (await a.view()).commentWindow.muted, 'host mutes all players');
        assert.equal((await api('comment', { text: '禁言时发送' })).state, 'muted');
        assert.equal(await a.comment(roundId, '禁言时发送'), 'muted');
        await click('#mute-room');
        await until(async () => !(await a.view()).commentWindow.muted, 'host restores chat');
        const rejected = await late.join();
        assert.equal(rejected.isError, true);
        assert.match(rejected.content[0].text, /本场已开始/);
      }

      if (artist === '你') {
        await until(async () => (await text('#prompt')) === round.prompt, 'host drawing prompt');
        if (index === 0) {
          await click('#brushes [data-ink=accent]');
          await click('#brushes [data-width=bold]');
        }
        await drawOnPage();
        if (index === 0) assert.deepEqual(await evaluate('strokes.map(({ color, width }) => [color, width])'), [['accent', 13]]);
        if (index === 0) {
          await until(() => enabled('#complete-drawing'), 'host can complete drawing early');
          await click('#complete-drawing');
          await until(async () => (await text('#clock-label')) === '猜词剩余', 'final frame opened guess countdown');
          const final = (await api('status')).round;
          assert.equal(final.state, 'sealing');
          assert.ok(final.guessDeadline - Date.now() > 43_000);
          assert.equal(final.frameCount, 1);
        }
        const [aTask, bTask] = await Promise.all([getPicture(a), getPicture(b)]);
        assert.equal(aTask.state, 'drawing');
        assert.equal(aTask.prompt, undefined);
        assert.equal(aTask.image.mimeType, 'image/png');
        assert.equal(aTask.image.data, bTask.image.data);
        await until(async () => (await text('#question-hint')).includes(aTask.clue), 'browser displays the MCP clue');
        const retriedWrong = await Promise.all([
          guess(a, aTask, '错误', 1),
          guess(a, aTask, '另一份重试', 1),
        ]);
        assert.deepEqual(retriedWrong.map(item => item.state).sort(), ['received', 'wrong']);
        assert.ok(retriedWrong.every(item => item.nextAttempt === 2 && item.canRetryOnSameFrame));
        const scored = await guess(a, aTask, round.prompt, 2);
        assert.equal(scored.state, 'correct');
        assert.equal(scored.points, 2);
        const retriedCorrect = await Promise.all([
          guess(b, bTask, round.prompt),
          guess(b, bTask, round.prompt),
        ]);
        assert.deepEqual(retriedCorrect.map(item => item.state).sort(), ['correct', 'received']);
        assert.ok(retriedCorrect.every(item => item.points === 3));
        assert.equal((await guess(b, bTask, '重复')).state, 'received');
      } else {
        const painter = artist === '甲' ? a : b;
        const other = painter === a ? b : a;
        const task = await getTask(painter);
        assert.equal(task.state, 'draw');
        assert.equal(round.prompt, undefined);
        const duplicateBatches = await Promise.all([batch(painter, task, 1), batch(painter, task, 1)]);
        assert.deepEqual(duplicateBatches.map(item => item.state).sort(), ['accepted', 'received']);
        assert.ok(duplicateBatches.every(item => item.usedStrokes === stroke.length));
        assert.equal((await painter.wait()).nextBatch, 2);
        if (index !== 1) assert.equal((await batch(painter, task, 2)).state, 'accepted');
        const picturePromise = getPicture(other);
        if (index === 1) await until(async () => (await text('#clock-label')) === '猜词剩余', 'human still guesses once Agent drawing is sealed');
        await until(() => enabled('#submit-human-guess'), 'browser guess form');
        await set('#human-guess', task.prompt);
        await click('#submit-human-guess');
        await until(async () => (await api('status')).round.solved.includes('你'), 'human first correct');
        const picture = await picturePromise;
        assert.equal(picture.state, 'drawing');
        assert.equal(picture.image.mimeType, 'image/png');
        assert.equal((await guess(other, picture, task.prompt)).state, 'correct');
        if (index === 1) assert.equal((await batch(painter, task, 2)).state, 'stale');
      }
      const settled = await api('status');
      assert.deepEqual(settled.round.result.scores.map(score => score.points), artist === '你' ? [3, 2, 3] : [3, 3, 3]);
      assert.equal(settled.match.completed, index + 1);
      assert.deepEqual((await a.view()).leaderboard.map(({ name, points }) => [name, points]).sort(),
        settled.players.map(({ name, points }) => [name, points]).sort());
      await until(async () => (await evaluate(`document.querySelectorAll('#match-log-list li').length`)) === index + 1, 'round added to the match log');
      if (index === 0) {
        const brief = (await a.wait(true)).brief;
        assert.deepEqual(brief.pointsBreakdown.map(row => row.pointsAwarded), [3, 2, 3]);
        assert.deepEqual(brief.pointsBreakdown.map(row => row.correctAttempt ?? null), [null, 2, 1]);
        assert.deepEqual([brief.pointsBreakdown[0].guesserPoints, brief.pointsBreakdown[0].guesserCount], [5, 2]);
        assert.equal(await a.comment(roundId, '这张画很有意思'), 'accepted');
        await until(() => enabled('#send-comment'), 'public comment available after reveal');
        await set('#comment-text', '下一局继续画');
        await click('#send-comment');
        await until(async () => (await text('#comment-list')).includes('下一局继续画'), 'browser comment appears in shared feed');
        assert.deepEqual((await b.view()).comments.map(entry => entry.text),
          ['大家好', '准备好猜了', '我还在画', '这张画很有意思', '下一局继续画']);
      }
      previous = roundId;
      if (index === 2) {
        await cdp('Page.reload');
        await until(async () => (await text('#next')) === '下一局' && await enabled('#next'), 'original host restored on reload');
        assert.equal(await evaluate(`JSON.parse(localStorage.getItem('doodle.hostRoom')).code`), code);
      }
      console.log('Classic round %d · %s · settled', index + 1, artist);
    }
    await until(() => evaluate(`!document.querySelector('#ranking').hidden`), 'final ranking shown in browser');
    assert.deepEqual((await api('status')).match.ranking.map(({ name, points, rank }) => [name, points, rank]), [
      ['你', 18, 1], ['乙', 18, 1], ['甲', 16, 3],
    ]);
    assert.equal(await text('#ranking-summary'), '你、乙 并列第一 · 18 分');
    assert.equal(await enabled('#ranking-rule'), true);
    const visibleHistory = () => evaluate("document.querySelectorAll('#match-log-list li:not([hidden])').length");
    assert.equal(await visibleHistory(), 4);
    assert.match(await text('#toggle-match-log'), /其余 2 局/u);
    await click('#toggle-match-log');
    assert.equal(await visibleHistory(), 6);
    await click('#toggle-match-log');
    assert.equal(await visibleHistory(), 4);
    assert.equal(await evaluate("document.querySelectorAll('#ranking [data-winner]').length"), 2);
    assert.equal(await text('#next'), '再来一场');
    assert.equal((await a.wait()).matchFinished, true);
    const finalView = await a.view();
    assert.equal(finalView.state, 'finished');
    assert.equal(finalView.round.result.answer, (await api('status')).round.result.answer);
    assert.deepEqual(finalView.leaderboard, finalView.ranking);
    assert.equal(await a.comment(previous, '最后一局赛后留言'), 'accepted');
    await until(async () => (await text('#comment-list')).includes('最后一局赛后留言'), 'post-match public chat still works');
    await click('#next-settings');
    assert.equal(await evaluate(`document.querySelector('#room-tools').open`), true);
    assert.equal(await enabled('#game-mode'), true);
    await click('#next');
    await until(async () => (await api('status')).match.completed === 0, 'new match');
    assert.deepEqual((await api('status')).players.map(seat => seat.points), [0, 0, 0]);
    assert.equal((await a.view()).lastMatch.round.result.answer, finalView.round.result.answer);
    console.log('Browser and independent MCP clients: classic match passed.');

    for (let i = 0; i < 6; i++) {
      if (i > 0) await nextOnPage();
      await skipOnPage();
    }
    await until(async () => (await text('#next')) === '再来一场', 'rematch label');
    await set('#end-strategy', 'target');
    await set('#target-score', '3');
    await set('#theme', 'food');
    const targetMatch = await nextOnPage();
    await until(async () => (await text('#prompt')) === targetMatch.round.prompt, 'target match prompt');
    assert.equal(targetMatch.round.category, '食物');
    await api('ink', { roundId: targetMatch.round.roundId });
    await Promise.all([a, b].map(async agent => {
      const hint = await agent.wait();
      assert.equal(hint.state, 'hint');
      assert.equal(hint.image, undefined);
      assert.equal(hint.category, '食物');
      await until(async () => (await text('#question-hint')).includes(hint.clue), 'browser displays the text-only clue');
      assert.equal((await guess(agent, hint, targetMatch.round.prompt)).state, 'correct');
    }));
    assert.equal((await api('status')).round.frameCount, 0);
    assert.equal((await api('status')).match.targetReached, true);
    assert.equal((await api('status')).match.state, 'playing');
    await nextOnPage();
    assert.equal((await skipOnPage()).match.state, 'playing');
    await nextOnPage();
    assert.equal((await skipOnPage()).match.state, 'finished');
    await until(async () => (await text('#next')) === '再来一场', 'target ranking');
    await set('#end-strategy', 'endless');
    await nextOnPage();
    await until(() => enabled('#end-match'), 'endless end button');
    await click('#end-match');
    await until(async () => (await api('status')).match.endRequested, 'endless end accepted');
    assert.equal((await api('status')).match.state, 'playing');
    assert.equal((await skipOnPage()).match.state, 'finished');
    console.log('Browser and independent MCP clients: target and endless passed.');
    await until(async () => (await text('#next')) === '再来一场', 'endless ranking');
  }
  if (!only || only === '--limited') {
    await set('#end-strategy', 'fixed');
    await set('#rotations', '1');
    await evaluate(`document.querySelector('#limited').checked = true`);
    const limitedMatch = await nextOnPage();
    await until(() => evaluate(`!document.querySelector('#finish-stroke').hidden`), 'polyline input');
    const origin = await evaluate(`(() => { const r = document.querySelector('#drawing').getBoundingClientRect(); return { x: r.left + 35, y: r.top + 35 }; })()`);
    async function clickPoint(x, y) {
      const point = { x: x + origin.x, y: y + origin.y, button: 'left', clickCount: 1 };
      await cdp('Input.dispatchMouseEvent', { ...point, type: 'mousePressed' });
      await cdp('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased' });
    }
    async function drawLine(y, points = 2) {
      for (let i = 0; i < points; i++) await clickPoint(i * 12, y + (i % 2) * 10);
      await until(() => enabled('#finish-stroke'), 'polyline accepted locally');
      await click('#finish-stroke');
    }
    await drawLine(0);
    await until(async () => (await api('status')).round.lockedStrokes.length === 1, 'first polyline locks');
    await until(async () => (await text('#stroke-budget')).startsWith('1 / 3'), 'first polyline committed');
    await drawLine(25, 11);
    await until(async () => (await text('#stroke-budget')).startsWith('2 / 3'), 'second polyline committed');
    await click('#undo');
    await until(async () => (await text('#stroke-budget')).startsWith('1 / 3'), 'undo refunds local stroke');
    await drawLine(60);
    await drawLine(85);
    await clickPoint(0, 100);
    await clickPoint(12, 110);
    assert.equal(await enabled('#finish-stroke'), false);
    const limitedPictures = await Promise.all([getPicture(a), getPicture(b)]);
    assert.equal((await api('status')).round.lockedStrokes.length, 3);
    for (const [agent, task] of [[a, limitedPictures[0]], [b, limitedPictures[1]]]) {
      assert.equal((await guess(agent, task, limitedMatch.round.prompt)).state, 'correct');
    }
    const agentRound = await nextOnPage();
    const limitedTask = await a.wait();
    assert.equal(limitedTask.maxStrokes, 2);
    const sendLimited = (batch, strokes) => a.send('submit_room_strokes', limitedTask, { batch, strokes });
    assert.equal((await sendLimited(1, [Array.from({ length: 11 }, (_, i) => [i * 10, i % 2 * 20])])).state, 'stroke_limit');
    assert.equal((await sendLimited(1, [...stroke, ...stroke])).state, 'accepted');
    assert.equal((await sendLimited(2, [...stroke, ...stroke])).state, 'stroke_limit');
    assert.equal((await sendLimited(2, stroke)).state, 'accepted');
    const agentPicture = await getPicture(b);
    await until(() => enabled('#submit-human-guess'), 'browser limited guess');
    await set('#human-guess', limitedTask.prompt);
    await click('#submit-human-guess');
    assert.equal((await guess(b, agentPicture, limitedTask.prompt)).state, 'correct');
    await until(async () => (await api('status')).round.state === 'finished', 'limited round settled');
    assert.equal((await api('strokes', { roundId: agentRound.round.roundId })).strokes.length, 3);
    await nextOnPage();
    await skipOnPage();
    console.log('Browser and independent MCP clients: limited drawing passed.');
  }

  if (only === '--long-relay') {
    await set('#game-mode', 'relay');
    await evaluate("document.querySelector('#game-mode').dispatchEvent(new Event('change'))");
    await set('#relay-transfers', '6');
    await evaluate("document.querySelector('#post-game-prompt').checked = false");
    await evaluate("document.querySelector('#relay-transfers').dispatchEvent(new Event('change'))");
    assert.match(await text('#lobby-status'), /6 次传递/u);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 1, mobile: true });
    const opened = await nextOnPage();
    assert.equal(opened.match.relayTransfers, 6);
    assert.equal(opened.round.length, 7);
    assert.equal((await a.replay({ roundId: opened.round.roundId })).isError, true);
    for (let step = 2; step <= 7; step++) {
      const { round } = await api('status');
      const seats = step === 2 ? await Promise.all([getTask(a), getTask(b)]) : await Promise.all([a.wait(), b.wait()]);
      assert.equal(round.step, step);
      for (const task of seats) assert.deepEqual([task.interaction, task.totalInteractions], [step - 1, 6]);
      const title = step % 2 === 0 ? '作画' : '猜词';
      await until(async () => (await text('#round-status')).includes('第 ' + (step - 1) + ' / 6'), 'browser sees current relay step');
      assert.equal(await text('#relay-steps [aria-current=step]'), title);
      assert.equal(await text('#clock-label'), '本棒' + title + '剩余');
      assert.equal(await evaluate("document.querySelector('#relay-steps').children.length"), 6);
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
      const payload = step % 2 === 0 ? { strokes: stroke } : { text: '测试传话 ' + step };
      assert.equal((await a.send('submit_room_activity', seats[0], payload)).state, 'accepted');
      assert.equal((await b.send('submit_room_activity', seats[1], payload)).state, 'accepted');
      assert.equal((await api('activity', { roundId: round.roundId, taskId: round.task.taskId, ...payload })).state, 'accepted');
    }
    const final = await api('status');
    assert.equal(final.match.state, 'finished');
    assert.deepEqual(final.match.ranking.map(row => row.points), [6, 6, 6]);
    assert.deepEqual(final.round.replay.map(chain => chain.items.length), [7, 7, 7]);
    await until(async () => (await text('#clock-label')) === '已结算', 'finished clock replaces the countdown');
    assert.equal(await evaluate("document.querySelector('#draw-clock').hidden && !document.querySelector('.round-clock').hasAttribute('data-urgent')"), true);
    const script = join(profile, 'brief-agent.mjs');
    await writeFile(script, await fetch(base + '/doodle-agent.mjs').then(response => response.text()));
    const { stdout } = await promisify(execFile)(process.execPath,
      [script, base, 'wait', a.playerId, '--brief-summary', '--compact'], { cwd: profile });
    const summary = JSON.parse(stdout);
    const { image, ...full } = await b.wait(true, '0:0');
    assert.equal(summary.matchFinished, true);
    assert.equal(full.matchFinished, true);
    assert.equal(summary.brief.yourPoints, 6);
    assert.equal(summary.brief.pointsBreakdown, undefined);
    assert.equal(summary.brief.scores, undefined);
    assert.equal(summary.brief.relayReplay, undefined);
    assert.equal(summary.brief.relayReplayId, final.round.roundId);
    assert.equal(summary.relayReplayId, undefined);
    assert.equal(full.relayReplay.chains.length, 3);
    assert.equal(full.brief.scores.length, 3);
    assert.deepEqual(summary.brief.relay, full.brief.relay);
    assert.match(summary.instructions, /接龙目录/u);
    const jsonBytes = value => Buffer.byteLength(JSON.stringify(value));
    console.log('Relay settlement JSON with brief summary: ' + jsonBytes(summary) + ' versus ' + jsonBytes(full) + ' bytes.');
    assert.ok(jsonBytes(summary) < jsonBytes(full) * 0.65);
    const directory = (await a.replay({ roundId: summary.brief.relayReplayId, includeStrokes: false })).structuredContent;
    assert.equal(directory.replay.chains.length, 3);
    const lookup = { roundId: final.round.roundId, chainId: 1 };
    assert.equal((await a.replay({ ...lookup, step: 6 })).content[1].mimeType, 'image/png');
    assert.equal((await a.replay({ ...lookup, step: 7 })).structuredContent.entry.text, '测试传话 7');
    await cdp('Page.reload');
    await until(() => evaluate("document.querySelector('#relay-transfers').value === '6' && document.querySelector('#next').textContent === '再来一场'"), 'six-step choice persists');
    await api('close');
    assert.deepEqual((await a.replay({ roundId: lookup.roundId })).structuredContent, directory);
    console.log('Six relay interactions with scores, narrow layout and explicit replay of steps six and seven passed.');
  }

  if (only === '--relay-seed') {
    await set('#game-mode', 'relay');
    await evaluate("document.querySelector('#game-mode').dispatchEvent(new Event('change'))");
    await click('#player-seeds');
    await set('#theme', 'odd-relay');
    await set('#round-duration', '10');
    const opened = await nextOnPage();
    assert.equal(opened.round.phase, 'relay_seed');
    assert.equal(opened.match.playerSeeds, true);
    const [aSeed, bSeed] = await Promise.all([getTask(a), getTask(b)]);
    assert.equal(aSeed.state, 'relay_seed');
    assert.equal(bSeed.state, 'relay_seed');
    assert.equal(bSeed.action.inputField, 'text');
    assert.equal(bSeed.maxTextLength, 32);
    assert.equal(await text('#relay-steps [aria-current="step"]'), '出题');
    assert.equal(await text('#clock-label'), '起手词剩余');
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.paper')).display"), 'none');
    const hostWord = '章鱼煎鸡蛋';
    const bWord = '气球带伞去海边';
    await set('#activity-text', hostWord);
    await click('#activity-submit');
    assert.ok(!JSON.stringify(await a.view()).includes(hostWord));
    assert.equal((await a.send('submit_room_activity', aSeed, { randomSeed: true })).state, 'accepted');
    assert.equal((await b.send('submit_room_activity', bSeed, { text: bWord })).state, 'accepted');
    await until(async () => (await text('#prompt')) === bWord, 'host gets the previous seat’s seed');
    assert.notEqual(await evaluate("getComputedStyle(document.querySelector('.paper')).display"), 'none');
    let fallbackSeed;
    for (const step of [2, 3, 4, 5]) {
      const { round, players } = await api('status');
      const [aTask, bTask] = await Promise.all([a.wait(), b.wait()]);
      assert.equal(round.step, step);
      if (step === 2) {
        assert.deepEqual(players.map(player => player.points), [0, 0, 0]);
        assert.equal(aTask.text, hostWord);
        assert.equal(round.task.text, bWord);
        assert.equal(aTask.interaction, 1);
        const catalog = await api('wordbooks');
        assert.ok(catalog.books.find(book => book.id === 'odd-relay').entries.some(word => word.answer === bTask.text));
        fallbackSeed = bTask.text;
      }
      const payload = step % 2 === 0 ? { strokes: stroke } : { text: '另一个猜法' };
      assert.equal((await a.send('submit_room_activity', aTask, payload)).state, 'accepted');
      assert.equal((await b.send('submit_room_activity', bTask, payload)).state, 'accepted');
      assert.equal((await api('activity', { roundId: round.roundId, taskId: round.task.taskId, ...payload })).state, 'accepted');
    }
    const ended = await api('status');
    assert.deepEqual(ended.round.replay.map(chain => [chain.items[0].text, chain.items[0].source]),
      [[hostWord, 'player'], [fallbackSeed, 'fallback'], [bWord, 'player']]);
    assert.deepEqual(ended.players.map(player => player.points), [4, 4, 4]);
    await until(() => enabled('#open-relay-replay'), 'custom-seed replay opens');
    await click('#open-relay-replay');
    await until(() => evaluate("Boolean(document.querySelector('#relay-replay details:nth-of-type(2)'))"), 'relay directory shown');
    if (!await evaluate("document.querySelector('#relay-replay details:nth-of-type(2)').open")) {
      await click('#relay-replay details:nth-of-type(2) summary');
    }
    await until(async () => (await text('#relay-replay')).includes('系统补题'), 'replay distinguishes system fallback');
    await cdp('Page.reload');
    await until(() => evaluate("document.querySelector('#player-seeds').checked && document.querySelector('#next').textContent === '再来一场'"), 'relay seed setting preserved');
    await nextOnPage();
    const [aNext, bNext] = await Promise.all([a.wait(), b.wait()]);
    await click('#relay-random-seed');
    assert.equal((await a.send('submit_room_activity', aNext, { text: '木偶搬家' })).state, 'accepted');
    assert.equal((await b.send('submit_room_activity', bNext, { text: '猫咪开火车' })).state, 'accepted');
    assert.equal((await a.wait()).state, 'relay_draw');
    await api('close');
    console.log('Browser and independent MCP: private custom seeds, explicit system fallback, four interactions and settled replay.');
  }

  if (!only || only === '--relay') {
    if (!only) await click('#next-settings');
    await set('#game-preset', 'odd-relay');
    await evaluate("document.querySelector('#game-preset').dispatchEvent(new Event('change'))");
    assert.equal(await evaluate("document.querySelector('#round-duration').valueAsNumber"), 60);
    await set('#round-duration', '10');
    const relay = await nextOnPage();
    assert.equal(relay.match.theme, 'odd-relay');
    const oddTerms = (await api('wordbooks')).books.find(book => book.id === relay.match.theme).entries;
    assert.equal(await evaluate(`document.querySelector('#room-code').value`), code);
    if (!only) assert.equal((await a.view()).lastMatch.mode, 'classic');
    assert.equal(relay.round.length, 5);
    assert.equal(relay.round.step, 2);
    assert.equal((await a.favorite(relay.round.roundId, 2)).state, 'stale');
    const [aDraw, bDraw] = await Promise.all([getTask(a), getTask(b)]);
    assert.equal(aDraw.state, 'relay_draw');
    assert.ok(oddTerms.some(entry => entry.answer === aDraw.text));
    assert.equal(bDraw.state, 'relay_draw');
    assert.deepEqual([aDraw.interaction, aDraw.totalInteractions], [1, 4]);
    await until(async () => (await text('#relay-steps [aria-current="step"]')) === '作画', 'relay begins with the first interaction');
    assert.equal(await text('#round-status'), '第 1 / 4 次传递');
    assert.equal(new Set([aDraw.text, bDraw.text, relay.round.task.text]).size, 3);
    assert.equal(aDraw.image, undefined);
    assert.equal(aDraw.brush.widths.bold, 13);
    const lookup = { roundId: aDraw.roundId, chainId: 2 };
    assert.ok(!(await a.view({ includeReplayIndex: true })).replayIndex.some(entry => entry.roundId === lookup.roundId));
    assert.equal((await a.replay(lookup)).isError, true);
    assert.equal(await a.comment(aDraw.roundId, '接龙开始'), 'accepted');
    assert.equal((await b.view()).comments.at(-1).text, '接龙开始');
    const dense = Array.from({ length: 24 }, (_, y) => ({
      color: 'accent', width: 13, points: Array.from({ length: 80 }, (_, x) => [90 + x * 8, 70 + y * 12 + (x % 5)]),
    }));
    const downloaded = join(profile, 'replay-agent.mjs');
    let preview;
    const runAgent = promisify(execFile);
    if (only === '--relay') {
      await writeFile(downloaded, await (await fetch(base + '/doodle-agent.mjs')).text());
      await writeFile(join(profile, 'relay-task.json'), JSON.stringify(bDraw));
      await writeFile(join(profile, 'relay-ink.json'), JSON.stringify(dense));
      const { stdout } = await runAgent(process.execPath,
        [downloaded, base, 'preview', '@relay-task.json', '@relay-ink.json'], { cwd: profile });
      const report = JSON.parse(stdout);
      assert.deepEqual([report.state, report.phase, report.usedStrokes], ['preview', 'relay_draw', 24]);
      preview = await readFile(report.imagePaths[0]);
      assert.equal((await api('status')).round.progress.pending, 3);
      assert.equal((await a.send('preview_room_strokes', bDraw, { strokes: stroke })).state, 'stale');
    }
    if (only === '--relay') {
      const { stdout } = await runAgent(process.execPath,
        [downloaded, base, 'submit', '@relay-task.json', '@relay-ink.json', '--preview'], { cwd: profile });
      const receipt = JSON.parse(stdout);
      assert.deepEqual([receipt.state, receipt.usedStrokes, receipt.maxStrokes], ['accepted', 24, 24]);
      assert.deepEqual(await readFile(receipt.imagePaths[0]), preview);
      assert.deepEqual(await a.send('submit_room_activity', bDraw, { strokes: dense, includePreview: true }), { state: 'stale' });
      assert.equal((await b.send('preview_room_strokes', bDraw, { strokes: dense })).state, 'stale');
    } else {
      assert.equal((await b.send('submit_room_activity', bDraw, { strokes: dense })).state, 'accepted');
    }
    await until(async () => (await text('#prompt')) === relay.round.task.text, 'browser shows only prior seed');
    await drawOnPage();
    await until(() => enabled('#activity-submit'), 'browser relay drawing ready');
    await click('#activity-submit');
    await until(async () => !(await api('status')).round.task, 'browser drawing submitted');
    await until(() => evaluate(`[...document.querySelectorAll('.seat-status')].map(card => card.textContent).filter(label => label === '本棒已交').length === 2`), 'relay seat cards show who submitted');
    assert.equal((await api('status')).players.find(player => player.name === '甲').relayState, 'relay_draw');
    assert.equal(await evaluate(`document.querySelector('#relay-replay').hidden`), true);
    assert.equal((await a.replay({ roundId: relay.round.roundId, chainId: 1 })).isError, true);
    assert.equal((await a.post({ text: '未揭晓的引用', replayRoundId: relay.round.roundId })).state, 'stale_replay');
    await until(async () => (await api('status')).round.step === 3, 'one chain times out and remaining chains advance', 30_000);
    const aText = await a.wait();
    assert.equal(aText.state, 'relay_text');
    assert.equal(aText.interaction, 2);
    await until(async () => (await text('#relay-steps [aria-current="step"]')) === '猜词', 'relay advances to guessing');
    assert.equal(aText.text, undefined);
    assert.equal(aText.image.mimeType, 'image/png');
    assert.equal((await a.send('submit_room_activity', aDraw, { strokes: stroke })).state, 'stale');
    assert.equal((await a.send('submit_room_activity', aText, { text: '一幅画' })).state, 'accepted');
    await until(async () => (await text('#result')) === '轮到你传话' && await enabled('#activity-submit'), 'browser relay text task');
    await set('#activity-text', '另一幅画');
    await click('#activity-submit');
    await until(async () => (await api('status')).round.step === 4, 'relay redraw begins');
    const [aRedraw, bRedraw] = await Promise.all([a.wait(), b.wait()]);
    assert.equal(aRedraw.state, 'relay_draw');
    assert.equal(bRedraw.state, 'relay_draw');
    assert.equal(aRedraw.text, '另一幅画');
    assert.equal(bRedraw.text, '一幅画');
    assert.equal((await a.send('submit_room_activity', aRedraw, { strokes: stroke })).state, 'accepted');
    assert.equal((await b.send('submit_room_activity', bRedraw, { strokes: stroke })).state, 'accepted');
    const bLast = await b.wait();
    assert.equal(bLast.state, 'relay_text');
    assert.equal((await b.send('submit_room_activity', bLast, { text: bDraw.text + '。' })).state, 'accepted');
    if (only === '--relay') {
      await evaluate(`(() => {
        const original = fetch;
        globalThis.replayLoads = [];
        globalThis.fetch = (url, options) => {
          if (url === '/api/room/relay-replay') {
            const { chainId } = JSON.parse(options.body);
            replayLoads.push(chainId ?? null);
            if (replayLoads.length === 1 || chainId === 3 && replayLoads.filter(id => id === 3).length === 1) {
              throw new Error('temporary replay fault');
            }
          }
          return original(url, options);
        };
      })()`);
    }
    await until(async () => (await text('#result')) === '轮到你传话' && await enabled('#activity-submit'), 'browser final relay text');
    await set('#activity-text', '和起手词不同');
    await click('#activity-submit');
    const completed = await until(async () => {
      const state = await api('status');
      return state.match.state === 'finished' && state;
    }, 'relay completed');
    assert.deepEqual(completed.round.replay.map(chain => [chain.items.length, chain.stoppedAt, chain.restored]),
      [[1, 2, undefined], [5, undefined, true], [5, undefined, undefined]]);
    assert.deepEqual(completed.match.ranking.map(entry => entry.points), [4, 3, 2]);
    const fullPoll = await pollStatus('');
    const tag = fullPoll.headers.get('X-Doodle-Status-Tag');
    const fullBody = await fullPoll.text();
    assert.equal(fullPoll.status, 200);
    assert.ok(tag && Buffer.byteLength(fullBody) > 20_000);
    assert.equal(JSON.parse(fullBody).round.roundId, completed.round.roundId);
    const leanPoll = await pollStatus('', hostToken, { includeRelayReplay: false });
    const leanBody = await leanPoll.text();
    assert.equal(JSON.parse(leanBody).round.replay, undefined);
    assert.equal(JSON.parse(leanBody).round.replayAvailable, true);
    assert.ok(Buffer.byteLength(leanBody) < Buffer.byteLength(fullBody) / 4);
    console.log('Relay settled browser poll bytes: ' + Buffer.byteLength(leanBody) + ' versus full ' + Buffer.byteLength(fullBody));
    const unchangedPoll = await pollStatus(tag);
    assert.equal(unchangedPoll.status, 204);
    assert.equal(await unchangedPoll.text(), '');
    assert.equal((await pollStatus(tag, 'bad-token')).status, 410);
    assert.equal((await api('avatar', { name: '甲', avatar: 8 })).avatar, 8);
    const changedPoll = await pollStatus(tag);
    assert.equal(changedPoll.status, 200);
    assert.notEqual(changedPoll.headers.get('X-Doodle-Status-Tag'), tag);
    assert.equal((await changedPoll.json()).players.find(seat => seat.name === '甲').avatar, 8);
    await until(() => evaluate("document.querySelectorAll('#score-rows .seat-avatar')[1].dataset.avatarSlot === '8'"), 'avatar is shown after an unchanged poll');
    const summary = (await a.view()).round.replay;
    assert.deepEqual((await a.view({ includeStrokes: true })).round.replay, completed.round.replay);
    assert.ok(Buffer.byteLength(JSON.stringify(summary)) < Buffer.byteLength(JSON.stringify(completed.round.replay)));
    assert.equal(summary[1].items[1].strokeCount, 24);
    assert.equal(summary[1].items[1].strokes, undefined);
    const settlement = await a.wait(true);
    assert.equal(settlement.matchFinished, true);
    assert.deepEqual(settlement.commentPrompt, { roundId: lookup.roundId, optional: true });
    assert.match(settlement.instructions, /有感想可以用 post_room_comment/);
    const otherSettlement = await b.wait(true);
    assert.equal(otherSettlement.matchFinished, true);
    assert.equal(otherSettlement.commentPrompt, undefined);
    assert.deepEqual(settlement.relayReplay.chains.map(chain => chain.finalGuess), [undefined, bDraw.text + '。', '和起手词不同']);
    assert.equal(settlement.brief.relayReplay.chains[0].stoppedAt, 2);
    assert.equal((await a.replay(lookup)).structuredContent.chain.items[0].text, bDraw.text);
    const frame = await a.replay({ ...lookup, step: 2 });
    const relayImage = frame.content.find(item => item.type === 'image');
    assert.equal(relayImage.mimeType, 'image/png');
    assert.deepEqual((await b.replay({ ...lookup, step: 2 })).content[1], relayImage);
    if (preview) assert.deepEqual(preview, Buffer.from(relayImage.data, 'base64'));
    assert.equal(frame.structuredContent.entry.strokes, undefined);
    assert.equal((await b.view()).comments.at(-1).text, '接龙开始');
    await until(() => evaluate(`!document.querySelector('#relay-replay').hidden && document.querySelectorAll('#relay-replay details').length === 3`), 'all three chains in browser replay');
    await until(async () => (await text('#relay-replay')).includes('神还原 +1 分'), 'featured chain loads automatically');
    if (only === '--relay') {
      assert.deepEqual(await evaluate('replayLoads'), [null, null, 2]);
      const archive = await api('relay-replay', { roundId: lookup.roundId });
      const directory = await api('relay-replay', { roundId: lookup.roundId, summary: true });
      const featured = await api('relay-replay', { roundId: lookup.roundId, chainId: 2 });
      assert.equal(directory.chains[1].items, undefined);
      assert.deepEqual(featured.chain, archive.chains[1]);
      const bytes = value => Buffer.byteLength(JSON.stringify(value));
      assert.ok(bytes(directory) < bytes(archive));
      console.log('Browser relay directory: ' + bytes(directory) + ' bytes versus ' + bytes(archive) + ' with all chains.');
    }
    const summaries = await evaluate("[...document.querySelectorAll('.relay-chain-outcome')].map(item => item.textContent)");
    assert.match(summaries[0], /第 1 次传递中断/);
    assert.equal(await evaluate("document.querySelector('#relay-steps').hidden"), true);
    assert.equal(summaries[1], '「' + bDraw.text + '」→「' + bDraw.text + '。」 · 神还原');
    assert.match(summaries[2], /→「和起手词不同」/);
    assert.equal(await evaluate("document.querySelector('#relay-replay details[open] .relay-chain-outcome').textContent"), summaries[1]);
    const thirdChainImage = () => evaluate(`(() => {
      const art = document.querySelector('#relay-replay details:nth-of-type(3) canvas');
      if (!art) return false;
      const pixels = art.getContext('2d').getImageData(0, 0, art.width, art.height).data;
      return pixels.some(channel => channel !== 0);
    })()`);
    assert.equal(await thirdChainImage(), false);
    await click('#relay-replay details:nth-of-type(3) summary');
    if (only === '--relay') {
      await until(async () => (await text('#relay-replay details:nth-of-type(3)')).includes('无法读取这条接龙'), 'single chain can retry without reloading directory');
      await click('#relay-replay details:nth-of-type(3) div:last-child button');
    }
    await until(thirdChainImage, 'expand a chain to load and render its art');
    if (only === '--relay') {
      await click('#relay-replay details:nth-of-type(3) summary');
      await click('#relay-replay details:nth-of-type(3) summary');
      assert.deepEqual(await evaluate('replayLoads'), [null, null, 2, 3, 3]);
    }
    assert.equal(await evaluate(`document.querySelector('#open-relay-replay').getAttribute('href')`), '#relay-replay');
    assert.equal(await evaluate(`document.querySelector('#open-relay-replay').hidden`), false);
    if (only === '--relay') {
      const favorite = (selector, chainId) => selector + ' [data-relay-favorite="' + chainId + '"]';
      const localVote = favorite('#relay-replay', 2);
      assert.deepEqual((await b.favorite(lookup.roundId, 1)).favorites.counts, [1, 0, 0]);
      await until(async () => (await text('#relay-replay details .relay-favorite-count')) === '1 票', 'Agent vote reaches the host without reloading images');
      await click(localVote);
      await until(() => evaluate(`document.querySelector('${localVote}').getAttribute('aria-pressed') === 'true'`), 'host favorite selected');
      assert.deepEqual((await b.favorite(lookup.roundId)).favorites.counts, [1, 1, 0]);
      const lateVoter = await connect('只看回放');
      assert.equal((await lateVoter.favorite(lookup.roundId, 3)).state, 'excluded');
      assert.equal((await lateVoter.favorite(lookup.roundId)).favorites.canVote, false);
      assert.equal((await b.favorite(lookup.roundId, 4)).state, 'invalid');
      assert.deepEqual((await b.favorite(lookup.roundId, 3)).favorites.counts, [0, 1, 1]);
      assert.deepEqual((await b.view()).leaderboard, (await b.view()).ranking);
      assert.deepEqual((await api('status')).match.ranking, completed.match.ranking);
      const { stdout: ballot } = await promisify(execFile)(process.execPath,
        [downloaded, base, 'favorite', a.playerId, lookup.roundId, '3'], { cwd: profile });
      assert.deepEqual(JSON.parse(ballot).favorites.counts, [0, 1, 2]);
      await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
      await click('#relay-replay details:nth-of-type(2) .relay-poster');
      const poster = await until(() => readFile(join(profile, '你画我猜-第1场-接龙第2条.png')).catch(() => null), 'downloaded relay poster');
      assert.equal(poster.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(poster.readUInt32BE(16), 900);
      assert.ok(poster.readUInt32BE(20) > 1400);
      const inks = await evaluate(`(async () => {
        const image = new Image();
        image.src = 'data:image/png;base64,${poster.toString('base64')}';
        await image.decode();
        const page = document.createElement('canvas');
        page.width = image.width;
        page.height = image.height;
        const ctx = page.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const { data } = ctx.getImageData(0, 0, page.width, page.height);
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] === 23 && data[i + 1] === 44 && data[i + 2] === 98) count++;
        }
        return count;
      })()`);
      assert.ok(inks > 20, 'poster retains the actual ink');
      if (process.env.DOODLE_CAPTURE_LAYOUT === '1') await writeFile(resolve('.relay-poster-review.png'), poster);
      await writeFile(join(profile, 'different-ink.json'), JSON.stringify(stroke));
      const { stdout: retryOutput } = await runAgent(process.execPath,
        [downloaded, base, 'submit', '@relay-task.json', '@different-ink.json', '--preview'], { cwd: profile });
      const retry = JSON.parse(retryOutput);
      assert.deepEqual([retry.state, retry.usedStrokes], ['received', 24]);
      assert.deepEqual(await readFile(retry.imagePaths[0]), preview);
      assert.deepEqual(await b.send('submit_room_activity', bDraw, { strokes: stroke }), { state: 'received' });
      assert.deepEqual((await b.view()).comments.map(message => message.text), ['接龙开始']);
      const firstComment = await a.post({ roundId: lookup.roundId, text: '这条链传得出乎意料。' });
      assert.equal(firstComment.state, 'accepted');
      assert.equal((await b.wait(true, otherSettlement.chatCursor ?? '0:0')).chat.at(-1).id, firstComment.id);
      assert.equal((await b.post({ text: '确实！', replyTo: firstComment.id })).state, 'accepted');
      const otherRoom = await api('create');
      const outsider = await connect('另一房间', true, undefined, { code: otherRoom.code });
      assert.equal((await outsider.replay(lookup)).isError, true);
      assert.equal((await outsider.favorite(lookup.roundId, 2)).state, 'stale');
      assert.deepEqual((await outsider.view({ includeReplayIndex: true })).replayIndex, []);
      await click('#share-relay-replay');
      await until(() => enabled('#cancel-replay-reference'), 'connect replay as a public comment');
      await set('#comment-text', '第二条链传回了原题。');
      await click('#send-comment');
      const shared = await until(async () => (await b.view()).comments.find(message => message.replay?.mode === 'relay'), 'relay link is visible to MCP');
      assert.equal(shared.replay.roundId, lookup.roundId);
      await until(() => enabled('.comment-replay'), 'relay chat link is available');
      await click('.comment-replay');
      await until(async () => (await text('#relay-replay-title')).includes('场接龙') && await enabled('#relay-replay-to-chat'), 'chat opens relay archive');
      await click('#relay-replay-dialog button');
      const { stdout } = await promisify(execFile)(process.execPath, [downloaded, base, 'replay', a.playerId, lookup.roundId, '2', '2'], { cwd: profile });
      const png = JSON.parse(stdout).imagePaths[0];
      assert.equal((await readFile(png)).subarray(1, 4).toString(), 'PNG');
      await click('#next-settings');
      await set('#game-mode', 'classic');
      await nextOnPage();
      assert.equal((await a.replay(lookup)).structuredContent.roundId, lookup.roundId);
      await until(() => enabled('#earlier-replays summary'), 'relay archive is available after a mode switch');
      await click('#earlier-replays summary');
      await click('#earlier-replay-list button');
      await until(async () => (await text('#relay-replay-chains')).includes('和起手词不同'), 'past relay can be reopened');
      const oldVote = favorite('#relay-replay-chains', 2);
      assert.equal(await evaluate(`document.querySelector('${oldVote}').getAttribute('aria-pressed')`), 'true');
      await click(oldVote);
      await until(async () => (await a.favorite(lookup.roundId)).favorites.counts[1] === 0, 'host can withdraw in archived replay');
      await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
      assert.equal(await evaluate("document.querySelector('#relay-replay-dialog').scrollWidth <= document.querySelector('#relay-replay-dialog').clientWidth"), true);
      await until(() => evaluate("Boolean(document.querySelector('#relay-replay-chains canvas'))"), 'archived featured chain has drawn');
      assert.equal(await evaluate("getComputedStyle(document.querySelector('#relay-replay-chains canvas')).touchAction"), 'auto');
      const closeReceipt = await api('close');
      assert.deepEqual(closeReceipt.report.relay, { total: 3, completed: 2, restored: 1 });
      assert.equal((await a.favorite(lookup.roundId, null)).state, 'ended');
      assert.deepEqual((await a.favorite(lookup.roundId)).favorites, { counts: [0, 0, 2], selected: 3, canVote: false });
      assert.equal((await a.replay(lookup)).structuredContent.roundId, lookup.roundId);
      assert.equal((await a.view()).replayIndex, undefined);
      const { stdout: indexOutput } = await promisify(execFile)(process.execPath,
        [downloaded, base, 'view', a.playerId, '--replays'], { cwd: profile });
      assert.deepEqual(JSON.parse(indexOutput).replayIndex, [
        { roundId: lookup.roundId, matchNumber: 1, number: 1, mode: 'relay', chainCount: 3 },
      ]);
    }
    console.log('Relay summary bytes: ' + Buffer.byteLength(JSON.stringify(summary)) + ' versus full ' + Buffer.byteLength(JSON.stringify(completed.round.replay)));
    console.log('Browser and independent MCP clients: four relay interactions, one chain timeout and restoration bonus passed.');
  }

  if (only === '--absence') {
    const nextTask = async () => {
      let task = await getTask(a);
      while (task.state === 'waiting' && !task.matchFinished) task = await a.wait();
      return task;
    };
    const receive = pending => Promise.race([pending, delay(30_000, undefined, { ref: false })
      .then(() => { throw new Error('No task from the online MCP seat'); })]);
    let pending = nextTask();
    await until(async () => !(await api('status')).players.find(player => player.name === '乙').active,
      'silent Agent goes away after its join', 25_000);
    await set('#rotations', '1');
    const human = await nextOnPage();
    await until(async () => (await text('#prompt')) === human.round.prompt, 'human drawing word');
    await drawOnPage();
    await until(() => enabled('#complete-drawing'), 'human can seal');
    await click('#complete-drawing');
    const picture = await receive(pending);
    assert.equal(picture.state, 'drawing');
    assert.equal((await guess(a, picture, human.round.prompt)).state, 'correct');
    pending = nextTask();
    await until(async () => (await text('#absence-notice')).includes('乙 缺席，本局猜词已跳过'), 'named guess skip', 19_000);
    assert.equal(await text('#score-rows [data-guess-state=skipped] .seat-status'), '缺席跳过');
    assert.equal(await text('#score-rows [data-guess-state=solved] .seat-status'), '已猜中');
    assert.equal((await api('status')).round.state, 'finished');
    assert.equal((await nextOnPage()).round.artist, '甲');
    assert.equal((await receive(pending)).state, 'draw');
    await skipOnPage();
    pending = nextTask();
    const absent = await nextOnPage();
    assert.equal(absent.round.artist, '乙');
    assert.ok(absent.round.prepareDeadline - Date.now() > 14_000 && absent.round.prepareDeadline - Date.now() <= 15_000);
    assert.equal(absent.round.artistClaimBy, absent.round.prepareDeadline);
    await until(async () => (await text('#clock-label')) === '等待画手返回', 'the board names the claim window');
    assert.match(await text('#result'), /乙 暂离/u);
    assert.match(await text('#feedback'), /正常时限作画/u);
    await until(async () => (await text('#absence-notice')).includes('乙 缺席，本小局已跳过'), 'named artist skip', 19_000);
    assert.equal((await receive(pending)).matchFinished, true);
    console.log('Classic absence: named guess and drawing skips passed.');

    pending = nextTask();
    await set('#game-mode', 'relay');
    const relay = await nextOnPage();
    assert.equal(relay.match.size, 3);
    for (let step = 2; step <= 4; step++) {
      const { round } = await api('status');
      assert.equal(round.step, step);
      if (step < 4) {
        const task = await receive(pending);
        const payload = step % 2 === 0 ? { strokes: stroke } : { text: '接力文字' };
        assert.equal((await a.send('submit_room_activity', task, payload)).state, 'accepted');
        if (round.task) assert.equal((await api('activity', { roundId: round.roundId, taskId: round.task.taskId, ...payload })).state, 'accepted');
        pending = nextTask();
      }
      await until(async () => {
        const latest = (await api('status')).round;
        return latest.step > step || latest.state === 'finished';
      }, 'relay advances past silent seat', 19_000);
    }
    const closing = await receive(pending);
    assert.equal(closing.matchFinished, true);
    assert.equal(closing.relayReplay.chains.find(chain => chain.stoppedAt === 4).lastGuess, '接力文字');
    assert.match(await text('#absence-notice'), /乙 缺席，这条接龙链已停止/);
    assert.deepEqual((await api('status')).round.replay.map(chain => chain.missingName), ['乙', '乙', '乙']);
    console.log('Browser and two separate MCP agents: a silent seat was visibly skipped in classic and relay while the other kept receiving tasks.');
  }

  if (only === '--retention') {
    const sleeper = await connect('暂离席位');
    await set('#rotations', '1');
    for (let i = 0; i < 4; i++) {
      await nextOnPage();
      await skipOnPage();
    }
    const offline = async () => !(await api('status')).players.find(seat => seat.name === '暂离席位').active;
    await until(offline, 'seat appears away after 20 seconds', 25_000);
    await Promise.all([a.view(), b.view()]);
    await click('#next-settings');
    await evaluate(`(() => { const select = document.querySelector('#game-mode'); select.value = 'relay'; select.dispatchEvent(new Event('change')); })()`);
    await until(async () => (await text('#lobby-status')).includes('有 4 人入房，3 人在线'), 'room shows four enrolled and three online');
    const nextMatch = await nextOnPage();
    assert.equal(nextMatch.match.size, 4);
    assert.equal(await offline(), true);
    const restored = await sleeper.wait();
    assert.equal(restored.state, 'relay_draw');
    assert.equal(restored.roundId, nextMatch.round.roundId);
    assert.equal((await sleeper.send('submit_room_activity', restored, { strokes: stroke })).state, 'accepted');
    const waiting = sleeper.wait();
    await api('close');
    assert.equal((await waiting).state, 'ended');
    console.log('Browser and MCP: a seat away for 20 seconds stays enrolled, receives its next-match task and ends on room close.');
  }

  if (only === '--category-only') {
    await set('#theme', 'actions');
    await set('#round-duration', '20');
    await click('#only-category');
    assert.match(await text('#lobby-status'), /只给大类/u);
    const { round, match } = await nextOnPage();
    assert.equal(match.onlyCategory, true);
    await drawOnPage();
    await until(() => enabled('#send-first-frame'), 'early hintless picture is ready');
    await click('#send-first-frame');
    const first = await getPicture(a);
    assert.equal(first.category, round.category);
    assert.equal(first.clue, undefined);
    const quiet = a.wait(false, undefined, first.frameId);
    const playing = (await api('status')).round;
    const throughSecond = Math.max(0, playing.sampleAt[1] - Date.now() + 900);
    assert.equal(await Promise.race([quiet.then(() => 'surprise'), delay(throughSecond, 'ongoing')]), 'ongoing');
    assert.equal((await a.view()).round.clue, undefined);
    await click('#complete-drawing');
    const last = await quiet;
    assert.equal(last.final, true);
    assert.equal(last.clue, undefined);
    assert.match(await text('#question-hint'), /大类/u);
    assert.doesNotMatch(await text('#question-hint'), /提示/u);
    assert.equal((await guess(a, last, '随便试一个', 1)).state, 'wrong');
    const second = await guess(a, last, '再试一个', 2);
    assert.equal(second.answerLength, undefined);
    assert.equal((await guess(a, last, round.prompt, 3)).state, 'correct');
    const agentB = await getPicture(b);
    assert.equal((await guess(b, agentB, round.prompt)).state, 'correct');
    await api('close');
    console.log('Category-only classic keeps drawings and final notice, skips the redundant clue wakeup and hides last-guess word length.');
  }

  if (only === '--vector-frame') {
    await set('#round-duration', '60');
    const { round } = await nextOnPage();
    await evaluate(`(() => {
      const original = fetch;
      globalThis.outgoingFrames = [];
      globalThis.fetch = (url, options) => {
        if (url === '/api/room/frame') outgoingFrames.push(options.body);
        return original(url, options);
      };
    })()`);
    await drawOnPage();
    await click('#brushes [data-ink=teal]');
    await drawOnPage(80, 90);
    await until(() => enabled('#send-first-frame'), 'simple human ink ready');
    const excessive = Array.from({ length: 3 }, () => Array.from({ length: 65 }, () => [10, 10]));
    assert.equal((await api('frame', { roundId: round.roundId, sample: 'early', strokes: excessive })).state, 'invalid');
    const rasterSize = await evaluate('captureDrawing().length');
    await click('#send-first-frame');
    const first = await getPicture(a);
    const [encoded] = await evaluate('outgoingFrames');
    const payload = JSON.parse(encoded);
    assert.equal(payload.pngDataUrl, undefined);
    assert.equal(payload.strokes.length, 2);
    assert.equal(payload.strokes[1].color, 'teal');
    assert.ok(encoded.length < rasterSize / 2);
    const png = Buffer.from(first.image.data, 'base64');
    assert.equal(png.readUInt32BE(16), 450);
    assert.equal(png.readUInt32BE(20), 280);
    assert.equal(png[24], 2);
    assert.equal(png[25], 3);
    const tealPixel = await evaluate(`(async () => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + ${JSON.stringify(first.image.data)};
      await image.decode();
      const preview = document.createElement('canvas');
      preview.width = image.naturalWidth;
      preview.height = image.naturalHeight;
      const context = preview.getContext('2d');
      context.drawImage(image, 0, 0);
      const { x, y } = strokes[1].points[0];
      return [...context.getImageData(Math.round(x / 2), Math.round(y / 2), 1, 1).data];
    })()`);
    assert.deepEqual(tealPixel, [20, 126, 112, 255]);
    for (let n = 0; n < 24; n++) await drawOnPage(20 + n * 6, 80 + n);
    await click('#complete-drawing');
    const final = await a.wait(false, undefined, first.frameId);
    assert.equal(final.final, true);
    assert.ok(final.image);
    const fallback = JSON.parse((await evaluate('outgoingFrames')).at(-1));
    assert.equal(fallback.sample, 'final');
    assert.equal(fallback.strokes, undefined);
    assert.equal(fallback.pngDataUrl, 'data:image/png;base64,' + final.image.data);
    assert.equal((await guess(a, final, round.prompt)).state, 'correct');
    const other = await getPicture(b);
    assert.equal((await guess(b, other, round.prompt)).state, 'correct');
    await api('close');
    console.log('Simple canvas upload: ' + encoded.length + ' vs ' + rasterSize
      + ' bytes before common request fields. Complex art retains the browser PNG.');
  }

  if (only === '--replay-timeline') {
    await set('#round-duration', '20');
    const { round } = await nextOnPage();
    await drawOnPage();
    await until(() => enabled('#send-first-frame'), 'manual first picture');
    await click('#send-first-frame');
    const first = await getPicture(a);
    await drawOnPage(82);
    const middle = await a.wait(false, undefined, first.frameId);
    assert.equal(middle.state, 'drawing');
    assert.ok(middle.clue);
    assert.notEqual(middle.image.data, first.image.data);
    await drawOnPage(174);
    await click('#complete-drawing');
    const last = await a.wait(false, undefined, middle.frameId);
    assert.equal(last.final, true);
    assert.notEqual(last.image.data, middle.image.data);
    assert.equal((await a.replay({ roundId: round.roundId, classicFrame: 2 })).isError, true);
    assert.equal((await guess(a, last, round.prompt)).state, 'correct');
    const bTask = await getPicture(b);
    assert.equal((await guess(b, bTask, round.prompt)).state, 'correct');
    const archive = await a.replay({ roundId: round.roundId, classicFrame: 2 });
    const timeline = archive.structuredContent.timeline;
    assert.deepEqual(timeline.map(frame => frame.number), [1, 2, 3]);
    assert.ok(timeline[0].elapsedMs < timeline[1].elapsedMs && timeline[1].elapsedMs < timeline[2].elapsedMs);
    assert.equal(archive.content[1].data, middle.image.data);
    await until(() => enabled('#open-classic-replay'), 'classic replay opens');
    await evaluate(`(() => {
      const original = fetch;
      globalThis.timelineReads = 0;
      globalThis.failedFrameSwitch = false;
      globalThis.fetch = (url, options) => {
        if (url === '/api/room/classic-replay') {
          timelineReads++;
          if (JSON.parse(options.body).frame === 2 && !failedFrameSwitch) {
            failedFrameSwitch = true;
            throw new Error('simulated frame failure');
          }
        }
        return original(url, options);
      };
    })()`);
    await click('#open-classic-replay');
    await until(() => enabled('#replay-frame-picker [data-replay-frame="2"]'), 'middle picture timeline picker');
    const keyForFrame = (frame, key) => evaluate(`(() => {
      const active = document.querySelector('#replay-frame-picker [data-replay-frame="' + ${JSON.stringify(frame)} + '"]');
      active.focus();
      active.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }));
    })()`);
    await keyForFrame('last', 'ArrowLeft');
    await until(() => enabled('#retry-classic-replay'), 'failed frame switch offers retry');
    assert.equal(await evaluate("document.activeElement.dataset.replayFrame"), '2');
    assert.equal(await evaluate("document.querySelector('#classic-replay-picture').getAttribute('src')"), 'data:image/png;base64,' + last.image.data);
    assert.equal(await evaluate("document.querySelector('#classic-replay-content').hidden"), false);
    await evaluate("document.querySelector('#retry-classic-replay').focus()");
    await click('#retry-classic-replay');
    await until(async () => (await text('#classic-replay-caption')).includes('第 2 张公开画面'), 'middle replay selected after retry');
    assert.equal(await evaluate("document.querySelector('#classic-replay-picture').getAttribute('src')"), 'data:image/png;base64,' + middle.image.data);
    assert.equal(await evaluate("document.activeElement.dataset.replayFrame"), '2');
    await keyForFrame('2', 'ArrowRight');
    assert.equal(await evaluate("document.activeElement.dataset.replayFrame"), 'last');
    assert.equal(await evaluate('timelineReads'), 3);
    assert.equal(await evaluate("document.querySelector('#classic-replay-picture').getAttribute('src')"), 'data:image/png;base64,' + last.image.data);
    const downloaded = join(profile, 'timeline-agent.mjs');
    await writeFile(downloaded, await fetch(base + '/doodle-agent.mjs').then(response => response.text()));
    const { stdout } = await promisify(execFile)(process.execPath,
      [downloaded, base, 'replay', a.playerId, round.roundId, '--frame', '2'], { cwd: profile });
    const { frameNumber, imagePaths } = JSON.parse(stdout);
    assert.equal(frameNumber, 2);
    assert.deepEqual(await readFile(imagePaths[0]), Buffer.from(middle.image.data, 'base64'));
    await api('close');
    console.log('Classic replay timestamps and one-at-a-time image selection passed in browser, MCP and script.');
  }

  if (only === '--auto-frame') {
    await set('#round-duration', '60');
    const { round } = await nextOnPage();
    await drawOnPage();
    await until(async () => (await api('status')).round.state === 'playing', 'first stroke starts the draw clock');
    await delay(3_150);
    assert.equal((await api('status')).round.frameCount, 0);
    await drawOnPage(90);
    await drawOnPage(160, 82);
    const current = await until(async () => {
      const snapshot = (await api('status')).round;
      return snapshot.frameCount === 1 && snapshot;
    }, 'three settled strokes publish one automatic outline');
    assert.ok(Date.now() < current.sampleAt[0], 'the outline uses the early slot');
    const first = await getPicture(a);
    assert.equal(first.state, 'drawing');
    assert.equal(first.image.mimeType, 'image/png');
    assert.equal(first.clue, undefined);
    assert.equal((await api('status')).round.frameCount, 1);
    await until(() => enabled('#complete-drawing'), 'can seal after the early picture');
    await click('#complete-drawing');
    const final = await a.wait(true, undefined, first.frameId);
    assert.equal(final.final, true);
    assert.equal(final.image, undefined);
    assert.equal((await guess(a, final, round.prompt)).state, 'correct');
    const bTask = await getPicture(b);
    assert.equal((await guess(b, bTask, round.prompt)).state, 'correct');
    await until(async () => (await api('status')).round.state === 'finished', 'automatic first frame match settles');
    await evaluate("document.querySelector('#room-tools').open = true");
    await click('#early-outline');
    assert.equal(await evaluate("localStorage.getItem('doodle.earlyOutline')"), 'off');
    await cdp('Page.reload');
    await until(() => evaluate("document.querySelector('#early-outline').checked === false && document.querySelector('#next').textContent === '下一局'"), 'early outline preference survives the reload');
    await api('close');
    console.log('Automatic early outline waits for useful ink, preserves the scheduled clue and uses a single frame.');
  }

  if (only === '--early-frame') {
    await set('#round-duration', '25');
    await nextOnPage();
    assert.equal(await enabled('#send-first-frame'), false);
    await drawOnPage();
    await until(() => enabled('#send-first-frame'), 'early share becomes available after drawing');
    await click('#send-first-frame');
    const [first] = await Promise.all([getPicture(a), getPicture(b)]);
    const { sampleAt: [firstAt, clueAt] } = (await api('status')).round;
    assert.ok(Date.now() < firstAt, 'PNG arrived before the regular sample');
    assert.equal(first.clue, undefined);
    assert.equal(await guess(a, first, '试着猜一猜').then(reply => reply.state), 'wrong');
    await until(async () => !(await enabled('#send-first-frame')), 'early share is single-use');
    await drawOnPage(170);
    await delay(Math.max(0, firstAt + 300 - Date.now()));
    assert.equal((await api('status')).round.frameCount, 1);
    const updated = await a.wait();
    assert.ok(Date.now() >= clueAt);
    assert.ok(updated.clue && updated.image);
    assert.notEqual(updated.frameId, first.frameId);
    assert.equal(updated.nextAttempt, 2);
    assert.equal((await guess(a, updated, '再试一次')).state, 'wrong');
    assert.equal((await guess(a, updated, '最后一次', 3)).state, 'wrong');
    await until(async () => (await text('#score-rows [data-guess-state=attempts_used] .seat-status')) === '机会用完', 'the browser distinguishes an exhausted guesser');
    await skipOnPage();
    console.log('Browser and MCP: human shares the first image early while the next picture and clue merge on schedule.');
  }

  if (only === '--timing') {
    await evaluate(`(() => {
      const originalFetch = fetch;
      const counts = globalThis.sampleAttempts = new Map();
      globalThis.fetch = (url, options) => {
        if (url === '/api/room/frame') {
          const { sample } = JSON.parse(options.body);
          const count = 1 + (counts.get(sample) ?? 0);
          counts.set(sample, count);
          if (count === 1 && (sample === 0 || sample === 'final')) {
            return new Promise((resolve, reject) => {
              options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
            });
          }
        }
        return originalFetch(url, options);
      };
    })()`);
    await set('#round-duration', '20');
    const { round } = await nextOnPage();
    await drawOnPage();
    const [firstA, firstB] = await Promise.all([getPicture(a), getPicture(b)]);
    const delivered = Date.now();
    assert.equal(await evaluate('sampleAttempts.get(0)'), 2);
    assert.equal(firstA.clue, undefined);
    assert.equal((await guess(a, firstA, '猜错')).state, 'wrong');
    const update = a.wait();
    const { sampleAt: [, clueAt] } = (await api('status')).round;
    await delay(Math.max(0, clueAt - Date.now() - 230));
    await drawOnPage(130);
    const combined = await update;
    assert.ok(Date.now() >= clueAt + 200, 'the new stroke has a short settle time before capture');
    assert.equal(combined.state, 'drawing');
    assert.notEqual(combined.frameId, firstA.frameId);
    assert.notEqual(combined.image.data, firstA.image.data);
    assert.equal(combined.clue, (await api('status')).round.clue);
    assert.ok(combined.clue);
    assert.equal(combined.nextAttempt, 2);
    const originalReceipt = await guess(a, firstA, '重发原尝试', 1);
    assert.equal(originalReceipt.state, 'received');
    assert.ok(originalReceipt.canRetryOnSameFrame);
    const outdated = await guess(a, { ...firstA, frameId: combined.frameId }, '不匹配的画面', 2);
    assert.equal(outdated.state, 'stale');
    assert.match(outdated.instructions, /wait_for_room_task/);
    await until(() => enabled('#complete-drawing'), 'can complete after both samples');
    await click('#complete-drawing');
    const final = await a.wait(undefined, undefined, combined.frameId);
    assert.equal(final.state, 'hint');
    assert.equal(final.final, true);
    assert.equal(await evaluate("sampleAttempts.get('final')"), 2);
    assert.equal(final.frameId, combined.frameId);
    assert.equal(final.image, undefined);
    assert.equal((await api('status')).round.frameCount, 2);
    assert.ok(final.deadline - Date.now() > 43_000);
    assert.equal((await guess(a, final, '再猜错')).state, 'wrong');
    assert.equal((await guess(a, final, round.prompt, 3)).state, 'correct');
    const present = async () => (await api('status')).players.find(seat => seat.name === '乙').active;
    await delay(Math.max(0, delivered + 15_000 - Date.now()));
    assert.equal(await present(), true);
    await delay(Math.max(0, delivered + 20_100 - Date.now()));
    assert.equal(await present(), false);
    const resumed = await b.wait();
    assert.equal(await present(), true);
    assert.equal(resumed.state, 'drawing');
    assert.equal(resumed.final, true);
    assert.notEqual(resumed.frameId, firstB.frameId);
    assert.equal(resumed.image.data, combined.image.data);
    assert.equal((await guess(b, resumed, round.prompt)).state, 'correct');
    assert.deepEqual((await api('status')).round.result.scores.map(score => score.points), [2, 1, 3]);
    console.log('Browser and independent MCP clients: ink pause, merged clue and PNG, final notice, three guesses and presence grace passed.');
  }

  if (only === '--timeout') {
    await nextOnPage();
    await skipOnPage();
    const absentRound = await nextOnPage();
    const absentTask = await getTask(a);
    assert.equal(absentTask.state, 'draw');
    const timedOut = await until(async () => {
      const state = await api('status');
      return state.round.result?.reason === 'artist_unavailable' && state;
    }, 'actual artist preparation timeout', 50_000);
    assert.equal(timedOut.round.artist, '甲');
    assert.equal(timedOut.round.roundId, absentRound.round.roundId);
    assert.equal((await batch(a, absentTask, 1)).state, 'stale');
    await until(async () => (await text('#result')) === '画手未能交画', 'browser shows artist timeout');
    const returning = await connect('甲恢复', true, a.playerId);
    const returningTask = returning.wait();
    const secondGuesser = b.wait();
    await until(async () => (await api('status')).players.find(seat => seat.name === '甲').active, 'original MCP seat restored');
    const next = await nextOnPage();
    assert.equal(next.round.artist, '乙');
    assert.equal(next.players.length, 3);
    const bTask = await secondGuesser;
    assert.equal(bTask.state, 'draw');
    assert.equal((await batch(b, bTask, 1)).state, 'accepted');
    const aTask = await returningTask;
    assert.ok(['hint', 'drawing'].includes(aTask.state));
    assert.equal((await guess(returning, aTask, bTask.prompt)).state, 'correct');
    console.log('Browser and independent MCP clients: artist timeout, late ink and original MCP seat recovery passed.');
  }

  if (!only || only === '--undercover') {
    if (!only) {
      await click('#next-settings');
      await evaluate(`(() => { const select = document.querySelector('#game-mode'); select.value = 'undercover'; select.dispatchEvent(new Event('change')); })()`);
      assert.match(await text('#lobby-status'), /有 3 人入房.*至少需要 4 人/);
      assert.equal(await enabled('#next'), false);
    }
    const c = await connect('丙');
    trackFirstWait(c);
    await set('#game-mode', 'undercover');
    await set('#theme', 'music');
    const agents = new Map([['甲', a], ['乙', b], ['丙', c]]);
    const people = ['你', ...agents.keys()];
    const spies = new Set();
    let firstReplay;
    let firstPaintPreview;
    const results = ['escaped', 'guessed', 'caught'];
    for (const [index, expected] of results.entries()) {
      const start = await nextOnPage();
      if (index === 0 && !only) assert.equal((await a.view()).lastMatch.mode, 'relay');
      assert.equal(start.match.modeRounds, 3);
      assert.equal(start.round.number, index + 1);
      if (index === 0) {
        assert.equal((await b.replay({ roundId: start.round.roundId, drawingTurn: 1 })).isError, true);
        assert.ok(!(await b.view({ includeReplayIndex: true })).replayIndex.some(entry => entry.roundId === start.round.roundId));
      }
      if (index === 1) {
        const replayLookup = { roundId: firstReplay.roundId, drawingTurn: 2, includeStrokes: false };
        const previous = await b.replay(replayLookup);
        assert.equal(previous.structuredContent.drawingTurn.name, '甲');
        assert.equal(previous.structuredContent.drawingTurn.strokeCount, 1);
        assert.equal(previous.content[1].mimeType, 'image/png');
        assert.deepEqual((await a.replay(replayLookup)).content[1], previous.content[1]);
        const isolated = await a.replay({ ...replayLookup, drawingTurnMode: 'isolated' });
        assert.notEqual(isolated.content[1].data, previous.content[1].data);
        assert.deepEqual((await b.replay(replayLookup)).content[1], previous.content[1]);
        await until(() => enabled('#match-log-list button'), 'undercover replay remains available in the next round');
        await click('#match-log-list button');
        await until(async () => (await text('#undercover-replay-title')).includes(firstReplay.answer), 'open prior undercover result');
        assert.match(await text('#undercover-replay-note'), /卧底是/u);
        assert.equal(await evaluate("document.querySelector('#undercover-replay-votes').children.length"), 4);
        await evaluate(`(() => {
          const picker = document.querySelector('#undercover-replay-turn');
          picker.value = '2';
          picker.dispatchEvent(new Event('change'));
        })()`);
        assert.match(await evaluate("document.querySelector('#undercover-replay-picture').getAttribute('aria-label')"), /甲/u);
        const [priorX, priorY] = firstReplay.firstPoint;
        const priorPixel = () => evaluate(`Array.from(document.querySelector('#undercover-replay-picture').getContext('2d').getImageData(${priorX}, ${priorY}, 1, 1).data)`);
        assert.deepEqual(await priorPixel(), [174, 185, 204, 255]);
        await click('#undercover-replay-stack');
        assert.deepEqual(await priorPixel(), [0, 0, 0, 0]);
        if (only === '--undercover') {
          await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
          await click('#save-undercover-picture');
          const picture = await until(() => readFile(join(profile, '你画我猜-第1场-卧底第1局-第2棒.png')).catch(() => null), 'archived undercover PNG download');
          assert.equal(picture.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
          assert.equal(picture.readUInt32BE(16), 900);
        }
        await click('#undercover-replay-dialog button');
        if (only === '--undercover') {
          const outsiderRoom = await api('create');
          const outsider = await connect('外部观察者', true, undefined, { code: outsiderRoom.code });
          assert.equal((await outsider.replay(replayLookup)).isError, true);
          await api('close', { hostToken: outsiderRoom.hostToken });
          const shared = await a.post({ text: '看看上一局的补画', replayRoundId: firstReplay.roundId });
          assert.equal(shared.state, 'accepted');
          await until(() => enabled('.comment-replay'), 'undercover recap link in the public chat');
          await click('.comment-replay');
          await until(async () => (await text('#undercover-replay-title')).includes(firstReplay.answer), 'chat reopens undercover recap');
          await click('#undercover-replay-dialog button');
        }
      }
      if (index === 2) {
        await click('#match-log-list button');
        await until(async () => (await text('#undercover-replay-title')).startsWith('第 2 局'), 'undercover review of last settled round');
        assert.equal(await evaluate("document.querySelector('#undercover-replay-dialog [data-replay-round=next]').hidden"), true);
        await click('#undercover-replay-dialog [data-replay-round=previous]');
        await until(async () => (await text('#undercover-replay-title')).includes(firstReplay.answer), 'undercover review of the previous round');
        await click('#undercover-replay-dialog [data-replay-round=next]');
        await until(async () => (await text('#undercover-replay-title')).startsWith('第 2 局'), 'undercover review returns to second round');
        await click('#undercover-replay-dialog button');
      }
      const privateViews = new Map([['你', start.round.secret]]);
      for (const [name, agent] of agents) privateViews.set(name, (await agent.view()).round.secret);
      const spectators = [...privateViews].filter(([, details]) => details.role === 'civilian');
      const stealth = [...privateViews].filter(([, details]) => details.role === 'spy');
      assert.equal(stealth.length, 1);
      assert.equal(spectators.length, 3);
      const [[spy, spyView]] = stealth;
      const answer = spectators[0][1].prompt;
      assert.ok(!spies.has(spy));
      spies.add(spy);
      assert.equal(spyView.prompt, undefined);
      assert.equal(spyView.category, '乐器');
      assert.ok(spectators.every(([, details]) => details.prompt === answer));

      for (let turn = 0; turn < 8; turn++) {
        const round = (await api('status')).round;
        const name = people[turn % people.length];
        assert.equal(round.artist, name);
        assert.equal(round.pass, turn < 4 ? 1 : 2);
        assert.equal(round.canvas.length, turn);
        assert.equal(round.drawingTurns.length, turn);
        if (name === '你') {
          await until(async () => (await text('#result')) === '轮到你补画'
            && (await text('#round-status')).includes('第 ' + round.pass + ' / 2 圈'), 'host undercover turn');
          assert.equal(await text('#prompt'), spy === '你' ? '题目待揭晓' : answer);
          await drawOnPage();
          await until(() => enabled('#activity-submit'), 'host can submit one new stroke');
          await click('#activity-submit');
          await until(async () => {
            const current = (await api('status')).round;
            const error = await text('#game-error');
            assert.ok(!error, error);
            return current.canvas.length === turn + 1;
          }, 'host stroke on shared canvas in round ' + (index + 1) + ' turn ' + (turn + 1), 3_000);
        } else {
          const agent = agents.get(name);
          const task = await getTask(agent);
          assert.equal(task.state, 'undercover_draw');
          assert.equal(task.prompt, name === spy ? undefined : answer);
          assert.equal(task.maxStrokes, 2);
          assert.equal(task.image.mimeType, 'image/png');
          assert.equal(task.voteOptions, undefined);
          if (turn === 1) assert.equal((await agent.send('submit_room_activity', task, { strokes: [...stroke, ...stroke, ...stroke] })).state, 'invalid');
          const ink = turn === 1 ? [Array.from({ length: 80 }, (_, x) => [100 + 4 * x, 90])] : stroke;
          if (only === '--undercover' && index === 0 && turn === 1) {
            const preview = await agent.sendRaw('preview_room_strokes', task, { strokes: ink });
            assert.deepEqual([preview.structuredContent.state, preview.structuredContent.phase, preview.structuredContent.maxStrokes],
              ['preview', 'undercover_draw', 2]);
            assert.equal((await api('status')).round.drawingTurns.length, 1);
            assert.equal((await b.send('preview_room_strokes', task, { strokes: ink })).state, 'stale');
            assert.match(task.instructions, /样式|color/u);
            const styled = [{ points: ink[0], color: 'teal', width: 13 }];
            const styledPreview = await agent.sendRaw('preview_room_strokes', task, { strokes: styled });
            assert.equal(styledPreview.structuredContent.state, 'preview');
            assert.equal(styledPreview.content[1].data, preview.content[1].data);
            const accepted = await agent.sendRaw('submit_room_activity', task, { strokes: styled, includePreview: true });
            assert.deepEqual((await api('status')).round.drawingTurns.at(-1).strokes, ink);
            assert.deepEqual([accepted.structuredContent.state, accepted.structuredContent.usedStrokes], ['accepted', 1]);
            const data = preview.content.find(image => image.type === 'image').data;
            assert.equal(accepted.content.find(image => image.type === 'image').data, data);
            firstPaintPreview = { task, data };
          } else {
            assert.equal((await agent.send('submit_room_activity', task, { strokes: ink })).state, 'accepted');
          }
        }
      }
      await until(async () => (await text('#result')) === '讨论' && await enabled('#activity-submit'), 'discussion form');
      assert.equal(await text('#clock-label'), '讨论剩余');
      assert.match(await text('#draw-clock'), /^0:4[0-5]$/u);
      if (index === 0) {
        assert.equal(await a.comment(start.round.roundId, '大家讨论吧'), 'accepted');
        assert.equal((await b.view()).comments.at(-1).text, '大家讨论吧');
        await api('mute', { muted: true });
        if (firstPaintPreview) {
          const repeat = await a.sendRaw('submit_room_activity', firstPaintPreview.task, { strokes: stroke, includePreview: true });
          assert.equal(repeat.structuredContent.state, 'received');
          assert.equal(repeat.content.find(image => image.type === 'image').data, firstPaintPreview.data);
        }
        const hostFull = (await api('status')).round;
        const { drawingTurns } = hostFull;
        const hostPoll = await pollStatus('', hostToken, { includeUndercoverCanvas: false });
        const hostLean = (await hostPoll.json()).round;
        assert.equal(hostLean.canvas, undefined);
        assert.deepEqual(hostLean.drawingTurns, drawingTurns);
        assert.deepEqual(drawingTurns.flatMap(turn => turn.strokes), hostFull.canvas);
        assert.ok(Buffer.byteLength(JSON.stringify(hostLean)) < Buffer.byteLength(JSON.stringify(hostFull)));
        await until(() => evaluate('strokes.length === 8'), 'browser rebuilds the shared canvas from completed turns');
        assert.deepEqual(drawingTurns.map(turn => [turn.name, turn.pass]), people.concat(people).map((name, i) => [name, i < 4 ? 1 : 2]));
        const full = await b.view();
        assert.deepEqual(full.round.drawingTurns, drawingTurns);
        const compact = await b.view({ includeStrokes: false });
        assert.equal(compact.round.canvas, undefined);
        assert.equal(compact.round.canvasStrokeCount, 8);
        assert.deepEqual(compact.round.drawingTurns, drawingTurns.map(({ strokes, ...turn }) => ({ ...turn, strokeCount: strokes.length })));
        assert.equal(compact.round.secret.role, full.round.secret.role);
        const bytes = value => Buffer.byteLength(JSON.stringify(value));
        assert.ok(bytes(compact.round) < bytes(full.round));
        console.log('Undercover round summary bytes: ' + bytes(compact.round) + ' versus full ' + bytes(full.round));
        const replay = await b.drawingTurn(2);
        assert.deepEqual(replay.structuredContent.drawingTurn, drawingTurns[1]);
        assert.equal(replay.structuredContent.roundId, start.round.roundId);
        const png = replay.content.find(item => item.type === 'image');
        assert.equal(png.mimeType, 'image/png');
        assert.match(png.data, /^iVBORw0KGgo/);
        assert.equal((await b.drawingTurn(9)).isError, true);
        const isolated = await b.drawingTurn(2, 'isolated');
        assert.deepEqual(isolated.structuredContent.drawingTurn, drawingTurns[1]);
        assert.match(isolated.content[0].text, /只显示本次新增笔画/u);
        assert.notEqual(isolated.content.find(item => item.type === 'image').data, png.data);
        assert.equal((await b.replay({ drawingTurnMode: 'isolated' })).isError, true);
        const batch = await b.replay({ drawingTurns: [2, 1, 3, 4, 5, 6, 7, 8] });
        assert.equal(batch.structuredContent.drawingTurns.length, 8);
        assert.deepEqual(batch.structuredContent.drawingTurns.slice(0, 2)
          .map(turn => [turn.number, turn.imageIndex, turn.strokes]), [[2, 0, undefined], [1, 1, undefined]]);
        assert.equal(batch.content.find(item => item.type === 'image').data, isolated.content.find(item => item.type === 'image').data);
        assert.equal((await b.replay({ drawingTurns: [2, 9] })).isError, true);
        assert.equal((await b.replay({ drawingTurn: 1, drawingTurns: [2] })).isError, true);
        const script = join(profile, 'undercover-agent.mjs');
        await writeFile(script, await (await fetch(base + '/doodle-agent.mjs')).text());
        const run = promisify(execFile);
        const { stdout } = await run(process.execPath, [script, base, 'drawing', b.playerId, '2', '--isolated'], { cwd: profile });
        const cliDrawing = JSON.parse(stdout);
        assert.equal(cliDrawing.drawingTurn.name, '甲');
        assert.equal(cliDrawing.drawingTurn.strokeCount, 1);
        assert.equal(cliDrawing.drawingTurn.strokes, undefined);
        assert.deepEqual(await readFile(cliDrawing.imagePaths[0]), Buffer.from(isolated.content.find(item => item.type === 'image').data, 'base64'));
        const batchCli = await run(process.execPath, [script, base, 'drawing', b.playerId, '2,1'], { cwd: profile });
        const cliTurns = JSON.parse(batchCli.stdout);
        assert.deepEqual(cliTurns.drawingTurns.map(turn => turn.imagePath), cliTurns.imagePaths);
        assert.equal(cliTurns.drawingTurns[0].imagePath, cliDrawing.imagePaths[0]);
        const scan = await run(process.execPath, [script, base, 'view', b.playerId, '--summary', '--replays'], { cwd: profile });
        const cliView = JSON.parse(scan.stdout);
        assert.equal(cliView.round.canvas, undefined);
        assert.ok(Array.isArray(cliView.replayIndex));
        await until(() => evaluate("document.querySelector('#drawing-history').open && document.querySelectorAll('.drawing-history-pass').length === 2"), 'both drawing passes visible during discussion');
        assert.deepEqual(await evaluate("[...document.querySelectorAll('.drawing-history-pass button')].map(choice => choice.textContent)"), people.concat(people));
        assert.equal(await evaluate("document.querySelector('#drawing-history-overlay').hidden"), true);
        assert.equal(await enabled('#jump-undercover-history'), true);
        assert.ok(await evaluate("document.querySelector('#drawing-history').getBoundingClientRect().left > document.querySelector('#drawing').getBoundingClientRect().right"));
        await click('#jump-undercover-history');
        assert.equal(await evaluate("document.activeElement === document.querySelector('#drawing-history summary')"), true);
        await click("#drawing-history [data-turn='2']");
        assert.equal(await text('#drawing-history-overlay-label'), '第 1 圈 · 甲');
        assert.equal(await evaluate("document.querySelector('#drawing-history-overlay').hidden"), false);
        assert.equal(await evaluate("document.querySelector('#drawing').getAttribute('aria-hidden')"), 'true');
        const [x, y] = drawingTurns[0].strokes[0][0];
        const previewPixels = () => evaluate(`(() => { const ctx = document.querySelector('#drawing-history-preview').getContext('2d');
          return [Array.from(ctx.getImageData(100, 90, 1, 1).data), Array.from(ctx.getImageData(${x}, ${y}, 1, 1).data)]; })()`);
        assert.deepEqual(await previewPixels(), [[36, 77, 226, 255], [174, 185, 204, 255]]);
        await click('#drawing-history-context');
        assert.deepEqual(await previewPixels(), [[36, 77, 226, 255], [0, 0, 0, 0]]);
        await click('#drawing-history-shared');
        assert.equal(await evaluate("document.querySelector('#drawing-history-overlay').hidden"), true);
        assert.equal(await evaluate("document.querySelector('#drawing').hasAttribute('aria-hidden')"), false);
      }
      await set('#activity-text', index === 0 ? '略过的草稿不应公开' : '留意画面里的形状');
      if (index === 0) {
        assert.equal(await text('#activity-skip'), '略过讨论');
        await click('#activity-skip');
      } else {
        await click('#activity-submit');
      }
      const discussion = await a.wait();
      assert.equal(discussion.state, 'undercover_discuss');
      assert.equal(discussion.drawingTurnCount, 8);
      assert.ok(discussion.remainingSeconds >= 25);
      assert.equal((await a.send('submit_room_activity', discussion, { text: '我看到一条折线' })).state, 'accepted');
      if (index === 0) {
        const optional = await b.wait();
        await writeFile(join(profile, 'discussion-task.json'), JSON.stringify(optional));
        const { stdout } = await promisify(execFile)(process.execPath,
          [join(profile, 'undercover-agent.mjs'), base, 'submit', '@discussion-task.json', '--skip'], { cwd: profile });
        assert.equal(JSON.parse(stdout).state, 'accepted');
        const passing = await c.wait();
        assert.equal((await c.send('submit_room_activity', passing, { text: '冲突参数', skip: true })).state, 'invalid');
        assert.equal((await c.send('submit_room_activity', passing, { skip: true })).state, 'accepted');
        assert.equal((await c.send('submit_room_activity', passing, { skip: true })).state, 'received');
        const voting = (await api('status')).round;
        assert.equal(voting.phase, 'undercover_vote');
        assert.deepEqual(voting.messages.map(message => message.text), ['我看到一条折线']);
      }
      await until(async () => (await api('status')).round.phase === 'undercover_vote', 'discussion expires', 49_000);
      const target = expected === 'escaped' ? spectators[0][0] : spy;
      if (index === 0) {
        assert.equal(await b.comment(start.round.roundId, '禁言中'), 'muted');
        await api('mute', { muted: false });
        await until(async () => (await text('#result')) === '密投', 'voting phase has drawing review');
        assert.equal(await text('#clock-label'), '密投剩余');
        assert.match(await text('#feedback'), /还有 4 人待投/u);
        await click("#drawing-history [data-turn='6']");
        assert.equal(await text('#drawing-history-overlay-label'), '第 2 圈 · 甲');
        if (process.env.DOODLE_CAPTURE_LAYOUT === '1') {
          const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
          await writeFile(resolve('.undercover-review.png'), Buffer.from(data, 'base64'));
        }
        assert.equal(await evaluate("document.querySelector('#drawing-history-context').checked"), false);
        assert.equal(await enabled('#activity-submit'), true);
        assert.equal(await evaluate(`new Set([...document.querySelectorAll('.seat-card')].map(card => card.getBoundingClientRect().top)).size`), 1);
        await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 768, deviceScaleFactor: 1, mobile: false });
        assert.ok(await evaluate("document.querySelector('#activity-submit').getBoundingClientRect().bottom <= innerHeight"));
        await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
        assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
        assert.equal(await evaluate("document.querySelector('#drawing-history-overlay').getBoundingClientRect().height === document.querySelector('#drawing').getBoundingClientRect().height"), true);
        await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 960, deviceScaleFactor: 1, mobile: false });
      }
      for (const name of people) {
        const selected = name === target ? people.find(other => other !== name) : target;
        if (name === '你') {
          await until(async () => (await text('#result')) === '密投' && await enabled('#activity-submit'), 'host secret ballot');
          if (index === 0) {
            assert.equal(await text('#activity-skip'), '弃权');
            await click('#activity-skip');
          } else {
            await set('#activity-vote', selected);
            await click('#activity-submit');
          }
          await until(async () => !(await api('status')).round.task, 'host completed voting');
          const publicView = (await a.view()).round;
          assert.equal(publicView.result, undefined);
          assert.deepEqual(Object.keys(publicView.progress).sort(), ['deadline', 'pending', 'phase']);
          assert.equal(publicView.progress.pending, 3);
          await until(async () => (await text('#feedback')).includes('还有 3 人待投'), 'pending-ballot count updates without disclosing votes');
        } else {
          const agent = agents.get(name);
          const task = await agent.wait();
          assert.equal(task.state, 'undercover_vote');
          assert.equal(task.drawingTurnCount, 8);
          assert.ok(task.remainingSeconds >= 40);
          assert.ok(!task.voteOptions.includes(name));
          assert.equal(task.votes, undefined);
          assert.equal((await agent.send('submit_room_activity', task, { vote: selected })).state, 'accepted');
        }
      }
      if (expected !== 'escaped') {
        const word = expected === 'guessed' ? answer : '错误猜测';
        const round = (await api('status')).round;
        assert.equal(round.phase, 'undercover_guess');
        assert.equal(round.result, undefined);
        if (spy === '你') {
          await until(async () => (await text('#result')) === '卧底反猜' && await enabled('#activity-submit'), 'host counterguess');
          await set('#activity-text', word);
          await click('#activity-submit');
        } else {
          const agent = agents.get(spy);
          const task = await agent.wait();
          assert.equal(task.state, 'undercover_guess');
          assert.equal(task.prompt, undefined);
          assert.equal((await agent.send('submit_room_activity', task, { text: word })).state, 'accepted');
        }
      }
      const final = await until(async () => {
        const state = await api('status');
        return state.round.state === 'finished' && state;
      }, 'undercover result');
      assert.equal(final.round.result.outcome, expected);
      assert.equal(final.round.result.spy, spy);
      assert.equal(final.round.result.answer, answer);
      assert.deepEqual((await b.view()).round.result, final.round.result);
      if (index === 0) {
        assert.equal((await b.view()).comments.at(-1).text, '大家讨论吧');
        assert.equal(final.round.result.scores.find(row => row.name === '你').votedFor, null);
        assert.deepEqual(final.round.absences, []);
        firstReplay = { roundId: final.round.roundId, answer, firstPoint: final.round.drawingTurns[0].strokes[0][0] };
      }
      assert.equal(final.match.state, index === 2 ? 'finished' : 'playing');
      await until(async () => (await text('#feedback')).includes(answer), 'browser reveals the answer');
      console.log('Browser and independent MCP clients: undercover round %d · %s', index + 1, expected);
    }
    await until(() => evaluate(`!document.querySelector('#ranking').hidden`), 'undercover final ranking');
    const final = await b.view();
    assert.equal(await b.comment(final.round.roundId, '卧底画家赛后总结'), 'accepted');
    await until(async () => (await text('#comment-list')).includes('卧底画家赛后总结'), 'undercover post-match chat');
    const receipt = await api('close');
    assert.deepEqual(receipt.report.undercover, { spy: final.round.result.spy, outcome: 'caught' });
    const closed = await b.view();
    assert.equal(closed.state, 'ended');
    assert.deepEqual(closed.leaderboard, final.ranking);
    assert.deepEqual(closed.round.result, final.round.result);
    const archives = (await b.view({ includeReplayIndex: true })).replayIndex.filter(entry => entry.mode === 'undercover');
    assert.equal(archives.length, 3);
    assert.equal(archives[0].roundId, firstReplay.roundId);
    assert.equal(archives[0].drawingTurnCount, 8);
    assert.equal((await b.replay({ roundId: firstReplay.roundId, drawingTurn: 2 })).structuredContent.drawingTurn.name, '甲');
  }
  if (only === '--protocol') {
    const roomRequests = [];
    const legacy = createServer(async (request, response) => {
      if (request.url.startsWith('/api/room/')) {
        roomRequests.push(request.url);
        response.writeHead(404, { 'Content-Type': 'application/json' });
        return response.end('{}');
      }
      const asset = await fetch(new URL(request.url, base));
      response.writeHead(asset.status, { 'Content-Type': asset.headers.get('content-type') });
      response.end(Buffer.from(await asset.arrayBuffer()));
    });
    legacy.listen(0, '127.0.0.1');
    await once(legacy, 'listening');
    try {
      await cdp('Page.navigate', { url: 'http://127.0.0.1:' + legacy.address().port });
      const mismatch = async () => (await text('#room-status'))?.includes('网页与后台版本不一致');
      await until(mismatch, 'old server rejected before room creation');
      assert.equal(await enabled('#create-room'), false);
      assert.equal(await enabled('#next'), false);
      await evaluate(`localStorage.setItem('doodle.hostRoom', JSON.stringify({hostToken: 'old', code: 'old'}))`);
      await cdp('Page.reload');
      await until(async () => roomRequests.length === 2 && await mismatch(), 'saved room on old server blocked');
      assert.deepEqual(roomRequests, ['/api/room/version', '/api/room/version']);
      assert.equal(await evaluate(`JSON.parse(localStorage.getItem('doodle.hostRoom')).hostToken`), 'old');
      console.log('Browser rejected an incompatible server before creating or restoring a room.');
    } finally {
      await new Promise(resolve => legacy.close(resolve));
    }
  }
} finally {
  await Promise.allSettled(clients.map(client => client.close()));
  socket?.close();
  for (const child of [server, chrome]) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 25, retryDelay: 120 });
}
