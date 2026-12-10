import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const runtime = path.join(root, 'runtime');
const venv = path.join(root, '.venv');
const python = path.join(venv, 'Scripts', 'python.exe');
const owner = path.join(venv, '.easyvote-managed');
const ready = path.join(venv, '.easyvote-ready');
const lock = path.join(root, 'scripts', 'yuc-renderer-requirements.lock');
const uvLocal = path.join(runtime, 'tools', 'uv.exe');
const managedPython = path.join(runtime, 'managed-python');
const pango = path.join(runtime, 'pango');
const uvVersion = '0.13.13';
const uvSha = 'b656d0fee47bfac6d2656743c74131b248aaadcfa7359fa0b0c05b07d8ed576a';
const flags = new Set(process.argv.slice(2));
const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function run(exe, args) {
  const result = spawnSync(exe, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(path.basename(exe) + ' 退出状态: ' + result.status);
}

function probe(exe, args) {
  if (!exe) return '';
  const result = spawnSync(exe, args, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  return result.status === 0 ? result.stdout.trim() : '';
}

function onPath(exe) {
  return (process.env.PATH || '').split(path.delimiter)
    .filter(Boolean)
    .map(dir => path.join(dir.replace(/^"|"$/g, ''), exe))
    .filter(file => fs.existsSync(file) && !/[/\\]WindowsApps[/\\]/i.test(file));
}

function compatiblePython(exe) {
  return probe(exe, ['-I', '-c', "import sys,platform; print('ok' if sys.implementation.name=='cpython' and sys.version_info[:2]==(3,13) and platform.machine().lower() in ('amd64','x86_64') and not getattr(sys,'abiflags','') else 'no')"]) === 'ok';
}

function findUV() {
  return [...onPath('uv.exe'), uvLocal].find(exe => {
    const match = /^uv (\d+)\.(\d+)\.(\d+)/.exec(probe(exe, ['--version']));
    if (!match) return false;
    const [, major, minor, patch] = match.map(Number);
    return major > 0 || minor > 11 || (minor === 11 && patch >= 8);
  });
}

function findManagedPython() {
  if (!fs.existsSync(managedPython)) return undefined;
  return fs.readdirSync(managedPython, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^cpython-3\.13\.\d+-windows-x86_64-none$/.test(entry.name))
    .sort((a, b) => Number(b.name.split('.')[2].split('-')[0]) - Number(a.name.split('.')[2].split('-')[0]))
    .flatMap(entry => {
      const dir = path.join(managedPython, entry.name);
      return [path.join(dir, 'python.exe'), path.join(dir, 'install', 'python.exe')];
    })
    .find(compatiblePython);
}

function findPython(uv) {
  const system = onPath('python.exe').find(compatiblePython);
  if (system) return system;
  if (uv) {
    const candidate = probe(uv, ['--no-config', 'python', 'find', '--system', '--no-python-downloads', '3.13']);
    if (compatiblePython(candidate)) return candidate;
  }
  return findManagedPython();
}

function setEnvironment() {
  for (const key of Object.keys(process.env)) {
    if (/^(PYTHONHOME|PYTHONPATH|VIRTUAL_ENV|CONDA_PREFIX|UV_SYSTEM_PYTHON|UV_TARGET|UV_PREFIX|UV_PYTHON|UV_PROJECT_ENVIRONMENT|UV_BREAK_SYSTEM_PACKAGES|UV_VENV_CLEAR|UV_VENV_SEED)$/i.test(key)) delete process.env[key];
  }
  Object.assign(process.env, {
    UV_PYTHON_INSTALL_DIR: managedPython,
    UV_PYTHON_BIN_DIR: path.join(runtime, 'tools'),
    UV_NO_MODIFY_PATH: '1',
    UV_PYTHON_INSTALL_REGISTRY: '0',
    UV_PYTHON_INSTALL_BIN: '0',
    UV_PYTHON_PREFERENCE: 'system',
    BANGUMI_VOTE_PYTHON: python,
    WEASYPRINT_DLL_DIRECTORIES: path.join(pango, 'bin'),
    FONTCONFIG_PATH: path.join(pango, 'etc', 'fonts'),
    FONTCONFIG_FILE: path.join(pango, 'etc', 'fonts', 'fonts.conf'),
  });
  process.env.PATH = [process.env.WEASYPRINT_DLL_DIRECTORIES, process.env.PATH].join(path.delimiter);
}

function installUV() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'easyvote-uv-'));
  try {
    const name = 'uv-x86_64-pc-windows-msvc.zip';
    const archive = path.join(temp, name);
    run(path.join(system32, 'curl.exe'), ['-fL', '--retry', '2', '-o', archive,
      'https://github.com/astral-sh/uv/releases/download/' + uvVersion + '/' + name]);
    if (digest(archive) !== uvSha) throw new Error('uv 下载校验失败');
    run(path.join(system32, 'tar.exe'), ['-xf', archive, '-C', temp]);
    const exe = fs.readdirSync(temp, { recursive: true }).map(p => path.join(temp, p)).find(p => path.basename(p) === 'uv.exe');
    if (!exe) throw new Error('uv 发行包缺少 uv.exe');
    fs.mkdirSync(path.dirname(uvLocal), { recursive: true });
    for (const file of fs.readdirSync(path.dirname(exe))) {
      if (/^(LICENSE|COPYING|NOTICE)/i.test(file)) fs.copyFileSync(path.join(path.dirname(exe), file), path.join(path.dirname(uvLocal), file));
    }
    fs.copyFileSync(exe, uvLocal);
    return uvLocal;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function main() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('需要 Windows x64');
  if (!fs.existsSync(path.join(pango, 'bin', 'libpango-1.0-0.dll'))) throw new Error('缺少 Pango 运行库，请解压完整安装包。');
  if (fs.existsSync(venv) && !fs.existsSync(owner)) throw new Error('检测到非本项目创建的 .venv，请先移走该目录。');
  setEnvironment();
  const repair = flags.has('--repair');
  const lockHash = digest(lock);
  const configured = fs.existsSync(owner) && fs.existsSync(ready) && compatiblePython(python)
    && fs.readFileSync(ready, 'utf8').trim() === lockHash;
  if (!configured || repair) {
    let uv = findUV();
    let base = compatiblePython(python) ? python : findPython(uv);
    console.log('Bangumi Easy Vote 环境配置');
    console.log('[已有] Node.js: ' + process.execPath);
    console.log(uv ? '[已有] uv: ' + uv : '[待下载] uv -> runtime/tools');
    console.log(base ? '[已有] Python: ' + base : '[待检测/安装] Python 3.13 x64 -> runtime/managed-python');
    console.log('[待配置] .venv 与锁定依赖');
    console.log('[就绪] Pango 排版运行库');
    console.log('仅配置项目目录和 uv 下载缓存，不修改系统 PATH 或全局 Python 包。');
    if (!flags.has('--yes')) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await rl.question('继续配置？[y/N] ');
      rl.close();
      if (!/^y(es)?$/i.test(answer.trim())) return;
    }
    uv ||= installUV();
    if (!compatiblePython(python)) {
      base = findPython(uv);
      if (!base) {
        run(uv, ['--no-config', 'python', 'install', '3.13', '--no-bin', '--no-registry']);
        base = findManagedPython();
      }
      if (!compatiblePython(base)) throw new Error('找不到兼容的 Python 3.13 x64，请检查 ' + managedPython);
      console.log('使用 Python: ' + base);
      if (fs.existsSync(owner)) fs.rmSync(venv, { recursive: true, force: true });
      fs.mkdirSync(venv, { recursive: true });
      fs.writeFileSync(owner, '');
      run(uv, ['--no-config', 'venv', '--allow-existing', '--no-python-downloads', '--python', base, venv]);
    }
    fs.rmSync(ready, { force: true });
    run(uv, ['--no-config', 'pip', 'sync', '--python', python, '--only-binary', ':all:', '--strict', lock]);
    run(uv, ['--no-config', 'pip', 'check', '--python', python]);
    run(python, ['-I', '-c', "import pymupdf,lxml,requests; from weasyprint import HTML; HTML(string='Easy Vote').write_pdf()"]);
    fs.writeFileSync(ready, lockHash + '\n');
    console.log('环境配置完成。');
  }
  if (!repair) await import('./start-portable.mjs');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
