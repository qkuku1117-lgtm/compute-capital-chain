// 把看板装成这台 Mac 的登录项：登录后自动在后台运行，http://localhost:8790 随时能打开。
// 用法：node scripts/service.mjs install | uninstall | stop | start | status
// 项目换了文件夹之后，重新 install 一次就会指向新位置。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') { console.error('只支持 macOS'); process.exit(1); }

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const label = 'local.compute-capital-chain';
const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
const domain = `gui/${os.userInfo().uid}`;
const port = 8790;
const logFile = path.join(root, '.local', 'board.log');
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const launchctl = (...args) => spawnSync('launchctl', args, { encoding: 'utf8' });
const answering = async () => {
  try { return (await fetch(`http://127.0.0.1:${port}/api/snapshot`, { signal: AbortSignal.timeout(3000) })).ok; } catch { return false; }
};
const loaded = () => launchctl('print', `${domain}/${label}`).status === 0;
// 刚停掉就马上再启动，launchd 可能还没收拾完：隔一秒重试，最多 8 次
async function bootstrap() {
  let r;
  for (let i = 0; i < 8; i++) {
    r = launchctl('bootstrap', domain, plist);
    if (r.status === 0 || loaded()) return { status: 0 };
    await new Promise((done) => setTimeout(done, 1000));
  }
  return r;
}

async function waitUp(seconds) {
  for (let i = 0; i < seconds; i++) {
    if (await answering()) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

const cmd = process.argv[2];

if (cmd === 'install') {
  fs.mkdirSync(path.dirname(plist), { recursive: true });
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const env = {
    PATH: [path.dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter((v, i, a) => a.indexOf(v) === i).join(':'),
    HOME: os.homedir(),
    USER: os.userInfo().username,
    LOGNAME: os.userInfo().username,
    LANG: 'zh_CN.UTF-8',
  };
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(process.execPath)}</string>
    <string>${xml(path.join(root, 'scripts', 'board.mjs'))}</string>
  </array>
  <key>WorkingDirectory</key><string>${xml(root)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env).map(([k, v]) => `    <key>${k}</key><string>${xml(v)}</string>`).join('\n')}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xml(logFile)}</string>
  <key>StandardErrorPath</key><string>${xml(logFile)}</string>
</dict>
</plist>
`;
  if (loaded()) launchctl('bootout', `${domain}/${label}`);
  fs.writeFileSync(plist, body);
  const r = await bootstrap();
  if (r.status !== 0) { console.error(`没有装上：${(r.stderr || r.stdout).trim()}`); process.exit(1); }
  console.log(`已安装：${plist}`);
  console.log(await waitUp(60) ? `看板在运行：http://localhost:${port}` : `还没有响应，看日志：${logFile}`);
} else if (cmd === 'uninstall') {
  if (loaded()) launchctl('bootout', `${domain}/${label}`);
  fs.rmSync(plist, { force: true });
  console.log('已卸载，登录后不再自动运行。');
} else if (cmd === 'stop') {
  if (loaded()) launchctl('bootout', `${domain}/${label}`);
  console.log('已停止（登录项还在，下次登录或 start 会再启动）。');
} else if (cmd === 'start') {
  if (!fs.existsSync(plist)) { console.error('还没有安装，先运行 install'); process.exit(1); }
  if (!loaded()) { const r = await bootstrap(); if (r.status !== 0) { console.error(`没有启动：${(r.stderr || r.stdout || '').trim()}`); process.exit(1); } }
  console.log(await waitUp(60) ? `看板在运行：http://localhost:${port}` : `还没有响应，看日志：${logFile}`);
} else if (cmd === 'status') {
  const installed = fs.existsSync(plist);
  let where = '';
  try { where = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :WorkingDirectory', plist], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* 没装 */ }
  console.log(`登录项：${installed ? '已安装' : '未安装'}${where ? `（指向 ${where}${where === root ? '' : '，不是当前这个文件夹'}）` : ''}`);
  console.log(`后台任务：${loaded() ? '已加载' : '未加载'}`);
  console.log(`http://localhost:${port}：${(await answering()) ? '有响应' : '没有响应'}`);
} else {
  console.log('用法：node scripts/service.mjs install | uninstall | stop | start | status');
  process.exit(1);
}
