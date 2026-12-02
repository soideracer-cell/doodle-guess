import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { handleMcp } from './game-mcp.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { openWordbooks } from './wordbooks.mjs';
import {
  authorizeRoomHost, changeClassicQuestion, chooseHostRelayFavorite, closeRoom, completeDrawing, createRoom, endMatch, gameModes, hostClassicReplay, hostCommentChanges, hostRelayReplay, hostUndercoverReplay, maxGuessAttempts, offerRoomFrame, postHumanComment, queueHumanComment, roomStatus, roomStrokes,
  setRoomMute, setSeatAvatar, skipRound, startInk, startRound, submitHumanActivity, submitHumanGuess, waitForHostChange,
} from './rooms.mjs';
import './round-settings.js';

const assetTypes = [
  ['index.html', 'text/html; charset=utf-8'],
  ['style.css', 'text/css; charset=utf-8'],
  ['doodle-agent.mjs', 'text/javascript; charset=utf-8'],
  ...['logo.png', 'seat-stickers.png', 'blank-canvas.png'].map(file => ['assets/' + file, 'image/png']),
  ['assets/lobby-sketchbook.webp', 'image/webp'],
  ...['round-settings.js', 'room-client.js', 'wordbook-client.js', 'game.js', 'normalize-answer.js', 'replay-export.js']
    .map(file => [file, 'text/javascript; charset=utf-8']),
];
const assets = new Map(await Promise.all(assetTypes.map(async ([file, type]) => [
  file, { type, content: await readFile(new URL(file, import.meta.url)) },
])));
const roomPaths = new Set(['create', 'status', 'start', 'end', 'ink', 'complete-ink', 'frame', 'strokes', 'guess', 'skip', 'change-prompt', 'activity', 'comment', 'comment-after-round', 'mute', 'avatar', 'wordbooks', 'classic-replay', 'relay-replay', 'relay-favorite', 'undercover-replay', 'close']
  .map(action => '/api/room/' + action));
const { defaultSeconds, minSeconds, maxSeconds, guessGraceMs, minGuessSeconds, maxGuessSeconds, roomProtocolVersion, defaultLimitedStrokes, minLimitedStrokes, maxLimitedStrokes, relayTransferOptions } = globalThis.doodleRoundSettings;
const pngPrefix = 'data:image/png;base64,';
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const bodyLimit = 3 * 1024 * 1024;
const port = Number(process.env.DOODLE_PORT ?? 4173);
const wordbooks = await openWordbooks(process.env.DOODLE_DATA_DIR ?? fileURLToPath(new URL('./data/', import.meta.url)));

function reply(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > bodyLimit) {
      request.resume();
      throw Object.assign(new Error('提交的数据太大。'), { status: 413 });
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('发送的数据需要是 JSON。'), { status: 400 });
  }
}

function readPng(pngDataUrl) {
  const base64 = typeof pngDataUrl === 'string' && pngDataUrl.startsWith(pngPrefix)
    ? pngDataUrl.slice(pngPrefix.length)
    : '';
  const signature = Buffer.from(base64.slice(0, 12), 'base64').subarray(0, 8);
  if (!pngSignature.equals(signature) || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw Object.assign(new Error('请提交一张 PNG 画布图片。'), { status: 400 });
  }
  return base64;
}

async function sendRoomStatus(body, response) {
  const { hostToken, knownStatus, waitForChange, commentsAfter } = body;
  const chatDelta = commentsAfter !== undefined;
  if (chatDelta && (!Number.isSafeInteger(commentsAfter) || commentsAfter < 0)) {
    return reply(response, 400, { error: '公聊游标无效。' });
  }
  const options = {
    includeRelayReplay: body.includeRelayReplay !== false,
    includeUndercoverCanvas: body.includeUndercoverCanvas !== false,
    includeComments: !chatDelta,
  };
  let status = roomStatus(hostToken, options);
  const payload = () => chatDelta ? { ...status, commentChanges: hostCommentChanges(hostToken, commentsAfter) } : status;
  if (typeof knownStatus !== 'string') return reply(response, 200, payload());
  let json = JSON.stringify(status);
  let tag = createHash('sha256').update(json).digest('base64url');
  const upToDate = () => knownStatus === tag && (!chatDelta || commentsAfter === status.commentSequence);
  if (upToDate() && waitForChange === true) {
    const disconnect = new AbortController();
    const abort = () => disconnect.abort();
    response.once('close', abort);
    try {
      await waitForHostChange(hostToken, disconnect.signal, 850);
    } finally {
      response.off('close', abort);
    }
    if (response.destroyed || response.writableEnded) return;
    status = roomStatus(hostToken, options);
    json = JSON.stringify(status);
    tag = createHash('sha256').update(json).digest('base64url');
  }
  if (upToDate()) {
    response.writeHead(204);
    return response.end();
  }
  response.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Doodle-Status-Tag': tag,
  });
  return response.end(chatDelta ? JSON.stringify(payload()) : json);
}

async function handleRoomRequest(pathname, body, response) {
  const { hostToken, pngDataUrl, sample, strokes, roundId, taskId, text, guess, attempt, after = 0, mode = 'classic',
    durationSeconds = defaultSeconds, rotations = 2, continueMatch, strategy = 'fixed', target = 15, theme = 'mixed', secondaryTheme, limited = false, limitedStrokes = defaultLimitedStrokes, limitedAuction = false, bid,
    modeRounds = 3, playerSeeds = false, relayTransfers = relayTransferOptions[0], hostSpectates = false, onlyCategory = false, postGamePrompt, randomSeed, guessSeconds = guessGraceMs / 1000, guessAttempts = maxGuessAttempts, autoSealAgent = false, vote, skip, messageId, replyTo, replayRoundId, muted } = body ?? {};
  switch (pathname) {
    case '/api/room/create':
      return reply(response, 201, createRoom());
    case '/api/room/status':
      return sendRoomStatus(body, response);
    case '/api/room/classic-replay': {
      const frame = body?.frame ?? 'last';
      if (frame !== 'first' && frame !== 'last' && !(Number.isInteger(frame) && frame >= 1 && frame <= 3)) return reply(response, 400, { error: '画面选择无效。' });
      const replay = hostClassicReplay(hostToken, roundId, frame);
      if (!replay) return reply(response, 404, { error: '这局还没有结算，或回看已不在保留范围内。' });
      return reply(response, 200, replay);
    }
    case '/api/room/relay-replay': {
      const replay = hostRelayReplay(hostToken, roundId, { summary: body.summary === true, chainId: body.chainId });
      return replay ? reply(response, 200, replay)
        : reply(response, 404, { error: '接龙还没有结算，或回放已不在保留范围内。' });
    }
    case '/api/room/relay-favorite':
      return reply(response, 200, chooseHostRelayFavorite(hostToken, roundId, body.chainId));
    case '/api/room/undercover-replay': {
      const replay = hostUndercoverReplay(hostToken, roundId);
      return replay ? reply(response, 200, replay)
        : reply(response, 404, { error: '卧底局还没有结算，或回放已不在保留范围内。' });
    }
    case '/api/room/wordbooks':
      authorizeRoomHost(hostToken);
      if (body.operation === 'save') return reply(response, 200, await wordbooks.save(body));
      if (body.operation === 'open') return reply(response, 200, wordbooks.editorView(body.id, body.fallback === true));
      if (body.operation === 'reload') {
        await wordbooks.reload();
        return reply(response, 200, wordbooks.list(body.onlyNames === true));
      }
      return reply(response, 200, wordbooks.list(body.operation === 'catalog'));
    case '/api/room/frame':
      if (sample !== 0 && sample !== 1 && sample !== 'early' && sample !== 'final') return reply(response, 400, { error: '画面取样时机无效。' });
      return reply(response, 200, { state: offerRoomFrame(hostToken, roundId, sample,
        pngDataUrl === undefined ? undefined : readPng(pngDataUrl), strokes) });
    case '/api/room/start':
      if (continueMatch !== undefined && (!Number.isSafeInteger(continueMatch) || continueMatch < 1)) {
        return reply(response, 400, { error: '续局场次无效。' });
      }
      if (!Number.isInteger(durationSeconds) || durationSeconds < minSeconds || durationSeconds > maxSeconds) {
        return reply(response, 400, { error: '单局时长需要是 ' + minSeconds + ' 到 ' + maxSeconds + ' 秒的整数。' });
      }
      if (!Number.isInteger(guessSeconds) || guessSeconds < minGuessSeconds || guessSeconds > maxGuessSeconds) {
        return reply(response, 400, { error: '封笔猜词时间需要是 ' + minGuessSeconds + ' 到 ' + maxGuessSeconds + ' 秒的整数。' });
      }
      if (!Number.isInteger(guessAttempts) || guessAttempts < 1 || guessAttempts > maxGuessAttempts) {
        return reply(response, 400, { error: '每人猜词次数可选 1 至 ' + maxGuessAttempts + ' 次。' });
      }
      if (!Number.isInteger(rotations) || rotations < 1 || rotations > 20) {
        return reply(response, 400, { error: '大轮数需要是 1 到 20 的整数。' });
      }
      if (!['fixed', 'target', 'endless'].includes(strategy) || !Number.isInteger(target) || target < 1 || target > 999) {
        return reply(response, 400, { error: '请选择有效的结束策略，目标分数应为 1 到 999 的整数。' });
      }
      if (secondaryTheme !== undefined && typeof secondaryTheme !== 'string')
        return reply(response, 400, { error: '请从列表选择轮换词本。' });
      if (postGamePrompt !== undefined && typeof postGamePrompt !== 'boolean')
        return reply(response, 400, { error: '请选择赛后开聊偏好。' });
      if (typeof autoSealAgent !== 'boolean') return reply(response, 400, { error: '请选择是否自动封笔。' });
      if (typeof onlyCategory !== 'boolean') return reply(response, 400, { error: '请选择经典提示规则。' });
      if (typeof hostSpectates !== 'boolean') return reply(response, 400, { error: '请选择房主是否观战。' });
      if (!relayTransferOptions.includes(relayTransfers)) return reply(response, 400, { error: '接龙请选择 4 或 6 次传递。' });
      if (typeof playerSeeds !== 'boolean') return reply(response, 400, { error: '请选择接龙出题方式。' });
      if (!Number.isInteger(limitedStrokes) || limitedStrokes < minLimitedStrokes || limitedStrokes > maxLimitedStrokes)
        return reply(response, 400, { error: '极简挑战允许 ' + minLimitedStrokes + ' 到 ' + maxLimitedStrokes + ' 笔。' });
      if (typeof limitedAuction !== 'boolean') return reply(response, 400, { error: '请选择是否使用极简竞价。' });
      if (typeof limited !== 'boolean') return reply(response, 400, { error: '极简挑战选项无效。' });
      if (!gameModes.includes(mode)) return reply(response, 400, { error: '请选择可用玩法。' });
      if (!Number.isInteger(modeRounds) || modeRounds < 1 || modeRounds > 12) {
        return reply(response, 400, { error: '卧底画家局数需要是 1 到 12 的整数。' });
      }
      return reply(response, 200, startRound(hostToken, durationSeconds, roundId ?? null,
        { mode, modeRounds, playerSeeds, relayTransfers, hostSpectates, onlyCategory, postGamePrompt, guessSeconds, guessAttempts, autoSealAgent, rotations, continueMatch, strategy, target, theme, limited, limitedStrokes, limitedAuction,
          questions: wordbooks.pool(theme), secondaryTheme, secondaryQuestions: secondaryTheme ? wordbooks.pool(secondaryTheme) : undefined }));
    case '/api/room/end':
      return reply(response, 200, endMatch(hostToken, roundId));
    case '/api/room/ink':
      return reply(response, 200, startInk(hostToken, roundId, strokes));
    case '/api/room/complete-ink':
      return reply(response, 200, completeDrawing(hostToken, roundId));
    case '/api/room/strokes': {
      if (after !== 0 && after !== 1 && after !== 2) return reply(response, 400, { error: '笔画批次无效。' });
      const drawing = roomStrokes(hostToken, roundId, after);
      return drawing
        ? reply(response, 200, drawing)
        : reply(response, 410, { error: '本轮已结束，请开新一轮。' });
    }
    case '/api/room/guess': {
      if (typeof guess !== 'string' || !guess.trim() || guess.length > 60) {
        return reply(response, 400, { error: '请输入 1 至 60 个字符。' });
      }
      if (!Number.isInteger(attempt) || attempt < 1 || attempt > maxGuessAttempts) {
        return reply(response, 400, { error: '猜测次数无效。' });
      }
      return reply(response, 200, submitHumanGuess(hostToken, roundId, attempt, guess));
    }
    case '/api/room/change-prompt':
      return reply(response, 200, changeClassicQuestion(hostToken, roundId));
    case '/api/room/skip':
      return reply(response, 200, skipRound(hostToken, roundId));
    case '/api/room/activity':
      if (skip !== undefined && typeof skip !== 'boolean') return reply(response, 400, { error: '请确认是否略过当前任务。' });
      return reply(response, 200, { state: submitHumanActivity(hostToken, roundId, taskId, { text, strokes, vote, randomSeed, bid, skip }) });
    case '/api/room/comment':
      return reply(response, 200, { state: postHumanComment(hostToken, roundId, text, messageId, replyTo, replayRoundId) });
    case '/api/room/comment-after-round':
      return reply(response, 200, queueHumanComment(hostToken, roundId, text, messageId, replyTo, replayRoundId));
    case '/api/room/avatar':
      return reply(response, 200, setSeatAvatar(hostToken, body.name, body.avatar));
    case '/api/room/mute':
      return reply(response, 200, setRoomMute(hostToken, muted));
    case '/api/room/close': {
      const report = closeRoom(hostToken);
      if (!report) return reply(response, 200, {});
      const { matchNumber, completed, mode, complete, leaderboard, lastResult, history } = report;
      const summary = { matchNumber, completed, mode, complete, leaderboard, history, answer: lastResult?.answer };
      if (mode === 'relay' && report.round?.replay) {
        const chains = report.round.replay;
        summary.relay = { total: chains.length, completed: chains.filter(chain => !chain.stoppedAt).length,
          restored: chains.filter(chain => chain.restored).length };
      }
      if (mode === 'undercover' && lastResult) summary.undercover = { spy: lastResult.spy, outcome: lastResult.outcome };
      return reply(response, 200, { report: summary });
    }
  }
}

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  const { host, origin } = request.headers;
  const listeningPort = server.address().port;
  const loopback = host === '127.0.0.1:' + listeningPort || host === 'localhost:' + listeningPort;
  if (!loopback || (origin && origin !== 'http://' + host)) {
    return reply(response, 403, { error: '仅接受来自本机游戏页面或 MCP 客户端的请求。' });
  }
  response.setHeader('X-Doodle-Room-Protocol', String(roomProtocolVersion));

  const pathname = request.url.split('?')[0];
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  try {
    if (request.method === 'GET') {
      const asset = assets.get(file);
      if (asset) {
        if (file === 'doodle-agent.mjs') response.setHeader('Content-Disposition', 'attachment; filename="doodle-agent.mjs"');
        response.writeHead(200, { 'Content-Type': asset.type });
        return response.end(asset.content);
      }
      if (pathname === '/api/room/version') return reply(response, 200, { roomProtocolVersion, instance: process.env.DOODLE_INSTANCE });
    }
    if (pathname !== '/mcp' && !roomPaths.has(pathname)) {
      return reply(response, 404, { error: '找不到这个地址。' });
    }
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      if (pathname === '/mcp') {
        return reply(response, 405, {
          jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed' },
        });
      }
      return reply(response, 405, { error: '请用 POST 请求房间。' });
    }
    if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
      return reply(response, 415, { error: '发送的数据需要是 JSON。' });
    }
    const body = await readJson(request);
    if (response.destroyed) return;
    if (pathname === '/mcp') return await handleMcp(request, response, body);
    return await handleRoomRequest(pathname, body, response);
  } catch (error) {
    if (response.destroyed || response.headersSent) return;
    reply(response, error.status ?? 500, { error: error.status ? error.message : '本地游戏服务暂时无法完成请求。' });
  }
});

export async function startServer(requestedPort = port) {
  await new Promise((ready, fail) => {
    const onListen = () => {
      server.removeListener('error', onError);
      ready();
    };
    const onError = error => {
      server.removeListener('listening', onListen);
      fail(error);
    };
    server.once('error', onError);
    server.once('listening', onListen);
    server.listen(requestedPort, '127.0.0.1');
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  console.log('游戏 ' + url + '/');
  console.log('MCP  ' + url + '/mcp');
  return url;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await startServer();
