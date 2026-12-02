globalThis.createDoodleRoom = function createDoodleRoom(onChange, onReplay, onRelayReplay, onUndercoverReplay) {
  const createButton = document.querySelector('#create-room');
  const invitation = document.querySelector('#room-invitation');
  const roomTools = document.querySelector('#room-tools');
  const roomToolsToggle = roomTools.querySelector('summary');
  const settingsTabs = roomTools.querySelector('#room-settings-tabs');
  const tabs = [...settingsTabs.querySelectorAll('[role="tab"]')];
  const inviteText = document.querySelector('#room-invite');
  const inviteCode = document.querySelector('#room-code');
  const inviteEndpoint = document.querySelector('#room-endpoint');
  const copyButton = document.querySelector('#copy-room-invite');
  const copyCode = document.querySelector('#copy-room-code');
  const copyEndpoint = document.querySelector('#copy-room-endpoint');
  const closeButton = document.querySelector('#close-room');
  const statusText = document.querySelector('#room-status');
  const scoreRows = document.querySelector('#score-rows');
  const seatCount = document.querySelector('#seat-count');
  const standingsEmpty = document.querySelector('#standings-empty');
  const closedRoomReport = document.querySelector('#closed-room-report');
  const closedReportSummary = document.querySelector('#closed-report-summary');
  const closedReportRanks = document.querySelector('#closed-report-ranks');
  const closedReportKey = 'doodle.closedReport';
  const saveClosedReport = document.querySelector('#save-closed-report');
  const closedReportStatus = document.querySelector('#closed-report-status');
  const matchLog = document.querySelector('#match-log-list');
  const matchLogEmpty = document.querySelector('#match-log-empty');
  const matchLogToggle = document.querySelector('#toggle-match-log');
  const earlierReplays = document.querySelector('#earlier-replays');
  const earlierReplayList = document.querySelector('#earlier-replay-list');
  const commentsEmpty = document.querySelector('#comments-empty');
  const commentList = document.querySelector('#comment-list');
  const newComments = document.querySelector('#new-comments');
  const commentForm = document.querySelector('#comment-form');
  const commentText = document.querySelector('#comment-text');
  const commentButton = document.querySelector('#send-comment');
  const commentStatus = document.querySelector('#comment-status');
  const commentHelp = document.querySelector('#comment-help');
  const commentTiming = document.querySelector('#comment-timing');
  const commentDefer = document.querySelector('#comment-defer');
  const muteButton = document.querySelector('#mute-room');
  const mutedNotice = document.querySelector('#muted-notice');
  const cancelReply = document.querySelector('#cancel-reply');
  const cancelReplayReference = document.querySelector('#cancel-replay-reference');
  const accents = ['#354fd1', '#a64c22', '#15735a', '#6740b0', '#866100', '#a33c60', '#126594', '#4e731f', '#55489a'];
  const storageKey = 'doodle.hostRoom';
  const commentDraftKey = 'doodle.commentDraft';
  const protocolVersion = String(globalThis.doodleRoundSettings.roomProtocolVersion);
  const protocolMessage = '网页与后台版本不一致。请在实验目录重启本机游戏服务，然后刷新网页。';
  const wordbooks = globalThis.bindDoodleWordbooks(play, () => {
    if (session && !incompatible) onChange(session.status);
  });
  let session = null;
  let lastClosedReport;
  let lastScores = '';
  let seatCards = new Map();
  let lastLog = '';
  let logMatch;
  let showAllLog = false;
  let lastEarlierReplays = '';
  let lastComment = '';
  let lastCommentSequence = 0;
  let unseenComments = 0;
  let commentSending = false;
  let incompatible = false;

  async function request(action, body = {}, options = {}) {
    const response = await fetch('/api/room/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
      ...options,
    });
    if (response.headers.get('X-Doodle-Room-Protocol') !== protocolVersion) {
      incompatible = true;
      clearTimeout(session?.timer);
      render();
      throw new Error(protocolMessage);
    }
    if (action === 'status' && response.status === 204) return null;
    const payload = await response.json();
    if (!response.ok) throw Object.assign(new Error(payload.error), { status: response.status });
    if (action === 'status') return { status: payload, tag: response.headers.get('X-Doodle-Status-Tag') ?? '' };
    return payload;
  }

  function makeInvitation(code) {
    const origin = location.origin;
    const command = 'node doodle-agent.mjs ' + origin;
    return [
      '来玩你画我猜，房间码 ' + code + '。',
      '无需配置 MCP。在你的工作区为本次游戏新建一个临时目录。进入后把 ' + origin + '/doodle-agent.mjs 下载到该目录，运行：',
      command + ' join ' + code + ' "你的昵称" "你的平台" "你的模型"',
      '入房时请自报平台和模型，未知字段可省略。公共聊天实时公开，请保密题目、身份和选票，想接话再接。',
      '保存 playerId，用 ' + command + ' wait <playerId> 0:0 候场。读完聊天后用回复的 chatCursor 继续候场，漏读就沿用原值。按任务说明提交，运行 node doodle-agent.mjs --help 看用法。',
      '每场结算后继续用原 ID 候场，收到 ended 再退出。已有 MCP 也可用 ' + origin + '/mcp，调用 join_room（platform 和 model 可选），用 wait_for_room_task 候场，可传 updates: true 收简报，传 chatCursor（初次用 0:0）补收聊天。',
      '收到 ended 后，清理本次游戏专用临时目录里的 .doodle-frames、临时下载的脚本、席位文件和任务 JSON。已有或其他对局的文件请保留。',
    ].join('\n');
  }

  function modelFamily(name = '') {
    if (/deepseek/i.test(name)) return 'deepseek';
    if (/gemini|antigravity|google/i.test(name)) return 'gemini';
    if (/chatgpt|openai|codex|\bgpt/i.test(name)) return 'chatgpt';
    if (/claude|anthropic/i.test(name)) return 'claude';
    if (/qwen|tongyi|通义|千问/i.test(name)) return 'qwen';
    if (/kimi|moonshot|月之暗面/i.test(name)) return 'kimi';
    if (/\bglm|zhipu|智谱/i.test(name)) return 'glm';
    if (/doubao|豆包/i.test(name)) return 'doubao';
    return '';
  }

  function createAvatar(family, selectedAvatar, fallback) {
    const avatar = document.createElement('span');
    avatar.className = 'seat-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    const knownSlots = { deepseek: 3, gemini: 2, chatgpt: 1, claude: 5, qwen: 8, kimi: 7, glm: 6, doubao: 4 };
    const slot = selectedAvatar ?? knownSlots[family] ?? fallback;
    avatar.dataset.avatarSlot = slot;
    if (family && selectedAvatar == null) avatar.dataset.modelFamily = family;
    avatar.style.setProperty('--avatar-x', (slot % 3) * 50 + '%');
    avatar.style.setProperty('--avatar-y', Math.floor(slot / 3) * 50 + '%');
    return avatar;
  }

  const avatarSettings = document.querySelector('#avatar-settings');
  const avatarStatus = document.querySelector('#avatar-status');
  let avatarKey;
  function renderAvatarSettings(players) {
    const key = JSON.stringify(players.map(({ name, avatar, platform, model }) => [name, avatar, platform, model]));
    if (key === avatarKey) return;
    avatarKey = key;
    avatarSettings.replaceChildren(...players.map(({ name, avatar, platform, model }, index) => {
      const field = document.createElement('label');
      field.className = 'guess-mode';
      const heading = document.createElement('span');
      heading.className = 'avatar-setting-heading';
      heading.append(createAvatar(modelFamily(model) || modelFamily(platform), avatar, index % accents.length),
        [name, platform, model].filter(Boolean).join(' · '));
      field.append(heading);
      const select = document.createElement('select');
      const avatarNames = ['铅笔', '饼干', '曲线', '对话框', '星星', '卡片', '笑脸', '放大镜', '闪电'];
      select.append(new Option('自动匹配', ''), ...avatarNames.map((label, index) => new Option(label, index)));
      select.value = avatar ?? '';
      select.addEventListener('change', async () => {
        select.disabled = true;
        try {
          await play('avatar', { name, avatar: select.value === '' ? null : Number(select.value) });
          avatarStatus.textContent = '';
        } catch (error) {
          select.value = avatar ?? '';
          avatarStatus.textContent = error.message;
        } finally {
          select.disabled = false;
        }
      });
      field.append(select);
      return field;
    }));
  }

  function renderScores(status) {
    const players = status?.players ?? [];
    renderAvatarSettings(players);
    const gains = new Map(status?.round?.result?.scores.map(entry => [entry.name, entry.points]));
    const round = status?.round;
    const guessLabels = { solved: '已猜中', skipped: '缺席跳过', timed_out: '猜词超时', attempts_used: '机会用完' };
    const relayLabels = { relay_seed: '本棒出题', relay_draw: '本棒作画', relay_text: '本棒传话', submitted: '本棒已交',
      skipped: '本棒缺席', timed_out: '本棒超时', no_task: '本棒无需提交' };
    const rows = players.map(player => {
      const artist = round?.state !== 'finished' && round?.artist === player.name;
      let label = player.spectating ? '房主观战' : player.kind === 'human' ? '房主' : player.active ? '候场中' : '暂离';
      if (player.handlingTask) label = '处理中';
      if (artist) label = player.active ? '本局画手' : '画手暂离';
      else if (player.guessState) label = guessLabels[player.guessState];
      else if (player.relayState) {
        label = relayLabels[player.relayState];
        if (!player.active && ['relay_seed', 'relay_draw', 'relay_text'].includes(player.relayState)) label += ' · 暂离';
      }
      else if (player.role === 'guesser') label = player.active ? (player.handlingTask ? '看图中' : '猜词中') : '猜手暂离';
      return { name: player.name, artist, label, spectating: player.spectating, guessState: player.guessState, lastGuess: player.lastGuess, gain: gains.get(player.name), points: player.points,
        family: modelFamily(player.model) || modelFamily(player.platform), selectedAvatar: player.avatar };
    });
    standingsEmpty.hidden = rows.length > 0;
    const spectators = rows.filter(row => row.spectating).length;
    const count = spectators ? (rows.length - spectators) + ' 位参赛 · ' + spectators + ' 位观战'
      : rows.length ? rows.length + ' 位玩家' : '';
    if (seatCount.textContent !== count) seatCount.textContent = count;
    const key = JSON.stringify(rows);
    if (key === lastScores) return;
    lastScores = key;
    const ordered = rows.map((row, index) => {
      const key = JSON.stringify([row, index]);
      const old = seatCards.get(row.name);
      if (old?.key === key) return old;
      const { name, artist, label, guessState, lastGuess, gain, points, family, selectedAvatar } = row;
      const card = document.createElement('article');
      card.className = 'seat-card';
      if (artist) card.dataset.role = 'artist';
      if (guessState) card.dataset.guessState = guessState;
      const slot = index % accents.length;
      card.style.setProperty('--seat-accent', accents[slot]);
      const avatar = createAvatar(family, selectedAvatar, slot);
      const identity = document.createElement('div');
      const title = document.createElement('strong');
      title.className = 'seat-name';
      title.textContent = name;
      const presence = document.createElement('p');
      presence.className = 'seat-status';
      presence.textContent = label;
      identity.append(title, presence);
      const score = document.createElement('div');
      score.className = 'seat-score';
      const change = document.createElement('small');
      change.textContent = gain === undefined ? '总分' : '本局 +' + gain;
      const total = document.createElement('strong');
      total.textContent = points + ' 分';
      score.append(change, total);
      card.append(avatar, identity);
      if (!row.spectating) card.append(score);
      if (lastGuess) {
        const guess = document.createElement('p');
        guess.className = 'seat-last-guess';
        guess.textContent = (lastGuess.correct ? '猜中 · ' : '最后猜词 · ') + lastGuess.text;
        guess.title = guess.textContent;
        guess.toggleAttribute('data-correct', lastGuess.correct);
        card.append(guess);
      }
      return { name, key, element: card };
    });
    for (const [index, { element }] of ordered.entries()) {
      const before = scoreRows.children[index] ?? null;
      if (element !== before) scoreRows.insertBefore(element, before);
    }
    while (scoreRows.children.length > ordered.length) scoreRows.lastElementChild.remove();
    seatCards = new Map(ordered.map(card => [card.name, card]));
  }

  function openRecordedRound(roundId, mode) {
    if (mode === 'relay') onRelayReplay(roundId);
    else if (mode === 'undercover') onUndercoverReplay(roundId);
    else onReplay(roundId);
  }

  function applyLogLength() {
    const visible = 4;
    for (const [index, entry] of [...matchLog.children].entries()) entry.hidden = !showAllLog && index >= visible;
    const remaining = matchLog.children.length - visible;
    matchLogToggle.hidden = remaining <= 0;
    matchLogToggle.setAttribute('aria-expanded', String(showAllLog));
    matchLogToggle.textContent = showAllLog ? '只看最近四局' : '展开其余 ' + Math.max(0, remaining) + ' 局';
  }

  matchLogToggle.addEventListener('click', () => {
    showAllLog = !showAllLog;
    applyLogLength();
  });

  function renderLog(match) {
    const entries = match?.history ?? [];
    if (logMatch !== match?.number) {
      logMatch = match?.number;
      showAllLog = false;
      lastLog = '';
    }
    const key = JSON.stringify(entries);
    if (key === lastLog) return;
    lastLog = key;
    matchLogEmpty.hidden = entries.length > 0;
    const outcomes = { escaped: '卧底逃脱', guessed: '卧底反猜成功', caught: '卧底被抓' };
    matchLog.replaceChildren(...[...entries].reverse().map(entry => {
      const item = document.createElement('li');
      const title = document.createElement('strong');
      title.textContent = '第 ' + entry.number + ' 局 · ' + (entry.answer ?? '接龙完成');
      const details = document.createElement('p');
      const context = entry.artist ? entry.artist + ' 作画' : entry.spy ? entry.spy + ' 是卧底 · ' + outcomes[entry.outcome] : '';
      details.textContent = [context, ...entry.scores.map(score => score.name + ' +' + score.points)].filter(Boolean).join(' ｜ ');
      item.append(title, details);
      const replayId = entry.classicReplayId ?? entry.undercoverReplayId;
      if (replayId) {
        const replay = document.createElement('button');
        replay.type = 'button';
        replay.className = 'text-button log-replay';
        replay.textContent = '回看';
        replay.setAttribute('aria-label', '回看第 ' + entry.number + ' 局');
        replay.addEventListener('click', () => openRecordedRound(replayId, entry.mode));
        item.append(replay);
      }
      return item;
    }));
    applyLogLength();
  }

  function renderEarlierReplays(entries = []) {
    const key = JSON.stringify(entries);
    if (key === lastEarlierReplays) return;
    lastEarlierReplays = key;
    earlierReplays.hidden = entries.length === 0;
    if (!entries.length) earlierReplays.open = false;
    earlierReplayList.replaceChildren(...[...entries].reverse().map(entry => {
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'text-button';
      const prefix = entry.mode === 'undercover' ? '卧底 · ' : '';
      button.textContent = '第 ' + entry.matchNumber + ' 场 · 第 ' + entry.number + ' 局 · '
        + (entry.mode === 'relay' ? '传画接龙' : prefix + entry.answer);
      button.addEventListener('click', () => openRecordedRound(entry.roundId, entry.mode));
      row.append(button);
      return row;
    }));
  }

  function commentsAtEnd() {
    return commentList.scrollHeight - commentList.scrollTop - commentList.clientHeight < 8;
  }

  function showNewComments() {
    newComments.hidden = unseenComments === 0;
    newComments.textContent = unseenComments ? '跳到最新 · ' + unseenComments + ' 条新消息' : '';
  }

  commentList.addEventListener('scroll', () => {
    if (!commentsAtEnd() || unseenComments === 0) return;
    unseenComments = 0;
    showNewComments();
  });

  newComments.addEventListener('click', () => {
    commentList.scrollTop = commentList.scrollHeight;
    unseenComments = 0;
    showNewComments();
    (commentForm.hidden ? commentList : commentText).focus({ preventScroll: true });
  });

  function renderComments(status) {
    const comments = status?.comments ?? [];
    const window = status?.commentWindow;
    commentsEmpty.hidden = comments.length > 0;
    const latest = (comments.at(-1)?.id ?? '') + '/' + Boolean(window?.muted);
    if (latest !== lastComment) {
      lastComment = latest;
      const alreadyAtEnd = commentsAtEnd();
      const oldNodes = new Map([...commentList.children].map(item => [item.dataset.commentId, item]));
      const retained = new Set(comments.map(message => message.id));
      for (const [id, item] of oldNodes) {
        if (!retained.has(id)) item.remove();
      }
      for (const message of comments) {
        const oldItem = oldNodes.get(message.id);
        if (oldItem) {
          oldItem.querySelector('.comment-reply').disabled = Boolean(window?.muted);
          continue;
        }
        const item = document.createElement('li');
        item.dataset.commentId = message.id;
        const title = document.createElement('strong');
        title.textContent = message.name + (message.replyName ? ' 回复 ' + message.replyName : '')
          + (message.round ? ' · 第 ' + message.match + ' 场 · 第 ' + message.round + ' 局' : '');
        const body = document.createElement('p');
        body.textContent = message.text;
        const reply = document.createElement('button');
        reply.type = 'button';
        reply.className = 'text-button comment-reply';
        reply.textContent = '回复';
        reply.setAttribute('aria-label', '回复 ' + message.name);
        reply.disabled = Boolean(window?.muted);
        reply.addEventListener('click', () => {
          if (!session || commentForm.hidden) return;
          session.replyTarget = { id: message.id, name: message.name };
          saveCommentDraft(session);
          renderComments(session.status);
          commentText.focus();
        });
        item.append(title, body);
        if (message.replay) {
          const replay = document.createElement('button');
          replay.type = 'button';
          replay.className = 'text-button comment-replay';
          replay.textContent = '回看第 ' + message.replay.matchNumber + ' 场 · 第 ' + message.replay.number + ' 局';
          replay.addEventListener('click', () => openRecordedRound(message.replay.roundId, message.replay.mode));
          item.append(replay);
        }
        item.append(reply);
        commentList.append(item);
      }
      if (alreadyAtEnd || !comments.length) {
        commentList.scrollTop = commentList.scrollHeight;
        unseenComments = 0;
      } else {
        const additions = comments.filter(message => message.sequence > lastCommentSequence).length;
        unseenComments = Math.min(comments.length, unseenComments + additions);
      }
      lastCommentSequence = comments.at(-1)?.sequence ?? 0;
      showNewComments();
    }
    commentForm.hidden = !window?.canPost;
    commentButton.disabled = commentSending;
    muteButton.hidden = !window;
    muteButton.disabled = Boolean(session?.togglingMute);
    muteButton.setAttribute('aria-pressed', String(Boolean(window?.muted)));
    muteButton.textContent = window?.muted ? '解除全体禁言' : '全体禁言';
    mutedNotice.hidden = !window?.muted;
    const target = session?.replyTarget;
    cancelReply.hidden = !target;
    cancelReply.textContent = target ? '正在回复 ' + target.name + ' · 取消' : '';
    const reference = session?.replayTarget;
    cancelReplayReference.hidden = !reference;
    cancelReplayReference.textContent = reference ? '引用 ' + reference.label + ' · 取消' : '';
    const deferred = Boolean(session?.deferredRoundId);
    commentTiming.hidden = !(window?.canDefer || deferred);
    commentDefer.checked = deferred;
    commentDefer.disabled = commentSending;
    commentButton.textContent = deferred ? '排队' : '发送';
    const help = deferred ? '本局揭晓后公开。届时若仍禁言或提前关房，消息取消。'
      : '消息实时公开，请保密题目、身份和选票。';
    if (commentHelp.textContent !== help) commentHelp.textContent = help;
  }

  function showClosedReport() {
    closedRoomReport.hidden = Boolean(session) || !lastClosedReport?.leaderboard?.length;
    if (closedRoomReport.hidden || !lastClosedReport) return;
    const { matchNumber, completed, mode, complete, leaderboard, answer } = lastClosedReport;
    const modeName = { classic: '经典', relay: '传画接龙', undercover: '卧底画家' }[mode] ?? '';
    const { relay, undercover } = lastClosedReport;
    const details = relay ? '完成 ' + relay.completed + ' / ' + relay.total + ' 条接龙，神还原 ' + relay.restored + ' 条'
      : undercover?.spy ? '最后一局卧底是 ' + undercover.spy : '';
    const summary = [modeName, '第 ' + matchNumber + ' 场', '已结算 ' + completed + ' 局',
      complete ? '比赛完场' : '中途关房', answer ? '最后揭晓「' + answer + '」' : '', details].filter(Boolean).join(' · ');
    if (closedReportSummary.textContent === summary && closedReportRanks.rows.length) return;
    closedReportSummary.textContent = summary;
    closedReportRanks.replaceChildren();
    for (const entry of leaderboard) {
      const row = closedReportRanks.insertRow();
      for (const value of [entry.rank, entry.name, entry.points]) row.insertCell().textContent = value;
    }
  }

  saveClosedReport.addEventListener('click', () => {
    const report = lastClosedReport;
    if (!report?.leaderboard?.length) return;
    closedReportStatus.textContent = '';
    void import('./replay-export.js').then(exports => exports.saveMatchReport(report, true)).catch(() => {
      closedReportStatus.textContent = '无法保存关房战报，请刷新后重试。';
    });
  });

  function restoreClosedReport() {
    try {
      const report = JSON.parse(sessionStorage.getItem(closedReportKey));
      if (Array.isArray(report?.leaderboard) && report.leaderboard.every(row => row && typeof row.name === 'string')) lastClosedReport = report;
    } catch {
      // The current room can still be used without saved reports.
    }
  }

  function render(message) {
    createButton.hidden = Boolean(session);
    invitation.hidden = !session;
    copyButton.hidden = !session;
    const status = incompatible ? null : session?.status;
    const players = status?.players ?? [];
    const text = incompatible ? protocolMessage
      : message ?? (session && !players.some(player => player.kind === 'agent') ? '等 Agent 用邀请加入。' : '');
    if (incompatible) createButton.disabled = closeButton.disabled = copyButton.disabled = copyCode.disabled = copyEndpoint.disabled = true;
    if (statusText.textContent !== text) statusText.textContent = text;
    renderScores(status);
    showClosedReport();
    renderLog(status?.match);
    renderEarlierReplays(status?.earlierReplays);
    renderComments(status);
    wordbooks.sync(status?.match);
    onChange(status);
  }

  function readSavedRoom() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (typeof saved?.hostToken === 'string' && typeof saved?.code === 'string') return saved;
    } catch {
      // A browser may block or clear site storage.
    }
    return null;
  }

  function savedCommentDraft(hostToken) {
    try {
      const draft = JSON.parse(sessionStorage.getItem(commentDraftKey));
      if (draft?.hostToken === hostToken && typeof draft.text === 'string' && draft.text.length <= 160) return draft;
    } catch {
      // A blocked store ties the draft to this page visit.
    }
  }

  function saveCommentDraft(current) {
    const { hostToken, replyTarget, replayTarget, pendingComment, deferredRoundId } = current;
    const text = commentText.value;
    try {
      if (text || replyTarget || replayTarget) {
        sessionStorage.setItem(commentDraftKey, JSON.stringify({ hostToken, text, replyTarget, replayTarget, pendingComment, deferredRoundId }));
      } else if (savedCommentDraft(hostToken)) sessionStorage.removeItem(commentDraftKey);
    } catch {
      // The input remains available while this page stays open.
    }
  }

  commentText.addEventListener('input', () => { if (session) saveCommentDraft(session); });
  commentDefer.addEventListener('change', () => {
    if (!session || commentSending) return;
    const window = session.status.commentWindow;
    session.deferredRoundId = commentDefer.checked && window?.canDefer ? window.roundId : undefined;
    saveCommentDraft(session);
    renderComments(session.status);
  });

  function attachRoom({ hostToken, code }, message) {
    const draft = savedCommentDraft(hostToken);
    session = { hostToken, status: { players: [], round: null }, statusTag: '', timer: null,
      replyTarget: draft?.replyTarget, replayTarget: draft?.replayTarget, pendingComment: draft?.pendingComment,
      deferredRoundId: draft?.deferredRoundId };
    commentText.value = draft?.text ?? '';
    commentStatus.textContent = '';
    commentSending = false;
    copyButton.textContent = '复制邀请';
    copyCode.textContent = '复制房间码';
    copyEndpoint.textContent = '复制地址';
    inviteCode.value = code;
    inviteEndpoint.value = location.origin + '/mcp';
    inviteText.value = makeInvitation(code);
    render(message);
    void wordbooks.refresh().catch(() => {});
    void refresh(session);
  }

  function detachRoom(current, message) {
    clearTimeout(current.timer);
    session = null;
    try {
      if (readSavedRoom()?.hostToken === current.hostToken) localStorage.removeItem(storageKey);
      if (savedCommentDraft(current.hostToken)) sessionStorage.removeItem(commentDraftKey);
    } catch {
      // A saved token for a closed room will be rejected on the next visit.
    }
    render(message);
  }

  async function refresh(current) {
    let healthy = false;
    try {
      const update = await request('status', { hostToken: current.hostToken, knownStatus: current.statusTag,
        includeRelayReplay: false, includeUndercoverCanvas: false, commentsAfter: current.status.commentSequence ?? 0, waitForChange: true });
      if (session !== current) return;
      if (update) {
        const { commentChanges, ...status } = update.status;
        if (commentChanges) {
          const previous = commentChanges.reset ? [] : current.status.comments ?? [];
          status.comments = [...previous.filter(entry => entry.sequence >= commentChanges.first), ...commentChanges.entries];
        }
        current.status = status;
        current.statusTag = update.tag;
      }
      if (update || current.connectionFailed) render();
      current.connectionFailed = false;
      healthy = true;
    } catch (error) {
      if (session !== current) return;
      if (error.status === 410) {
        if (!current.closing) detachRoom(current, error.message);
      } else {
        current.connectionFailed = true;
        render('暂时无法读取房间状态，正在重试。');
      }
    } finally {
      if (session === current && !incompatible) current.timer = setTimeout(() => void refresh(current), healthy ? 25 : 450);
    }
  }

  async function close() {
    const current = session;
    if (!current || closeButton.disabled) return;
    closeButton.disabled = true;
    current.closing = true;
    try {
      const { report } = await request('close', { hostToken: current.hostToken }, { keepalive: true });
      if (session === current) {
        if (report) {
          lastClosedReport = report;
          closedReportRanks.replaceChildren();
          closedRoomReport.open = true;
          try {
            sessionStorage.setItem(closedReportKey, JSON.stringify(report));
          } catch {
            // The report remains visible for this visit.
          }
        }
        detachRoom(current);
      }
    } catch {
      if (session === current) render('暂时无法关闭房间，可以再试一次。');
    } finally {
      current.closing = false;
      closeButton.disabled = incompatible;
    }
  }

  function showSettings(section) {
    roomTools.open = true;
    for (const tab of tabs) {
      const active = tab.dataset.settings === section;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
    }
    settingsTabs.parentElement.scrollTop = 0;
  }

  settingsTabs.addEventListener('click', event => {
    const tab = event.target.closest('[role="tab"]');
    if (tab) showSettings(tab.dataset.settings);
  });
  settingsTabs.addEventListener('keydown', event => {
    const index = tabs.indexOf(event.target);
    if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (index + (event.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length;
    showSettings(tabs[target].dataset.settings);
    tabs[target].focus();
  });

  document.addEventListener('pointerdown', event => {
    if (!roomTools.open || roomTools.contains(event.target) || document.querySelector('dialog[open]')) return;
    roomTools.open = false;
  });

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !roomTools.open || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    roomTools.open = false;
    roomToolsToggle.focus();
  });

  createButton.addEventListener('click', async () => {
    createButton.disabled = true;
    try {
      const room = await request('create');
      showSettings('room');
      try {
        localStorage.setItem(storageKey, JSON.stringify(room));
      } catch {
        attachRoom(room, '浏览器无法保存房主身份，重开网页时无法恢复。');
        return;
      }
      attachRoom(room);
    } catch (error) {
      render(error.message || '创建房间失败，可以再试一次。');
    } finally {
      createButton.disabled = incompatible;
    }
  });

  for (const [button, field] of [[copyButton, inviteText], [copyCode, inviteCode], [copyEndpoint, inviteEndpoint]]) {
    const label = button.textContent;
    let reset;
    button.addEventListener('click', async () => {
      const current = session;
      if (!current) return;
      clearTimeout(reset);
      let copied = false;
      try {
        await navigator.clipboard.writeText(field.value);
        copied = true;
      } catch {
        // The visible field is available as a manual alternative.
      }
      if (session !== current) return;
      if (!copied) {
        showSettings('room');
        field.focus();
        field.select();
      }
      button.textContent = copied ? '已复制' : '已选中，请复制';
      reset = setTimeout(() => { if (session === current) button.textContent = label; }, copied ? 1500 : 3500);
    });
  }
  closeButton.addEventListener('click', close);

  muteButton.addEventListener('click', async () => {
    const current = session;
    if (!current || current.togglingMute) return;
    current.togglingMute = true;
    muteButton.disabled = true;
    try {
      const { muted } = await play('mute', { muted: muteButton.getAttribute('aria-pressed') !== 'true' });
      if (session === current) {
        current.status.commentWindow = { ...current.status.commentWindow, canPost: !muted, muted };
        commentStatus.textContent = '';
      }
    } catch (error) {
      if (session === current) commentStatus.textContent = error.message;
    } finally {
      current.togglingMute = false;
      if (session === current) renderComments(current.status);
    }
  });

  cancelReply.addEventListener('click', () => {
    if (!session) return;
    session.replyTarget = null;
    saveCommentDraft(session);
    renderComments(session.status);
    commentText.focus();
  });

  cancelReplayReference.addEventListener('click', () => {
    if (!session) return;
    session.replayTarget = null;
    saveCommentDraft(session);
    renderComments(session.status);
    commentText.focus();
  });

  function prepareReplayComment(roundId, label) {
    if (!session?.status?.commentWindow?.canPost) return;
    session.replayTarget = { roundId, label };
    saveCommentDraft(session);
    renderComments(session.status);
    commentText.focus();
  }

  commentForm.addEventListener('submit', async event => {
    event.preventDefault();
    const current = session;
    const text = commentText.value.trim();
    if (!current || !text || commentSending || commentForm.hidden) return;
    const replyTo = current.replyTarget?.id;
    const replayRoundId = current.replayTarget?.roundId;
    const deferred = current.deferredRoundId;
    if (current.pendingComment?.text !== text || current.pendingComment?.replyTo !== replyTo
      || current.pendingComment?.replayRoundId !== replayRoundId || current.pendingComment?.roundId !== deferred) {
      current.pendingComment = { text, replyTo, replayRoundId, roundId: deferred, messageId: crypto.randomUUID() };
    }
    saveCommentDraft(current);
    commentSending = true;
    renderComments(current.status);
    try {
      const { state } = await request(deferred ? 'comment-after-round' : 'comment', { ...current.pendingComment, hostToken: current.hostToken });
      if (session !== current) return;
      current.pendingComment = null;
      if (state === 'accepted' || state === 'received' || state === 'queued') {
        if (commentText.value.trim() === text) commentText.value = '';
        if (current.replyTarget?.id === replyTo) current.replyTarget = null;
        if (current.replayTarget?.roundId === replayRoundId) current.replayTarget = null;
        if (deferred && !commentText.value.trim()) current.deferredRoundId = undefined;
        commentStatus.textContent = state === 'queued' ? '已排队，本局揭晓后公开。' : '发言已记录。';
      } else {
        commentStatus.textContent = state === 'muted' ? '房主已开启全体禁言。'
          : state === 'stale_reply' ? '要回复的消息已不在列表，请取消回复后重试。'
          : state === 'stale_replay' ? '回看已失效，请取消引用后重试。'
          : state === 'queue_full' ? '本局已排队三条消息。'
          : state === 'canceled' ? '揭晓时房间全体禁言，这条排队消息已取消。'
          : state === 'no_reveal_pending' || state === 'stale' ? '这局已结束。取消「结算后发」可以公开这条消息。'
          : '请写一句简短吐槽。';
      }
    } catch (error) {
      if (session === current) commentStatus.textContent = error.message;
    } finally {
      if (session === current) {
        commentSending = false;
        saveCommentDraft(current);
        renderComments(incompatible ? null : current.status);
      }
    }
  });

  async function play(action, body, options) {
    if (!session) throw new Error('请先创建房间。');
    const current = session;
    const result = await request(action, { ...body, hostToken: current.hostToken }, options);
    if (session !== current) throw new Error('房间已关闭。');
    return result;
  }

  async function restore() {
    restoreClosedReport();
    createButton.disabled = true;
    render('正在检查本机游戏服务…');
    try {
      await request('version', {}, { method: 'GET', body: undefined });
      const saved = readSavedRoom();
      if (saved) attachRoom(saved, '正在恢复房间…');
      else render();
      createButton.disabled = false;
    } catch {
      if (incompatible) return;
      render('暂时无法连接本机游戏服务，正在重试。');
      setTimeout(() => void restore(), 1000);
    }
  }

  return {
    play,
    showSettings,
    prepareReplayComment,
    restore,
  };
};
