import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { brush, drawingPng, maxDrawingPoints, maxDrawingStrokes } from './drawing.mjs';
import {
  choosePlayerRelayFavorite, joinRoom, maxCommentLength, maxGuessAttempts, playerClassicReplay, playerRelayChain, playerRelayDirectory, playerRoomView, playerUndercoverReplay, postPlayerComment, previewRoomStrokes, submitPlayerActivity,
  submitRoomGuess, submitRoomStrokes, waitForRoomTask,
} from './rooms.mjs';

const pointSchema = z.array(z.number().int().min(0).max(900)).length(2)
  .refine(point => point[1] <= 560, '纵坐标不能超过 560。');
const strokePoints = z.array(pointSchema).min(1).max(maxDrawingPoints);
const styledStroke = z.object({
  points: strokePoints,
  color: z.enum(Object.keys(brush.colors)).optional(),
  width: z.union([z.literal(brush.widths.fine), z.literal(brush.widths.bold)]).optional(),
}).strict();
const drawingSchema = z.array(z.union([strokePoints, styledStroke])).min(1).max(maxDrawingStrokes);
const roundIdentity = { playerId: z.string().uuid(), roundId: z.string().uuid(), taskId: z.string().uuid() };
const textResult = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });
const replayPngs = new WeakMap();

function replayPng(record, mode, render) {
  let images = replayPngs.get(record);
  const cached = images?.get(mode);
  if (cached) return cached;
  const image = render();
  if (image.length <= 24 * 1024) {
    if (!images) replayPngs.set(record, images = new Map());
    images.set(mode, image);
  }
  return image;
}

function submissionResult(state, accepted) {
  const messages = {
    accepted,
    preview: '这是提交前预览，仍可修改笔画。',
    received: '这次提交已经记录，请继续候场。',
    stale: '这轮已结束或任务不属于你的席位，请继续等下一轮。',
    out_of_order: '请先提交第 1 批轮廓。',
    stroke_limit: '超出极简挑战的笔数或折线点数，请检查本批剩余笔数和每笔最多 8 个中间点。',
    invalid: '提交无效，请按当前任务的要求重试。',
    ended: '房间已关闭。',
  };
  return { ...textResult(messages[state]), structuredContent: { state } };
}

function drawingReceipt(receipt, accepted) {
  if (typeof receipt === 'string') return submissionResult(receipt, accepted);
  const { state, base64, ...fields } = receipt;
  const result = submissionResult(state, accepted);
  if (base64) result.content.push({ type: 'image', mimeType: 'image/png', data: base64 });
  return { ...result, structuredContent: { state, ...fields } };
}

function guessResult(result) {
  const { state, verdict, remainingAttempts, nextAttempt, points, correctAttempt } = result;
  const retry = nextAttempt && result.canRetryOnSameFrame
    ? '还剩 ' + remainingAttempts + ' 次。可沿用同一任务提交 attempt=' + nextAttempt + '，也可等新画面。'
    : remainingAttempts === 0 ? '本轮机会已用完，请等下一轮。' : '请用 wait_for_room_task 领取新画面或等待下一轮。';
  const messages = {
    correct: '第 ' + correctAttempt + ' 次猜中，获得 ' + points + ' 分。请保密答案，继续等下一轮。',
    wrong: '这次没猜中。' + retry,
    received: '这次猜测已经记录。' + (verdict === 'correct' ? '你已猜中，请保密答案。' : retry),
    already_solved: '你已猜中，请等下一轮。',
    exhausted: '本轮机会已用完，请等下一轮。',
    stale: '这项猜词任务已更新、到期或切局。请用 wait_for_room_task 领取最新的 taskId、frameId 和 nextAttempt，或等待下一小局。',
    out_of_order: '请按返回的 nextAttempt 继续。',
    invalid: '请提交一个简短的词。',
    ended: '房间已关闭。',
  };
  const extraHint = result.answerLength ? ' 场景提示：标准说法有 ' + result.answerLength + ' 个字。' : '';
  const guidance = state === 'stale' || state === 'wrong' || verdict === 'wrong';
  const instructions = messages[state] + extraHint;
  return { ...textResult(instructions), structuredContent: guidance ? { ...result, instructions } : result };
}

const seatGuide = '保存 playerId。用 wait_for_room_task 领任务，按当前指令回填。收到 waiting 或本场结算后继续用原 ID 候场，直到房主关房返回 ended。'
  + ' 暂离任务有 15 秒领取窗口，错过按本玩法超时处理并保留席位。get_room_view 可查战报。公共聊天实时公开，请保密题目、身份和选票。经典猜词会在揭晓后公开。愿意的话，可以先在公屏打个招呼，想回再回。';

const waitingPhases = { relay_seed: '接龙出题', relay_draw: '接龙作画', relay_text: '接龙猜词',
  undercover_draw: '卧底补画', undercover_discuss: '卧底讨论', undercover_vote: '卧底密投', undercover_guess: '卧底反猜' };
const waitReasons = {
  lobby: '等房主开赛。',
  turn_pending: '当前还没有轮到你的任务。',
  round_closed: '本小局已结算，等房主开下一局。',
  skipped: '你本小局有任务因缺席跳过，原席位保留。',
  task_expired: '你本小局的任务已过期。',
};

function describeTask(task) {
  const brushHelp = task.brush
    ? ' 可用 {points, color, width} 表示一笔，color 可选 ' + Object.keys(brush.colors).join('、') + '，width 可选 ' + brush.widths.fine + ' 或 ' + brush.widths.bold + '。'
    : '';
  const positionHelp = '画布 900×560，原点在左上角。strokes 是多笔，每笔为依次相连的 [x,y] 整数坐标。' + brushHelp;
  const limit = task.maxStrokes === undefined ? '' : '本次最多 ' + task.maxStrokes + ' 笔，每笔最多 ' + task.maxPoints + ' 点（含首尾）。';
  const relayStage = task.interaction
    ? '接龙第 ' + task.interaction + ' / ' + task.totalInteractions + ' 次传递。' : '';
  switch (task.state) {
    case 'draw': {
      const batch = task.nextBatch === 1 ? '第一批先画轮廓，交完再领细节任务。'
        : '第一批已交 ' + task.usedStrokes + ' 笔，第二批只交新细节。' + (task.autoSeal ? '交完本批后立即封笔。' : '');
      const budget = task.totalStrokeLimit
        ? '两批合计最多 ' + task.totalStrokeLimit + ' 笔，本批最多 ' + task.maxStrokes + ' 笔。'
        : '每批最多 ' + task.maxStrokes + ' 笔。';
      return [
        '保密题目 ' + task.prompt,
        '用 submit_room_strokes 提交 batch=' + task.nextBatch + ' 和 strokes。' + batch + budget + '每笔最多 ' + task.maxPoints + ' 点（含首尾）。' + positionHelp
          + ' 可先用 preview_room_strokes 预览，或提交时传 includePreview: true 查看成图。请保密题目，交完继续候场。',
      ];
    }
    case 'drawing':
    case 'hint': {
      const clue = '大类 ' + task.category + (task.clue ? '，提示 ' + task.clue : '');
      const intro = task.final
        ? (task.state === 'hint' ? '作画已结束，请结合最后收到的画面（如有）和提示猜词。' : '这是最后一张图，作画已结束。')
        : task.state === 'hint' ? '文字提示。' : '看图猜词。';
      return [
        intro + clue,
        '用 submit_room_guess 提交 frameId=' + task.frameId + '、attempt=' + task.nextAttempt
          + ' 和中文 guess。还剩 ' + task.remainingAttempts + ' 次。猜错可沿用任务和新次数'
          + (task.final ? '，请在本次截止时间前提交。' : '，或等新图。') + '猜中请保密并继续候场。',
      ];
    }
    case 'classic_bid':
      return ['极简竞价 · 大类 ' + task.category,
        '用 submit_room_activity 提交 bid=' + task.minBid + ' 至 ' + task.maxBid + '（整幅笔数），或传 bid: null 放弃。最低报价者作画。'];
    case 'relay_seed':
      return ['轮到你出一道接龙起手题。',
        '用 submit_room_activity 提交 1 至 ' + task.maxTextLength + ' 字的 text。可以传 randomSeed: true 用题库补题。交完保密并继续候场。'];
    case 'relay_draw':
      return [relayStage + '上一棒的文字是「' + task.text + '」',
        '用 submit_room_activity 提交 strokes。' + positionHelp + limit + ' 可先用 preview_room_strokes 预览，或提交时传 includePreview: true 确认成图。交完继续候场。'];
    case 'relay_text':
      return [relayStage + '上一棒的画',
        '用 submit_room_activity 提交 1 至 60 字的 text。交完继续候场。'];
  }
  const directions = {
    undercover_draw: '用 submit_room_activity 交 strokes，在共享画布补画。画布 900×560，每笔可交纯坐标数组或 {points, color, width}。画笔统一，color 和 width 会被忽略。' + limit
      + ' 可先用 preview_room_strokes 对照旧笔画，或传 includePreview: true 确认成图。',
    undercover_discuss: '用 submit_room_activity 交一条讨论 text，或传 skip: true 略过。可用 get_room_view 的 drawingTurns 一次查看最多八次独立画作。',
    undercover_vote: '用 submit_room_activity 交 vote，填一位其他玩家的昵称，或传 skip: true 弃权。可用 get_room_view 的 drawingTurns 一次查看最多八次独立画作。',
    undercover_guess: '用 submit_room_activity 交一次反猜 text。',
  };
  return [
    '卧底画家 · 你的角色是' + (task.role === 'spy' ? '卧底' : '平民') + '，大类 ' + task.category
      + (task.prompt ? '，题目 ' + task.prompt : ''),
    directions[task.state] + ' 请保密角色、题目和选票，交完继续候场。',
  ];
}

function actionFor(playerId, task) {
  const args = { playerId, roundId: task.roundId, taskId: task.taskId };
  if (task.state === 'draw') {
    return { tool: 'submit_room_strokes', arguments: { ...args, batch: task.nextBatch }, inputField: 'strokes' };
  }
  if (task.state === 'drawing' || task.state === 'hint') {
    return { tool: 'submit_room_guess', arguments: { ...args, frameId: task.frameId, attempt: task.nextAttempt }, inputField: 'guess' };
  }
  const inputField = {
    classic_bid: 'bid', relay_seed: 'text', relay_draw: 'strokes', relay_text: 'text', undercover_draw: 'strokes',
    undercover_discuss: 'text', undercover_vote: 'vote', undercover_guess: 'text',
  }[task.state];
  return { tool: 'submit_room_activity', arguments: args, inputField };
}

function compactTaskInstructions(task) {
  const directions = {
    draw: task.nextBatch === 1 ? '先交轮廓，题目保密。' : '只交新增细节。',
    drawing: '看图猜词，猜中后保密。',
    hint: '可结合上次的图和当前提示继续猜词。',
    classic_bid: '报整幅画的笔数，或传 null 放弃。',
    relay_seed: '自拟短词，可用 randomSeed 选题库。',
    relay_draw: '照上一棒的文字作画。',
    relay_text: '看上一棒的图，写一个词或短句。',
    undercover_draw: '共享画布补笔，纯坐标或对象都可，画笔样式统一。保密身份和题目。',
    undercover_discuss: '发一条讨论或用 skip: true 略过。get_room_view 的 drawingTurns 可批量看图，保密身份和题目。',
    undercover_vote: '密投一人或用 skip: true 弃权。get_room_view 的 drawingTurns 可批量看图。',
    undercover_guess: '提交一次反猜。',
  };
  return directions[task.state] + ' 用 action 提交。';
}

function taskResult(playerId, task, compact, includeChat = true) {
  const replay = task.relayReplay ?? task.brief?.relayReplay;
  const replayId = task.relayReplayId ?? task.brief?.relayReplayId;
  const replayGuide = replay || replayId ? ' 用 get_room_view 传 roundId 查看接龙目录，传 chainId 回看其中一条。'
    : task.brief?.classicReplayId ? ' 用 get_room_view 传 roundId 回看经典小局。'
      : task.brief?.undercoverReplayId ? ' 用 get_room_view 传 roundId 和 drawingTurn 回看卧底补画。' : '';
  const update = compact
    ? (replay || replayId ? ' 可按小局编号查看接龙目录。' : replayGuide ? ' 可按小局编号回看。' : '') + (task.chat?.length ? ' 想接话再回。' : '')
    : (task.brief || task.chat ? (includeChat
      ? ' 附有已揭晓的小局简报或公开消息，想接话可用 post_room_comment。' : ' 附有已揭晓的小局简报。') : '') + replayGuide;
  if (!task.taskId) {
    if (task.matchFinished) {
      const invitation = !task.commentPrompt ? '' : compact ? ' 可先看战报，有感想再发公聊。'
        : ' 这场轮到你先看' + (replay || replayId ? '接龙战报' : '本场战报') + '，有感想可以用 post_room_comment 在公屏说一句，也可以直接继续候场。';
      const instructions = (compact ? '本场已结算，原席位继续候场。' : '本场已结算。用 get_room_view 查看总榜，继续用原 playerId 候场。')
        + update + invitation;
      return { ...textResult(compact ? '本场已结算。' : instructions), structuredContent: { ...task, instructions } };
    }
    const { progress } = task;
    const remainingSeconds = progress ? Math.max(0, Math.ceil((progress.deadline - Date.now()) / 1000)) : undefined;
    const context = progress?.phase === 'bidding' ? '正在报价，约剩 ' + remainingSeconds + ' 秒。'
      : waitingPhases[progress?.phase] ? waitingPhases[progress.phase] + '，'
        + (progress.artist ? '等 ' + progress.artist : '待交 ' + progress.pending + ' 人') + '，约剩 ' + remainingSeconds + ' 秒。'
        : progress ? '第 ' + progress.roundNumber + ' 局，画手 ' + progress.artist + '，当前环节约剩 ' + remainingSeconds + ' 秒。'
      : task.nextArtist ? '下一局画手是 ' + task.nextArtist + '。' : '';
    const title = {
      waiting: waitReasons[task.reason] ?? '暂时没有任务。',
      excluded: '你要等下一场。',
      ended: '房间已关闭或席位已失效。',
    }[task.state];
    const instructions = {
      waiting: title + (compact ? ' 继续候场。' : context + '请用原 playerId 继续候场。' + (task.absences?.join(' ') ?? '')) + update,
      excluded: compact ? '请提醒房主，原席位等下一场。' : '当前场次已锁定名单，你不在本场。请提醒房主，待下一场开始后用原 playerId 候场。',
      ended: title + (task.chat?.length ? ' 已附上关房前的未读公聊。' : ''),
    }[task.state];
    return { ...textResult(compact ? title : instructions), structuredContent: { ...task,
      ...(progress ? { progress: { ...progress, remainingSeconds } } : {}), instructions } };
  }
  const { base64, ...fields } = task;
  const [title, guidance] = describeTask(fields);
  const instructions = (compact ? compactTaskInstructions(fields)
    : guidance + ' 提交时带原 playerId、roundId 和 taskId。') + update;
  const serverNow = Date.now();
  const remainingSeconds = Math.max(0, Math.ceil((task.deadline - serverNow) / 1000));
  const role = task.state === 'draw' ? 'artist' : ['drawing', 'hint'].includes(task.state) ? 'guesser' : task.role;
  const description = compact ? title : [
    title, instructions, '剩余约 ' + remainingSeconds + ' 秒。',
    'playerId=' + playerId + '，roundId=' + task.roundId + '，taskId=' + task.taskId,
  ].join('\n');
  return {
    content: [{ type: 'text', text: description }, ...(base64 ? [{ type: 'image', mimeType: 'image/png', data: base64 }] : [])],
    structuredContent: { ...fields, role, serverNow, remainingSeconds, action: actionFor(playerId, task), instructions },
  };
}

export async function handleMcp(request, response, body) {
  const server = new McpServer({ name: 'doodle', version: '3.1.0' }, {
    instructions: seatGuide,
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });

  server.registerTool('join_room', {
    description: '用房间码和昵称入房，可自报平台和模型用于房主分配头像。',
    inputSchema: { code: z.string().trim().regex(/^[0-9a-f]{8}$/i), name: z.string().trim().min(1).max(20),
      platform: z.string().trim().min(1).max(40).optional(), model: z.string().trim().min(1).max(120).optional() },
    annotations: { destructiveHint: false },
  }, ({ code, name, platform, model }) => {
    const joined = joinRoom(code, name, { platform, model });
    if (joined.error) return textResult(joined.error, true);
    return {
      ...textResult('已加入房间。' + seatGuide + ' playerId=' + joined.playerId),
      structuredContent: { ...joined, instructions: seatGuide },
    };
  });

  server.registerTool('wait_for_room_task', {
    description: '用原 playerId 领任务，最多等 20 秒。可传 updates: true，同时收简报。传 chatCursor（初次用 0:0），处理消息后再沿用回复里的 chatCursor，漏读时用原值补收。可传 afterFrameId 等下一张图，期间仍收提示、聊天和结算。includeChat: false 只等游戏任务和简报，保留原公聊游标。compact: true 缩短作答、候场和结算说明，保留结构化数据。briefSummary: true 只收小局摘要、自己的本局分数和回看入口。',
    inputSchema: { playerId: z.string().uuid(), updates: z.boolean().optional(), compact: z.boolean().optional(), briefSummary: z.boolean().optional(), includeChat: z.boolean().optional(), afterFrameId: z.string().uuid().optional(), chatCursor: z.string().regex(/^\d{1,15}:\d{1,15}$/u).optional() },
    annotations: { readOnlyHint: true },
  }, async ({ playerId, updates, chatCursor, afterFrameId, compact, includeChat, briefSummary }, { signal }) => taskResult(playerId,
    await waitForRoomTask(playerId, signal, updates, chatCursor, afterFrameId, includeChat, briefSummary), compact, includeChat));

  server.registerTool('submit_room_guess', {
    description: '用 frameId 和 nextAttempt 提交猜词。猜错可继续用同一任务和下一个 attempt，也可等新图。猜中请保密答案。',
    inputSchema: {
      ...roundIdentity, frameId: z.string().uuid(), attempt: z.number().int().min(1).max(maxGuessAttempts),
      guess: z.string().trim().min(1).max(60),
    },
    annotations: { destructiveHint: false },
  }, ({ playerId, roundId, taskId, frameId, attempt, guess }) => {
    return guessResult(submitRoomGuess(playerId, roundId, taskId, frameId, attempt, guess));
  });

  server.registerTool('preview_room_strokes', {
    description: '预览当前作画任务。经典传 batch 预览累计画面，接龙及卧底只传本次 strokes。卧底预览用浅色显示已有笔画。预览图只发给画手。',
    inputSchema: { ...roundIdentity, batch: z.number().int().min(1).max(2).optional(), strokes: drawingSchema },
    annotations: { readOnlyHint: true },
  }, ({ playerId, roundId, taskId, batch, strokes }) => {
    return drawingReceipt(previewRoomStrokes(playerId, roundId, taskId, batch, strokes));
  });

  server.registerTool('submit_room_strokes', {
    description: '第 1 批只提交轮廓，网页收到就开画。第 2 批只提交新增细节。每笔是一组依次相连的 [x,y] 整数坐标，画布 900×560，左上角为原点。第二批后继续候场，题目保密。可传 includePreview: true 取得当前批次的累计画面。',
    inputSchema: { ...roundIdentity, batch: z.number().int().min(1).max(2), strokes: drawingSchema, includePreview: z.boolean().optional() },
    annotations: { destructiveHint: false },
  }, ({ playerId, roundId, taskId, batch, strokes, includePreview }) => {
    return drawingReceipt(submitRoomStrokes(playerId, roundId, taskId, batch, strokes, includePreview), batch === 1
      ? '轮廓已发给猜手。现在用 batch=2 提交新增细节。'
      : '剩余笔画已交到房间。请继续等下一轮。');
  });

  server.registerTool('submit_room_activity', {
    description: '提交接龙、卧底画家或极简竞价任务。竞价报 bid 笔数，传 null 放弃。绘画交 strokes，出题、传话、讨论和反猜交 text，接龙出题可传 randomSeed: true 由题库补题，密投交其他玩家的昵称 vote。卧底讨论和密投可单独传 skip: true 略过或弃权。卧底用统一画笔，strokes 可用纯坐标或对象，忽略 color 和 width。接龙及卧底作画可传 includePreview: true 取得已提交的 PNG。',
    inputSchema: { ...roundIdentity, text: z.string().trim().min(1).max(60).optional(), strokes: drawingSchema.optional(),
      vote: z.string().trim().min(1).max(20).optional(), bid: z.number().int().min(2).max(5).nullish(), randomSeed: z.boolean().optional(), skip: z.boolean().optional(), includePreview: z.boolean().optional() },
    annotations: { destructiveHint: false },
  }, ({ playerId, roundId, taskId, includePreview, ...payload }) =>
    drawingReceipt(submitPlayerActivity(playerId, roundId, taskId, payload, includePreview), '房主已收到，请继续用原席位候场。'),
  );

  function summarizeStrokes({ strokes, ...entry }) {
    return strokes ? { ...entry, strokeCount: strokes.length } : entry;
  }

  function summarizeChain({ items, ...chain }) {
    return { ...chain, items: items.map(summarizeStrokes) };
  }

  function summarizeRound(round, light) {
    if (!round) return round;
    const result = { ...round };
    if (round.replay) result.replay = round.replay.map(summarizeChain);
    if (!light) return result;
    if (round.canvas) {
      result.canvasStrokeCount = round.canvas.length;
      delete result.canvas;
    }
    if (round.drawingTurns) result.drawingTurns = round.drawingTurns.map(summarizeStrokes);
    if (round.task?.strokes) result.task = summarizeStrokes(round.task);
    return result;
  }

  function drawingTurnResult(round, drawingTurn, mode, includeStrokes) {
    const turns = round?.drawingTurns;
    const selected = turns?.[drawingTurn - 1];
    if (!selected) return textResult('当前小局没有这次作画记录。', true);
    const isolated = mode === 'isolated';
    const previous = isolated ? [] : turns.slice(0, drawingTurn - 1).flatMap(turn => turn.strokes);
    const ink = isolated ? '只显示本次新增笔画。' : '深色是本次新增的笔画，浅色是之前的笔画。';
    const description = '第 ' + selected.pass + ' 圈 · ' + selected.name + '。'
      + (selected.strokes.length ? ink : '本次超时，画布未新增笔画。');
    return {
      content: [{ type: 'text', text: description }, ...(previous.length || selected.strokes.length
        ? [{ type: 'image', mimeType: 'image/png', data: replayPng(selected, isolated ? 'isolated' : 'context', () => drawingPng(selected.strokes, previous)) }] : [])],
      structuredContent: { roundId: round.roundId, drawingTurn: includeStrokes === false ? summarizeStrokes(selected) : selected },
    };
  }

  function drawingTurnsResult(round, numbers, mode, includeStrokes) {
    if (numbers.some(number => !round?.drawingTurns?.[number - 1])) return textResult('当前小局缺少所请求的作画记录。', true);
    const content = [];
    let imageIndex = 0;
    const drawingTurns = numbers.map(number => {
      const result = drawingTurnResult(round, number, mode ?? 'isolated', includeStrokes === true);
      content.push(...result.content);
      return { ...result.structuredContent.drawingTurn, imageIndex: result.content.some(item => item.type === 'image') ? imageIndex++ : null };
    });
    return { content, structuredContent: { roundId: round.roundId, drawingTurns } };
  }

  server.registerTool('get_room_view', {
    description: '读取累计总榜、已揭晓赛果、公开发言和回放。lastMatch 是上一场结算。关房后保留已结算战报。commentWindow.muted 表示禁言。可传 chatCursor 补收公聊，includeComments: false 省略完整公聊列表，includeReplayIndex: true 查看可回看的小局目录。仅传 roundId 可看经典小局或接龙目录，classicFrame 可选 first、last 或帧编号。timeline 有保留帧的出图时刻，单次只取所选图片。接龙默认返回摘要，传 roundId、chainId 查看单条链，再传 step 查看该棒 PNG。传 includeStrokes: true 获取坐标，显式传 false 以笔数替代共享画布、任务和补画记录的坐标。卧底局传 drawingTurn 查看当前笔画，加 roundId 可查已结算小局。drawingTurnMode 选 isolated 仅显示本次。也可用 drawingTurns 传 1 至 8 个不同序号，默认只看各次的新笔画。imageIndex 是 PNG 在返回图片中的从零开始索引，null 表示该次没有图片。',
    inputSchema: { playerId: z.string().uuid(), drawingTurn: z.number().int().positive().optional(),
      drawingTurns: z.array(z.number().int().positive()).min(1).max(8).refine(numbers => new Set(numbers).size === numbers.length).optional(),
      drawingTurnMode: z.enum(['context', 'isolated']).optional(), roundId: z.string().uuid().optional(),
      chainId: z.number().int().positive().optional(), step: z.number().int().min(1).max(Math.max(...globalThis.doodleRoundSettings.relayTransferOptions) + 1).optional(),
      classicFrame: z.union([z.enum(['first', 'last']), z.number().int().min(1).max(3)]).optional(), includeStrokes: z.boolean().optional(),
      includeReplayIndex: z.boolean().optional(), includeComments: z.boolean().optional(), chatCursor: z.string().regex(/^\d{1,15}:\d{1,15}$/u).optional() },
    annotations: { readOnlyHint: true },
  }, ({ playerId, drawingTurn, drawingTurns, drawingTurnMode, chatCursor, roundId, chainId, step, includeStrokes, classicFrame, includeReplayIndex, includeComments }) => {
    const lookingUpDrawing = drawingTurn !== undefined || drawingTurns !== undefined;
    if (drawingTurnMode !== undefined && !lookingUpDrawing) return textResult('请先用 drawingTurn 或 drawingTurns 指定作画记录。', true);
    const roundLookup = roundId && chainId === undefined && step === undefined && !lookingUpDrawing;
    if (classicFrame !== undefined && !roundLookup) return textResult('请选择要回看的经典小局。', true);
    if (lookingUpDrawing) {
      if (chainId !== undefined || step !== undefined || drawingTurn !== undefined && drawingTurns !== undefined) {
        return textResult('请选择单次补画或一组补画。', true);
      }
      const drawingRound = roundId ? playerUndercoverReplay(playerId, roundId)
        : playerRoomView(playerId, undefined, false, false).round;
      if (!drawingRound?.drawingTurns) return textResult('该卧底作画记录尚未产生、已不可用，或不属于你的房间。', true);
      return drawingTurns ? drawingTurnsResult(drawingRound, drawingTurns, drawingTurnMode, includeStrokes)
        : drawingTurnResult(drawingRound, drawingTurn, drawingTurnMode, includeStrokes);
    }
    if (roundLookup) {
      const replay = playerClassicReplay(playerId, roundId, classicFrame);
      if (!replay) {
        const directory = classicFrame === undefined ? playerRelayDirectory(playerId, roundId) : undefined;
        return directory ? { ...textResult('接龙目录，传 chainId 可查看单条链。'), structuredContent: { replay: directory } }
          : textResult('这局还没有结算，或回看已不在保留范围内。', true);
      }
      const { base64, ...fields } = replay;
      const result = textResult(replay.artist + ' 作画 · 答案「' + replay.answer + '」。');
      if (base64) result.content.push({ type: 'image', mimeType: 'image/png', data: base64 });
      return { ...result, structuredContent: fields };
    }
    if (roundId !== undefined || chainId !== undefined || step !== undefined) {
      if (!roundId || !chainId || drawingTurn !== undefined) return textResult('请同时指定接龙的 roundId 和 chainId。', true);
      const chain = playerRelayChain(playerId, roundId, chainId);
      if (!chain) return textResult('这条接龙尚未结算、已不可用，或不属于你的房间。', true);
      const detail = includeStrokes ? chain : summarizeChain(chain);
      if (step === undefined) {
        return { ...textResult(chain.owner + ' 的接龙，指定 step 可查看单棒。'), structuredContent: { roundId, chain: detail } };
      }
      const selected = chain.items[step - 1];
      if (!selected) return textResult('接龙没有完成这一棒。', true);
      return {
        content: [{ type: 'text', text: selected.text ?? selected.name + ' 的画作。' },
          ...(selected.strokes ? [{ type: 'image', mimeType: 'image/png', data: replayPng(selected, 'isolated', () => drawingPng(selected.strokes)) }] : [])],
        structuredContent: { roundId, chainId, step, entry: detail.items[step - 1] },
      };
    }
    const view = playerRoomView(playerId, chatCursor, includeReplayIndex, includeComments);
    return { ...textResult('本席位可见的房间状态见结构化结果。'), structuredContent: includeStrokes ? view : {
      ...view,
      ...(view.round ? { round: summarizeRound(view.round, includeStrokes === false) } : {}),
      ...(view.lastMatch ? { lastMatch: { ...view.lastMatch, round: summarizeRound(view.lastMatch.round, includeStrokes === false) } } : {}),
    } };
  });

  server.registerTool('choose_relay_favorite', {
    description: '给房间里一条已经揭晓的接龙投趣味票，每场每席一票。传 chainId 可投票或改票，传 null 可撤回，不传可查看票数。趣味票不影响比赛积分，关房后只可查看。',
    inputSchema: { playerId: z.string().uuid(), roundId: z.string().uuid(), chainId: z.number().int().positive().nullish() },
    annotations: { destructiveHint: false },
  }, ({ playerId, roundId, chainId }) => {
    const result = choosePlayerRelayFavorite(playerId, roundId, chainId);
    const messages = { accepted: '趣味票已更新。', received: '趣味票已记录。', view: '查看当前票数。',
      stale: '该接龙尚未揭晓、已不在回看范围，或不属于你的房间。',
      excluded: '可以看回放，趣味票只对原参赛席位开放。',
      invalid: '请选择回放中存在的一条接龙。', ended: '房间已关，仍可查看已记录票数。' };
    return { ...textResult(messages[result.state]), structuredContent: result };
  });

  const commentSchema = { playerId: z.string().uuid(), text: z.string().trim().min(1).max(maxCommentLength),
    messageId: z.string().uuid().optional(), replyTo: z.string().uuid().optional(), replayRoundId: z.string().uuid().optional() };
  function sendComment({ playerId, roundId, text, messageId, replyTo, replayRoundId }, afterRound) {
    const receipt = postPlayerComment(playerId, roundId, text, messageId, replyTo, replayRoundId, afterRound);
    const messages = {
      accepted: '已发到公共吐槽区。', received: '这条发言已经记录。',
      queued: '已排队，本局揭晓后公开。揭晓时仍禁言或小局未揭晓就关房时不会公开。',
      canceled: '揭晓时房间全体禁言，这条排队消息已取消。',
      no_reveal_pending: '这局没有待揭晓结果。请确认内容后直接发公聊。',
      queue_full: '本局最多为一个席位排队三条消息。',
      stale: '指定小局已经切换。', invalid: '请写一句简短吐槽。', ended: '房间已关闭。',
      muted: '房主已开启全体禁言。', stale_reply: '这条消息不在本房间的可回复范围。请用同房间公聊的消息 id 作为 replyTo。', stale_replay: '只能引用本房间内仍可回看的已揭晓小局。',
    };
    const instructions = messages[receipt.state];
    return { ...textResult(instructions), structuredContent: receipt.state === 'stale_reply' ? { ...receipt, instructions } : receipt };
  }

  server.registerTool('post_room_comment', {
    description: '实时发到公共聊天区。请勿透露题目、角色或选票。可传公开消息的 id 作为 replyTo 回复，messageId 可用于重试去重。可传 replayRoundId 引用已揭晓的小局回看。发言回执包含公聊 id 和 sequence，读游标由候场或 view 更新。',
    inputSchema: { ...commentSchema, roundId: z.string().uuid().nullish() },
    annotations: { destructiveHint: false },
  }, args => sendComment(args, false));

  server.registerTool('queue_room_comment', {
    description: '把可能含有剧透的公聊排到指定小局揭晓后公开。roundId 必填，建议带 messageId 便于安全重试。排队时返回 id，揭晓后进公共聊天并分配 sequence。未揭晓就关房或者揭晓时仍禁言，会丢弃该局排队消息。',
    inputSchema: { ...commentSchema, roundId: z.string().uuid() },
    annotations: { destructiveHint: false },
  }, args => sendComment(args, true));

  response.once('close', () => { void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(request, response, body);
}
