import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { configureEnvironmentProxy, startServer } from './serve.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const runtime = path.join(root, 'runtime');
const python = process.env.BANGUMI_VOTE_PYTHON || path.join(root, '.venv', 'Scripts', 'python.exe');
const pango = path.join(runtime, 'pango');
const dlls = path.join(pango, 'bin');
if (!existsSync(python) || !existsSync(path.join(dlls, 'libpango-1.0-0.dll'))) {
  console.error('运行环境未就绪，请通过 Start.bat 启动。');
  process.exit(1);
}
process.chdir(root);
process.env.BANGUMI_VOTE_PYTHON = python;
process.env.WEASYPRINT_DLL_DIRECTORIES = dlls;
process.env.FONTCONFIG_PATH = path.join(pango, 'etc', 'fonts');
process.env.FONTCONFIG_FILE = path.join(process.env.FONTCONFIG_PATH, 'fonts.conf');
process.env.PATH = [dlls, path.dirname(python), process.env.PATH || ''].join(path.delimiter);
const proxy = configureEnvironmentProxy();
if (proxy.message) console.log(proxy.message);
const port = Number(process.env.BANGUMI_VOTE_PORT || 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error('端口设置无效。');
  process.exit(1);
}
const server = startServer({rootDirectory: root, port});
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE'
    ? '端口已被占用，请先关闭旧工作台。也可设置 BANGUMI_VOTE_PORT 后重试。'
    : error.message);
  process.exitCode = 1;
});
server.on('listening', () => {
  if (process.argv.includes('--no-browser')) return;
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d','/c','start','',url], {
    windowsHide: true, stdio: 'ignore',
  });
  child.on('error', () => console.warn('请在浏览器打开 ' + url));
  child.unref();
});
