import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import '../round-settings.js';

const dist = await realpath(resolve(import.meta.dirname, '../dist'));
const releaseName = process.argv[2] ?? 'Doodle-Windows';
assert.match(releaseName, /^Doodle-Windows(?:-[A-Za-z0-9_-]+)?$/u);
const release = join(dist, releaseName);
const scratch = await mkdtemp(join(dist, '.portable-test-'));
assert.equal(dirname(await realpath(scratch)), dist);
const launched = [];
const env = { ...process.env, DOODLE_NO_BROWSER: '1' };

async function start(directory) {
  const child = spawn(join(directory, 'runtime', 'node.exe'), [join(directory, 'app', 'windows-entry.mjs')], {
    cwd: directory, env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  });
  launched.push(child);
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('便携服务未启动。')), 10_000);
    let out = '';
    child.stdout.on('data', chunk => {
      out += chunk;
      const match = out.match(/http:\/\/127\.0\.0\.1:\d+/u);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    });
    child.once('error', reject);
  });
  const version = await (await fetch(url + '/api/room/version')).json();
  assert.equal(version.roomProtocolVersion, globalThis.doodleRoundSettings.roomProtocolVersion);
  assert.ok(version.instance);
  const index = await (await fetch(url)).text();
  assert.match(index, /下载 Agent 脚本/u);
  assert.doesNotMatch(index, /添加 API 玩家|api-player-form/u);
  assert.equal((await fetch(url + '/api/room/add-api', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })).status, 404);
  return { child, url };
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, 'exit');
  child.kill();
  await done;
}

async function post(url, action, payload) {
  const response = await fetch(url + '/api/room/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const body = await response.json();
  assert.equal(response.ok, true, JSON.stringify(body));
  return body;
}

try {
  const first = join(scratch, '初次运行');
  await cp(release, first, { recursive: true });
  await assert.rejects(access(join(first, 'app', 'api-player.mjs')), { code: 'ENOENT' });
  const { url, child } = await start(first);
  const initialFile = join(first, 'data', 'wordbooks.json');
  assert.ok(JSON.parse(await readFile(initialFile, 'utf8')).books.length > 0);
  const sample = JSON.parse(await readFile(join(first, '词本样例.json'), 'utf8'));
  assert.ok(sample.entries.length > 0);
  const duplicate = spawn('cmd.exe', ['/d', '/c', 'Doodle.cmd'], {
    cwd: first, env, stdio: 'ignore', windowsHide: true,
  });
  launched.push(duplicate);
  const [code] = await once(duplicate, 'exit');
  assert.equal(code, 0);

  const { hostToken, code: invite } = await post(url, 'create', {});
  assert.match(invite, /^[0-9a-f]{8}$/iu);
  const catalog = await post(url, 'wordbooks', { hostToken });
  await post(url, 'wordbooks', { hostToken, operation: 'save', revision: catalog.revision,
    book: { name: '迁移验收', entries: [{ answer: '纸飞机', aliases: [], hint: '会滑翔' }] } });
  await stop(child);

  const edited = JSON.parse(await readFile(initialFile, 'utf8'));
  edited.books.find(book => book.name === '迁移验收').entries[0].hint = '外部编辑后的提示';
  await writeFile(initialFile, JSON.stringify(edited, null, 2));

  const moved = join(scratch, '另一目录', '迁移后');
  await mkdir(dirname(moved));
  await cp(first, moved, { recursive: true });
  const next = await start(moved);
  const room = await post(next.url, 'create', {});
  const updated = await post(next.url, 'wordbooks', { hostToken: room.hostToken });
  assert.equal(updated.books.find(book => book.name === '迁移验收').entries[0].answer, '纸飞机');
  assert.equal(updated.books.find(book => book.name === '迁移验收').entries[0].hint, '外部编辑后的提示');
  console.log('Portable package: bundled Node, duplicate launcher, room creation and moved wordbooks passed.');
} finally {
  await Promise.allSettled(launched.map(stop));
  assert.equal(dirname(await realpath(scratch)), dist);
  await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
