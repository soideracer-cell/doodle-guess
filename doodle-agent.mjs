import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const help = `你画我猜 Agent 接入脚本

用法：node doodle-agent.mjs <服务地址> <命令>

  join <房间码> "<昵称>" [平台] [模型] [--save-seat 路径]  入房，可保存席位文件
  wait <playerId> [chatCursor] [afterFrameId] [--compact] [--no-chat] [--brief-summary]  等任务，可缩短说明或只收轻量简报
  view <playerId> [chatCursor] [--replays] [--summary] [--no-chat]  查看战况，可带目录或只收笔数
  replay <playerId> <roundId> [--frame 编号]  回看经典小局或接龙目录
  replay <playerId> <roundId> <chainId> [step]  查看接龙的某条链或某一棒
  favorite <playerId> <roundId> [链编号|none]  查看、改投或撤回接龙趣味票
  drawing <playerId> <turn|1,2,3> [--isolated] [roundId]  单次或批量回看卧底补画
  say <playerId> "消息" [--reply 消息ID] [--replay 小局ID] [--id 重试用UUID] [--after-round 小局ID]  发公聊或结算后发
  submit <@任务文件> <内容> [--attempt 次数 | --preview]  按任务 action 提交
  submit <@任务文件> --skip       略过卧底讨论或弃权
  preview <@任务文件> <@笔画文件>  画手交卷前预览
  tools                         查看完整的工具名和参数
  call <工具名> <JSON|@文件|->  原样调用房间工具，参数可从 UTF-8 文件或标准输入读取

例如：node doodle-agent.mjs http://127.0.0.1:4173 join 0123ABCD "小画家" --save-seat seat.json
用席位文件时省略服务地址和 playerId，例如：node doodle-agent.mjs --seat seat.json wait 0:0 --compact
提交画画或猜词时，按 wait 给出的工具名和字段构造 JSON，再通过 call 提交。
例如：node doodle-agent.mjs http://127.0.0.1:4173 call submit_room_guess '@guess.json'
PowerShell 里用引号包住 @文件名。
可以把 wait 的 JSON 存成 task.json，再运行 submit '@task.json' "猫偷鱼"。
作画时把内容改成 '@strokes.json'，该文件只需包含笔画数组。画手可加 --preview。竞价时填笔数，放弃填 skip。
wait 会自动接续空候场，连接短暂中断时会沿用原席位重连。收到简报、公开点名或回复，也可以直接继续候场。收到本场结算后沿用原 playerId，直到房主关房返回 ended。
游标模式首次传 0:0，读完 chat 后再把返回的 chatCursor 传给下一次 wait 或 view。漏读则沿用原游标。跨响应合并公聊时按 sequence 排序，通过 id 去重。
输出是 JSON。若回复含图片，imagePaths 列出保存好的 PNG，直接打开即可。
`;

function endpointFor(address) {
  const url = new URL(address);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)
    || url.username || url.password || url.search || url.hash || !['/', '/mcp'].includes(url.pathname)) {
    throw new Error('请使用房主邀请上的本机 HTTP 服务地址。');
  }
  url.pathname = '/mcp';
  return url;
}

async function readJson(source) {
  let raw = source;
  if (source === '-') {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    raw = Buffer.concat(chunks).toString('utf8');
  } else if (source.startsWith('@')) {
    raw = await readFile(source.slice(1), 'utf8');
  }
  return JSON.parse(raw.replace(/^\uFEFF/u, ''));
}

async function readArguments(source) {
  const args = await readJson(source);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('工具参数需要是 JSON 对象。');
  return args;
}

async function submissionFromTask([source, payload, option, value]) {
  if (!source?.startsWith('@') || payload === undefined) throw new Error('请提供 @任务文件 和提交内容。');
  const { action, state } = await readArguments(source);
  const fields = { submit_room_guess: ['guess'], submit_room_strokes: ['strokes'],
    submit_room_activity: ['strokes', 'text', 'vote', 'bid'] };
  if (!action || !Object.hasOwn(fields, action.tool) || !fields[action.tool].includes(action.inputField)
    || !action.arguments || typeof action.arguments !== 'object' || Array.isArray(action.arguments)) {
    throw new Error('任务文件未包含可提交的 action，请先保存 wait 返回的任务。');
  }
  const { tool, inputField } = action;
  if (payload === '--skip' && option === undefined && tool === 'submit_room_activity'
    && ['undercover_discuss', 'undercover_vote'].includes(state)) return { tool, input: { ...action.arguments, skip: true } };
  const content = inputField === 'strokes' ? await readJson(payload) : inputField === 'bid'
    ? (payload === 'skip' ? null : Number(payload)) : payload;
  if (inputField === 'bid' && content !== null && (!Number.isInteger(content) || content < 2 || content > 5))
    throw new Error('竞价请填 2 至 5 的笔数，放弃填 skip。');
  if (inputField === 'strokes' && !Array.isArray(content)) throw new Error('作画内容需要是笔画数组。');
  const input = { ...action.arguments, [inputField]: content };
  const canPreview = tool === 'submit_room_strokes' || (tool === 'submit_room_activity' && ['relay_draw', 'undercover_draw'].includes(state) && inputField === 'strokes');
  if (option === '--attempt' && tool === 'submit_room_guess' && /^[1-3]$/u.test(value ?? '')) {
    input.attempt = Number(value);
  } else if (option === '--preview' && canPreview && value === undefined) {
    input.includePreview = true;
  } else if (option !== undefined) {
    throw new Error('--attempt 1 至 3 用于猜词，--preview 用于作画任务。');
  }
  return { tool, input };
}

function commentArguments([playerId, text, ...options]) {
  if (!playerId || !text || options.length % 2 !== 0) throw new Error('请提供席位和消息，每个选项后面填写对应的 ID。');
  const input = { playerId, text };
  const fields = { '--reply': 'replyTo', '--replay': 'replayRoundId', '--id': 'messageId', '--after-round': 'roundId' };
  for (let index = 0; index < options.length; index += 2) {
    const flag = options[index];
    if (!Object.hasOwn(fields, flag) || Object.hasOwn(input, fields[flag]) || !options[index + 1]) {
      throw new Error('公聊支持 --reply、--replay、--id 和 --after-round，每项可用一次。');
    }
    input[fields[flag]] = options[index + 1];
  }
  return input;
}

async function request(endpoint, method, params) {
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      redirect: 'error',
      signal: AbortSignal.timeout(35_000),
    });
  } catch (error) {
    error.retryable = true;
    throw error;
  }
  let packet;
  try {
    packet = await response.json();
  } catch (error) {
    if (response.ok) {
      error.retryable = error.name !== 'SyntaxError';
      throw error;
    }
  }
  if (packet?.error || !response.ok || !packet?.result) {
    const message = typeof packet?.error === 'string' ? packet.error : packet?.error?.message;
    const error = new Error(message ?? '房间服务返回 HTTP ' + response.status);
    error.retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    throw error;
  }
  return packet.result;
}

async function waitForUpdate(endpoint, params) {
  let failures = 0;
  while (true) {
    let result;
    try {
      result = await request(endpoint, 'tools/call', params);
      failures = 0;
    } catch (error) {
      if (!error.retryable || failures >= 5) throw error;
      if (!failures) console.error('连接暂时中断，正在用原席位重连。');
      await delay(Math.min(500 * 2 ** failures, 4000));
      failures++;
      continue;
    }
    const data = result.structuredContent;
    if (data?.state !== 'waiting' || data.matchFinished || data.brief || data.chat || data.absences) return result;
  }
}

async function sameSize(path, length) {
  try {
    const info = await stat(path);
    return info.isFile() && info.size === length;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}

async function savePicture(directory, base64) {
  const bytes = Buffer.from(base64, 'base64');
  const name = createHash('sha256').update(bytes).digest('hex');
  const path = resolve(directory, name + '.png');
  if (await sameSize(path, bytes.length)) return path;
  const temporary = resolve(directory, name + '.' + randomUUID() + '.tmp');
  try {
    await writeFile(temporary, bytes, { flag: 'wx' });
    await rename(temporary, path).catch(async error => {
      if (!(await sameSize(path, bytes.length))) throw error;
    });
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
  return path;
}

async function output(result) {
  const lines = (result.content ?? []).filter(entry => entry.type === 'text').map(entry => entry.text);
  if (result.isError) throw new Error(lines.join('\n') || '房间工具返回错误。');
  const data = result.structuredContent ?? { messages: lines };
  const pictures = (result.content ?? []).filter(entry => entry.type === 'image' && entry.mimeType === 'image/png');
  if (pictures.length) {
    const directory = resolve('.doodle-frames');
    await mkdir(directory, { recursive: true });
    data.imagePaths = [];
    for (const picture of pictures) data.imagePaths.push(await savePicture(directory, picture.data));
    for (const turn of data.drawingTurns ?? []) {
      if (Number.isInteger(turn.imageIndex)) turn.imagePath = data.imagePaths[turn.imageIndex];
    }
  }
  console.log(JSON.stringify(data));
}

const seatCommands = new Set(['wait', 'view', 'replay', 'drawing', 'favorite', 'say', 'submit', 'preview']);
const commandsWithSeatId = new Set(['wait', 'view', 'replay', 'drawing', 'favorite', 'say']);

async function readSeat(path) {
  if (!path || (await stat(path)).size > 4096) throw new Error('请选择有效的席位文件。');
  const seat = await readArguments('@' + path);
  if (typeof seat.address !== 'string' || typeof seat.playerId !== 'string'
    || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(seat.playerId)) {
    throw new Error('席位文件缺少服务地址或有效 playerId。');
  }
  return seat;
}

async function main([address, command, ...args]) {
  if (!address || address === '--help' || command === '--help') {
    console.log(help);
    return;
  }
  let savedSeat;
  if (address === '--seat') {
    const path = command;
    command = args.shift();
    if (!seatCommands.has(command)) throw new Error('--seat 可用于 wait、view、replay、drawing、favorite、say、submit 或 preview。');
    savedSeat = await readSeat(path);
    address = savedSeat.address;
    if (commandsWithSeatId.has(command)) args.unshift(savedSeat.playerId);
  }
  const endpoint = endpointFor(address);
  let seatFile;
  if (command === 'join' && args.includes('--save-seat')) {
    if (args.at(-2) !== '--save-seat' || !args.at(-1)) throw new Error('--save-seat 放在入房命令末尾，其后填写文件名。');
    seatFile = resolve(args.pop());
    args.pop();
    const existing = await stat(seatFile).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (existing) throw new Error('席位文件已存在。可直接用 --seat 恢复，或另选文件名。');
  }
  if (command === 'tools' && args.length === 0) {
    console.log(JSON.stringify(await request(endpoint, 'tools/list')));
    return;
  }
  let tool;
  let input;
  if (command === 'join' && args.length >= 2 && args.length <= 4) {
    tool = 'join_room';
    input = { code: args[0], name: args[1], platform: args[2], model: args[3] };
  } else if (command === 'wait') {
    const waitArgs = args.filter(value => !['--compact', '--no-chat', '--brief-summary'].includes(value));
    if (waitArgs.length < 1 || waitArgs.length > 3) throw new Error('用法为 wait <playerId> [chatCursor] [afterFrameId] [--compact] [--no-chat] [--brief-summary]。');
    tool = 'wait_for_room_task';
    input = { playerId: waitArgs[0], updates: true, chatCursor: waitArgs[1], afterFrameId: waitArgs[2],
      compact: args.includes('--compact') || undefined, briefSummary: args.includes('--brief-summary') || undefined, includeChat: args.includes('--no-chat') ? false : undefined };
  } else if (command === 'view') {
    const parameters = args.filter(value => !['--replays', '--summary', '--no-chat'].includes(value));
    if (parameters.length < 1 || parameters.length > 2) throw new Error('用法为 view <playerId> [chatCursor] [--replays] [--summary] [--no-chat]。');
    tool = 'get_room_view';
    input = { playerId: parameters[0], chatCursor: parameters[1],
      includeReplayIndex: args.includes('--replays') || undefined,
      includeStrokes: args.includes('--summary') ? false : undefined, includeComments: args.includes('--no-chat') ? false : undefined };
  } else if (command === 'favorite' && args.length >= 2 && args.length <= 3) {
    const choice = args[2];
    const chainId = choice === 'none' ? null : choice === undefined ? undefined : Number(choice);
    if (typeof chainId === 'number' && (!Number.isSafeInteger(chainId) || chainId < 1)) throw new Error('请输入链编号，撤回请填 none。');
    tool = 'choose_relay_favorite';
    input = { playerId: args[0], roundId: args[1], chainId };
  } else if (command === 'say') {
    input = commentArguments(args);
    tool = input.roundId ? 'queue_room_comment' : 'post_room_comment';
  } else if (command === 'drawing' && args.length >= 2 && args.length <= 4) {
    const options = args.slice(2);
    const rounds = options.filter(option => option !== '--isolated');
    if (rounds.length > 1) throw new Error('回看卧底补画时只需指定一个小局 ID。');
    tool = 'get_room_view';
    const turns = args[1].split(',').map(Number);
    if (turns.length > 8 || turns.some(turn => !Number.isSafeInteger(turn) || turn < 1) || new Set(turns).size !== turns.length) {
      throw new Error('请指定 1 至 8 个不同的正整数作画序号，用逗号分隔。');
    }
    input = { playerId: args[0], ...(turns.length === 1 ? { drawingTurn: turns[0] } : { drawingTurns: turns }), includeStrokes: false, roundId: rounds[0],
      drawingTurnMode: options.includes('--isolated') ? 'isolated' : undefined };
  } else if (command === 'replay' && args.length >= 2 && args.length <= 4) {
    tool = 'get_room_view';
    input = { playerId: args[0], roundId: args[1] };
    if (args[2] === '--frame') {
      const frame = Number(args[3]);
      if (!Number.isInteger(frame) || frame < 1 || frame > 3) throw new Error('经典回看帧编号应为 1 至 3。');
      input.classicFrame = frame;
    } else {
      if (args[2] !== undefined) input.chainId = Number(args[2]);
      if (args[3] !== undefined) input.step = Number(args[3]);
    }
  } else if (command === 'preview' && args.length === 2) {
    const submission = await submissionFromTask(args);
    if (!Array.isArray(submission.input.strokes)) throw new Error('请提供作画任务和笔画文件。');
    if (submission.tool !== 'submit_room_strokes') delete submission.input.batch;
    tool = 'preview_room_strokes';
    input = submission.input;
  } else if (command === 'submit' && args.length >= 2 && args.length <= 4) {
    ({ tool, input } = await submissionFromTask(args));
  } else if (command === 'call' && args.length === 2) {
    tool = args[0];
    input = await readArguments(args[1]);
  } else {
    throw new Error('命令或参数有误。运行 node doodle-agent.mjs --help 查看用法。');
  }
  if (savedSeat && input.playerId !== savedSeat.playerId) throw new Error('任务文件和席位文件的 playerId 不一致。');
  const params = { name: tool, arguments: input };
  const result = command === 'wait' ? await waitForUpdate(endpoint, params) : await request(endpoint, 'tools/call', params);
  if (seatFile && result.structuredContent?.playerId && !result.isError) {
    const playerId = result.structuredContent.playerId;
    try {
      await writeFile(seatFile, JSON.stringify({ address: endpoint.origin, playerId, code: input.code, name: input.name }, null, 2) + '\n',
        { flag: 'wx', mode: 0o600 });
      result.structuredContent.seatFile = seatFile;
    } catch {
      result.structuredContent.seatSaveError = '席位文件未能保存，请保留回执里的 playerId。';
    }
  }
  await output(result);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error('你画我猜：' + (error.cause?.message ?? error.message));
  process.exitCode = 1;
}
