export function downloadBlob(blob, name) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.download = name;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function reportDocument(title, styles) {
  const report = document.implementation.createHTMLDocument(title);
  report.documentElement.lang = 'zh-CN';
  const charset = report.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  const viewport = report.createElement('meta');
  viewport.name = 'viewport';
  viewport.content = 'width=device-width, initial-scale=1';
  const style = report.createElement('style');
  style.textContent = 'html{background:#f6f1e7;color:#232c3a;font-family:system-ui,sans-serif}body{max-width:760px;margin:28px auto;padding:0 16px}h1{overflow-wrap:anywhere}' + styles;
  report.head.prepend(charset, viewport, style);
  const heading = report.createElement('h1');
  heading.textContent = title;
  report.body.append(heading);
  return report;
}

function downloadReport(report, filename) {
  const html = new Blob(['<!doctype html>', report.documentElement.outerHTML], { type: 'text/html;charset=utf-8' });
  downloadBlob(html, filename + '.html');
}

export function saveClassicReport(snapshot, title, filename) {
  const report = reportDocument(title, '.classic-replay-content{background:#fffdf8;border:1px solid #e2d9cc;border-radius:12px;padding:16px}figure{margin:0}img{display:block;width:min(100%,450px);height:auto;border:1px solid #e2d9cc;border-radius:8px}figcaption{margin-top:6px;color:#596170}li{margin-bottom:6px;overflow-wrap:anywhere}.replay-correct{color:#235842;font-weight:bold}[hidden]{display:none}');
  const content = report.importNode(snapshot, true);
  content.removeAttribute('id');
  content.querySelector('.replay-exports').remove();
  content.querySelector('#replay-frame-picker').remove();
  report.body.append(content);
  downloadReport(report, filename);
}

export function saveMatchReport(match, closed = false) {
  const { classicEndings, undercoverOutcomes } = globalThis.doodleRoundSettings;
  const mode = { classic: '经典', relay: '传画接龙', undercover: '卧底画家' }[match.mode] ?? '';
  const label = closed ? '关房战报' : '战报';
  const title = '你画我猜 · 第 ' + match.matchNumber + ' 场' + label;
  const report = reportDocument(title,
    'table{width:100%;border-collapse:collapse;background:#fffdf8;text-align:left}th,td{padding:8px;border-bottom:1px solid #e2d9cc;overflow-wrap:anywhere}li{margin-block:8px;overflow-wrap:anywhere}');
  const add = (parent, tag, text) => {
    const node = report.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  };
  add(report.body, 'p', [mode, match.complete ? '比赛完场' : '中途关房', '已结算 ' + match.completed + ' 局'].join(' · '));
  add(report.body, 'h2', '累计排名');
  const table = add(report.body, 'table', '');
  const columns = ['名次', '玩家', '总分'];
  if (match.mode === 'classic') columns.push('首次猜中', '猜中');
  const header = table.createTHead().insertRow();
  for (const column of columns) add(header, 'th', column).scope = 'col';
  const body = table.createTBody();
  for (const entry of match.ranking ?? match.leaderboard) {
    const values = [entry.rank, entry.name, entry.points];
    if (match.mode === 'classic') values.push(entry.firstCorrect ?? 0, entry.correct ?? 0);
    const row = body.insertRow();
    for (const value of values) add(row, 'td', value);
  }
  const history = match.history ?? [];
  if (history.length) {
    add(report.body, 'h2', '小局记录');
    if (match.completed > history.length) add(report.body, 'p', '保留最近 ' + history.length + ' 局。');
    const list = add(report.body, 'ol', '');
    for (const round of history) {
      const details = [round.artist ? '画手 ' + round.artist : '', round.answer ? '揭晓「' + round.answer + '」' : '',
        round.spy ? '卧底 ' + round.spy : '', classicEndings[round.reason], undercoverOutcomes[round.outcome]].filter(Boolean);
      if (round.relay) details.push('完成 ' + round.relay.completed + ' / ' + round.relay.total + ' 条接龙，神还原 ' + round.relay.restored + ' 条');
      const item = add(list, 'li', details.join(' · ') || '已结算');
      item.value = round.number;
    }
  } else if (match.answer) {
    add(report.body, 'p', '最后揭晓「' + match.answer + '」');
  }
  downloadReport(report, '你画我猜-第' + match.matchNumber + '场-' + label);
}

function wrapCanvasText(context, text, width) {
  const rows = [];
  let row = '';
  for (const character of text) {
    if (row && context.measureText(row + character).width > width) {
      rows.push(row.trim());
      row = '';
    }
    row += character;
  }
  if (row) rows.push(row.trim());
  return rows;
}

export function saveRelayPoster(chain, matchNumber, drawingSize, paintStroke) {
  const picture = document.createElement('canvas');
  picture.width = 900;
  const context = picture.getContext('2d');
  const fonts = {
    heading: 'bold 42px "Microsoft YaHei UI", "PingFang SC", sans-serif',
    label: 'bold 25px "Microsoft YaHei UI", "PingFang SC", sans-serif',
    body: '31px "Microsoft YaHei UI", "PingFang SC", sans-serif',
  };
  const inset = 46;
  const contentWidth = picture.width - 2 * inset;
  const artWidth = contentWidth - 42;
  const artHeight = Math.round(artWidth * drawingSize.height / drawingSize.width);
  const rowsFor = (style, text, width) => {
    context.font = fonts[style];
    return wrapCanvasText(context, text, width);
  };
  const header = rowsFor('heading', chain.owner + ' 的传画接龙', contentWidth);
  const cards = chain.items.map((entry, index) => {
    const type = entry.kind === 'seed' ? (entry.source === 'fallback' ? '系统补题' : '起手词')
      : entry.strokes ? '作画' : '猜词';
    const labels = rowsFor('label', '第 ' + (index + 1) + ' 棒 · ' + type + ' · ' + entry.name, artWidth);
    const lines = entry.strokes ? [] : rowsFor('body', '「' + entry.text + '」', artWidth);
    return { labels, lines, strokes: entry.strokes, height: 49 + labels.length * 34 + (entry.strokes ? artHeight : lines.length * 43) };
  });
  const detail = chain.stoppedAt ? chain.missingName + ' 未交卷，第 ' + (chain.stoppedAt - 1) + ' 次传递中断'
    : (chain.items.length - 1) + ' 次传递完成' + (chain.restored ? ' · 神还原' : '');
  const footer = rowsFor('label', detail, contentWidth);
  let y = 96 + header.length * 54;
  picture.height = y + cards.reduce((height, card) => height + card.height + 16, 0) + 69 + footer.length * 34;
  context.fillStyle = '#f5ede0';
  context.fillRect(0, 0, picture.width, picture.height);
  context.textBaseline = 'top';

  function writeRows(rows, style, color, x, top, lineHeight) {
    context.font = fonts[style];
    context.fillStyle = color;
    rows.forEach((row, index) => context.fillText(row, x, top + index * lineHeight));
  }

  writeRows(['你画我猜 · 第 ' + matchNumber + ' 场'], 'label', '#ad462f', inset, 38, 34);
  writeRows(header, 'heading', '#232c3a', inset, 74, 54);
  for (const card of cards) {
    context.fillStyle = '#fffdf8';
    context.fillRect(inset, y, contentWidth, card.height);
    const left = inset + 21;
    writeRows(card.labels, 'label', '#596170', left, y + 18, 34);
    const top = y + 24 + card.labels.length * 34;
    if (card.strokes) {
      context.fillStyle = '#fffef9';
      context.fillRect(left, top, artWidth, artHeight);
      context.strokeStyle = '#e2d9cc';
      context.lineWidth = 1;
      context.strokeRect(left, top, artWidth, artHeight);
      context.save();
      context.beginPath();
      context.rect(left, top, artWidth, artHeight);
      context.clip();
      context.translate(left, top);
      context.scale(artWidth / drawingSize.width, artHeight / drawingSize.height);
      context.lineCap = context.lineJoin = 'round';
      for (const stroke of card.strokes) paintStroke(stroke, context);
      context.restore();
    } else {
      writeRows(card.lines, 'body', '#232c3a', left, top, 43);
    }
    y += card.height + 16;
  }
  writeRows(footer, 'label', '#ad462f', inset, y + 10, 34);
  picture.toBlob(blob => {
    if (blob) downloadBlob(blob, '你画我猜-第' + matchNumber + '场-接龙第' + chain.chainId + '条.png');
  }, 'image/png');
}
