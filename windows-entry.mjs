import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import './round-settings.js';

const { roomProtocolVersion } = globalThis.doodleRoundSettings;
const directory = fileURLToPath(new URL('../data/', import.meta.url));
const hash = createHash('sha256').update(directory.toLowerCase()).digest('hex');
process.env.DOODLE_DATA_DIR = directory;
process.env.DOODLE_INSTANCE = hash;
const { startServer } = await import('./server.mjs');

function openBrowser(url) {
  if (process.env.DOODLE_NO_BROWSER === '1') return;
  const child = spawn('explorer.exe', [url + '/'], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => console.error('请在浏览器打开 ' + url + '/'));
  child.unref();
}

async function start() {
  const basePort = 43000 + (parseInt(hash.slice(0, 6), 16) % 10_000);
  for (let offset = 0; offset < 12; offset++) {
    const port = basePort + offset;
    const url = 'http://127.0.0.1:' + port;
    try {
      openBrowser(await startServer(port));
      return;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
      const running = await fetch(url + '/api/room/version', { redirect: 'error', signal: AbortSignal.timeout(700) })
        .then(response => response.ok ? response.json() : null).catch(() => null);
      if (running?.instance === hash && running.roomProtocolVersion === roomProtocolVersion) {
        openBrowser(url);
        return;
      }
    }
  }
  throw new Error('暂时找不到可用的本机端口。');
}

try {
  await start();
} catch (error) {
  console.error('你画我猜：' + error.message);
  process.exitCode = 1;
}
