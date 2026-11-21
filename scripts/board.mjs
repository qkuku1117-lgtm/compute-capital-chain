// 自用模式：一个进程同时提供页面和数据，地址固定为 http://localhost:8790 。
// 先看前端要不要重新打包，再起服务。不依赖 Claude，也不需要开着编辑器。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
process.chdir(root);
const bin = (name) => path.join(root, 'node_modules', '.bin', name);
const port = Number(process.env.API_PORT ?? 8790);
const log = (msg) => console.log(`[board] ${new Date().toLocaleString('zh-CN', { hour12: false })} ${msg}`);

/** 一个目录（或文件）里最新的修改时间。 */
function newest(p) {
  let st;
  try { st = fs.statSync(p); } catch { return 0; }
  if (!st.isDirectory()) return st.mtimeMs;
  return fs.readdirSync(p).reduce((m, name) => Math.max(m, newest(path.join(p, name))), 0);
}

const built = newest(path.join(root, 'dist', 'index.html'));
const source = Math.max(...['src', 'shared', 'index.html', 'vite.config.ts', 'package.json'].map((p) => newest(path.join(root, p))));
if (source > built) {
  log(built ? '页面代码有改动，重新打包' : '第一次运行，打包页面');
  const r = spawnSync(bin('vite'), ['build'], { stdio: 'inherit' });
  if (r.status !== 0 && !built) { log('打包失败，而且没有可用的旧版本'); process.exit(1); }
  if (r.status !== 0) log('打包失败，继续用上一次打包的页面');
}

const answering = async () => {
  try { return (await fetch(`http://127.0.0.1:${port}/api/snapshot`, { signal: AbortSignal.timeout(3000) })).ok; } catch { return false; }
};

// 同一时间只能有一个服务在跑：两个进程会抢着刷新 moomoo 的授权。端口被占就等它空出来。
let waited = false;
while (await answering()) {
  if (!waited) log(`端口 ${port} 上已经有一个看板在运行，等它退出`);
  waited = true;
  await new Promise((r) => setTimeout(r, 15_000));
}

log(`启动，地址 http://localhost:${port}`);
const server = spawn(bin('tsx'), ['server/index.ts'], { stdio: 'inherit', env: { ...process.env, NODE_ENV: 'production' } });
const stop = () => server.kill('SIGTERM');
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
server.on('exit', (code) => process.exit(code ?? 0));
