import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

if (process.platform !== 'win32' || process.arch !== 'x64' || basename(process.execPath).toLowerCase() !== 'node.exe') {
  throw new Error('请用 Windows x64 上的 Node.js 构建本便携版。');
}

const root = resolve(import.meta.dirname, '..');
const dist = join(root, 'dist');
const name = process.argv[2] ?? 'Doodle-Windows';
if (!/^Doodle-Windows(?:-[A-Za-z0-9_-]+)?$/u.test(name)) throw new Error('发布目录名格式不正确。');
const output = join(dist, name);
const app = join(output, 'app');
const runtime = join(output, 'runtime');
const files = [
  'activities.mjs', 'doodle-agent.mjs', 'drawing.mjs', 'game-mcp.mjs', 'game.js',
  'bidding.mjs', 'index.html', 'normalize-answer.js', 'package.json', 'prompts.js', 'question-packs.js', 'relay.mjs', 'replay-export.js', 'room-client.js',
  'rooms.mjs', 'round-settings.js', 'server.mjs', 'style.css', 'undercover.mjs', 'windows-entry.mjs',
  'wordbooks.mjs', 'wordbook-client.js', '题库来源.md',
];

await mkdir(dist, { recursive: true });
const licensePath = join(dist, 'node-' + process.version + '-LICENSE.txt');
const licenseText = await readFile(licensePath, 'utf8').catch(async error => {
  if (error.code !== 'ENOENT') throw error;
  const license = await fetch('https://raw.githubusercontent.com/nodejs/node/' + process.version + '/LICENSE',
    { redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (!license.ok) throw new Error('无法下载这个 Node.js 版本的许可证文件。');
  const source = await license.text();
  await writeFile(licensePath, source);
  return source;
});
await mkdir(output);
await Promise.all([mkdir(app), mkdir(runtime), mkdir(join(output, 'data'))]);
await Promise.all([
  ...files.map(file => cp(join(root, file), join(app, file))),
  cp(join(root, 'assets'), join(app, 'assets'), { recursive: true }),
  cp(join(root, 'node_modules'), join(app, 'node_modules'), { recursive: true }),
  cp(join(root, '词本样例.json'), join(output, '词本样例.json')),
  cp(process.execPath, join(runtime, 'node.exe')),
  writeFile(join(runtime, 'LICENSE.txt'), licenseText),
  writeFile(join(output, 'Doodle.cmd'),
    '@echo off\r\n"%~dp0runtime\\node.exe" "%~dp0app\\windows-entry.mjs"\r\nif errorlevel 1 pause\r\n'),
  writeFile(join(output, '使用说明.txt'), [
    '你画我猜 · Windows x64 便携版',
    '',
    '双击 Doodle.cmd。等待网页自动打开，启动窗口会显示本机地址。',
    '创建房间后，用网页邀请同一台电脑上的 Agent。关闭启动窗口会结束游戏服务。',
    '词本样例.json 可在网页的「管理词本」里导入并保存。',
    '首次启动会生成 data/wordbooks.json。可关闭启动窗口，编辑文件后再启动。',
    '可复制整个目录到其他 Windows x64 电脑，或在网页导出及导入词本。',
  ].join('\r\n')),
]);
console.log('已打包到 ' + output);
