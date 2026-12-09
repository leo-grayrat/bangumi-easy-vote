import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./yuc-renderer.py', import.meta.url));

export async function renderSourceBatch({ sourceUrl, sourceHtml, entries }) {
  const outputDirectory = await mkdtemp(path.join(os.tmpdir(), 'bangumi-yuc-render-'));
  const python = process.env.BANGUMI_VOTE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const request = {
    sourceUrl,
    sourceHtml,
    outputDirectory,
    jobs: entries.map(({ index, match }) => ({ index, title: match.title })),
  };
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(python, [SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('YUC 资料卡批量渲染超时。'));
      }, 300000);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => { stdout = (stdout + chunk).slice(-8000); });
      child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8000); });
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(new Error('无法启动 Python 渲染器：' + error.message + '。请检查 YUC 渲染依赖。'));
      });
      child.stdin.on('error', () => {}); // The close event reports early interpreter failures.
      child.once('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          reject(new Error('YUC 渲染器退出失败：' + (stderr.trim() || stdout.trim() || code)));
          return;
        }
        resolve();
      });
      child.stdin.end(JSON.stringify(request), 'utf8');
    });
    let manifest;
    try {
      manifest = JSON.parse(await readFile(path.join(outputDirectory, 'manifest.json'), 'utf8'));
      if (!Array.isArray(manifest.results)) throw new Error('missing results');
    } catch (error) {
      throw new Error('YUC 渲染器返回无效结果：' + error.message);
    }
    const results = new Map(manifest.results.map((item) => [item.index, item]));
    return {
      async get(index) {
        const item = results.get(index);
        if (!item || item.status !== 'ok') throw new Error(item?.message || '未生成资料卡。');
        return {
          visual: await readFile(path.join(outputDirectory, index + '.visual')),
          card: await readFile(path.join(outputDirectory, index + '.png')),
          contentType: item.contentType,
        };
      },
      cleanup: () => rm(outputDirectory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(outputDirectory, { recursive: true, force: true });
    throw error;
  }
}
