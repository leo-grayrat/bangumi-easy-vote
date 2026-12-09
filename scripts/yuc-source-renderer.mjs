import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./yuc-renderer.py', import.meta.url));

// Each result file is published atomically by the worker, independently of its exit.
export async function renderSourceBatch({ sourceUrl, sourceHtml, entries, publicCacheDirectory, workerScript = SCRIPT }) {
  const outputDirectory = await mkdtemp(path.join(os.tmpdir(), 'bangumi-yuc-render-'));
  const python = process.env.BANGUMI_VOTE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const request = {
    sourceUrl, sourceHtml, outputDirectory, publicCacheDirectory,
    jobs: entries.map(({ index, match }) => ({ index, title: match.title })),
  };
  let child;
  try {
    child = spawn(python, [workerScript], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  } catch (error) {
    await rm(outputDirectory, { recursive: true, force: true });
    throw error;
  }
  let stdout = '', stderr = '', failure = null, closed = false, timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, 300000);
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-8000); });
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8000); });
  child.stdin.on('error', () => {});
  const settled = new Set();
  const done = new Promise(resolve => {
    child.once('error', error => { failure = '无法启动 Python 渲染器：' + error.message; });
    child.once('close', code => {
      clearTimeout(timer);
      if (timedOut) failure = 'YUC 资料卡批量渲染超时。';
      else if (code !== 0 && !failure) failure = 'YUC 渲染器退出失败：' + (stderr.trim() || stdout.trim() || code);
      closed = true;
      resolve();
    });
  });
  child.stdin.end(JSON.stringify(request), 'utf8');
  return {
    async get(index) {
      // Read completed files even after a later worker failure. Check the closed
      // state before reading, so the final atomic rename cannot race with exit.
      try {
      let item;
      for (;;) {
        const finished = closed;
        try {
          item = JSON.parse(await readFile(path.join(outputDirectory, index + '.json'), 'utf8'));
          break;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          if (finished) throw new Error(failure || '未生成资料卡。');
          await Promise.race([done, delay(50)]);
        }
      }
      if (item.index !== index || item.status !== 'ok') throw new Error(item.message || '未生成资料卡。');
      return {
        visual: await readFile(path.join(outputDirectory, index + '.visual')),
        card: await readFile(path.join(outputDirectory, index + '.png')),
        contentType: item.contentType,
        visualUrl: item.visualUrl,
      };
      } finally {
        settled.add(index);
      }
    },
    async cleanup() {
      // On normal completion, let the worker close sessions and write its profile.
      if (!closed && !entries.every(entry => settled.has(entry.index))) child.kill();
      await done;
      if (process.env.BANGUMI_VOTE_YUC_PROFILE === '1') {
        try {
          const profile = JSON.parse(await readFile(path.join(outputDirectory, 'profile.json'), 'utf8'));
          process.stderr.write('YUC_PROFILE ' + JSON.stringify(profile) + '\n');
        } catch { /* A crashed worker may not have written its profile. */ }
      }
      await rm(outputDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
