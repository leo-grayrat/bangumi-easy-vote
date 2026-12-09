import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { renderSourceBatch } from './yuc-source-renderer.mjs';

function decodeHtml(value) {
  const named = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
  };

  return String(value ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, body) => {
    if (body[0] === '#') {
      const radix = body[1]?.toLowerCase() === 'x' ? 16 : 10;
      const digits = radix === 16 ? body.slice(2) : body.slice(1);
      const codePoint = Number.parseInt(digits, radix);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : entity;
    }
    return named[body.toLowerCase()] ?? entity;
  });
}

function textFromHtml(value) {
  return decodeHtml(
    String(value ?? '')
      .replace(/<br\s*\/?\s*>/gi, ' ')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeTitle(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase('zh-CN')
    .replace(/[\s《》「」『』]/g, '');
}

export function parseYucCatalog(html) {
  const entries = [];
  const blocks = String(html ?? '').split(/<!--\s*#[^>]+-->/g).slice(1);

  for (const block of blocks) {
    const titleMatch = block.match(/<p\b[^>]*class=["'][^"']*\btitle_cn_r\d*\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i);
    const imageArea = block.match(/<div\b[^>]*style=["'][^"']*float\s*:\s*left[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? '';
    const imageMatch = imageArea.match(/<img\b[^>]*(?:data-src|src)=["']([^"']+)["'][^>]*>/i);
    if (!titleMatch || !imageMatch) {
      continue;
    }

    const title = textFromHtml(titleMatch[1]);
    if (title) {
      entries.push({ title, visualUrl: decodeHtml(imageMatch[1]) });
    }
  }

  return entries;
}

export function matchCatalogEntry(catalog, requestedTitle) {
  const key = normalizeTitle(requestedTitle);
  if (!key) return null;

  const exactMatches = catalog.filter((entry) => normalizeTitle(entry.title) === key);
  if (exactMatches.length > 0) return exactMatches.length === 1 ? exactMatches[0] : null;

  const partialMatches = catalog.filter((entry) => {
    const catalogKey = normalizeTitle(entry.title);
    return catalogKey.includes(key) || key.includes(catalogKey);
  });
  return partialMatches.length === 1 ? partialMatches[0] : null;
}

export function outputBasename(index, title) {
  const order = String(Number(index) + 1).padStart(2, '0');
  const safeTitle = String(title ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/[. ]+$/g, '')
    .trim();
  return `${order}-${safeTitle || '未命名动画'}`;
}

export function validateYucUrl(value) {
  let url;
  try {
    url = new URL(String(value ?? ''));
  } catch {
    throw new Error('请输入完整的 YUC 季度地址。');
  }

  if (!['http:', 'https:'].includes(url.protocol) || url.hostname.toLowerCase() !== 'yuc.wiki') {
    throw new Error('只支持 yuc.wiki 的 HTTP 或 HTTPS 地址。');
  }
  return url;
}

function seasonFromUrl(url) {
  return url.pathname.match(/\/(20\d{4})(?:\/|$)/)?.[1] ?? 'yuc-export';
}

function extensionFromImage(contentType, url) {
  const type = String(contentType ?? '').toLowerCase();
  if (type.includes('png')) return '.png';
  if (type.includes('webp')) return '.webp';
  if (type.includes('gif')) return '.gif';
  if (type.includes('jpeg') || type.includes('jpg')) return '.jpg';
  const extension = path.extname(new URL(url).pathname).toLowerCase();
  return ['.png', '.webp', '.gif', '.jpg', '.jpeg'].includes(extension) ? extension : '.jpg';
}

function publicExportPath(season, filename) {
  return `/exports/${encodeURIComponent(season)}/${encodeURIComponent(filename)}`;
}

export async function exportYucAssets({ rootDirectory, sourceUrl, entries, onProgress = async () => {} }) {
  const url = validateYucUrl(sourceUrl);
  const response = await fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140 Safari/537.36' },
  });
  if (!response.ok) {
    throw new Error(`YUC 页面读取失败：HTTP ${response.status}`);
  }

  const sourceHtml = await response.text();
  const catalog = parseYucCatalog(sourceHtml);
  const season = seasonFromUrl(url);
  const outputDirectory = path.join(rootDirectory, 'exports', season);
  await mkdir(outputDirectory, { recursive: true });

  const prepared = entries.map((entry, index) => ({
    ...entry,
    index,
    match: matchCatalogEntry(catalog, entry.title),
  }));
  const matched = prepared.filter((entry) => entry.match);
  await onProgress({
    type: 'catalog',
    total: prepared.length,
    catalogSize: catalog.length,
    matchedCount: matched.length,
  });
  let sourceBatch;

  try {
    if (matched.length > 0) {
      sourceBatch = await renderSourceBatch({ sourceUrl: response.url || url.href, sourceHtml, entries: matched, publicCacheDirectory: path.join(rootDirectory, '.local', 'yuc-public-resources') });
    }
    const results = [];
    for (const [position, entry] of prepared.entries()) {
      await onProgress({
        type: 'entry-start',
        entryId: entry.entryId,
        title: entry.title,
        index: position + 1,
        total: prepared.length,
        matchedTitle: entry.match?.title ?? null,
      });
      if (!entry.match) {
        const result = { entryId: entry.entryId, requestedTitle: entry.title, status: 'not-found' };
        results.push(result);
        await onProgress({ type: 'entry-result', index: position + 1, total: prepared.length, result });
        continue;
      }

      try {
        const base = outputBasename(entry.index, entry.match.title);
        const rendered = await sourceBatch.get(entry.index);
        const extension = extensionFromImage(rendered.contentType, rendered.visualUrl || new URL(entry.match.visualUrl, url).href);
        const visualFilename = `${base}-视觉图${extension}`;
        const cardFilename = `${base}-资料卡.png`;
        await writeFile(path.join(outputDirectory, visualFilename), rendered.visual);
        await writeFile(path.join(outputDirectory, cardFilename), rendered.card);
        const creditFilename = `${base}-来源.txt`;
        const credit = [
          '作品：' + entry.match.title,
          '资料来源：長門有C / 長門番堂（YUC Wiki）',
          '原文：' + url.href,
          '许可：原站文章声明 CC BY-NC-SA，以原文的许可和例外为准。',
          '改动：由 Bangumi Easy Vote 重新排版并裁切为资料卡。',
          '原始视觉图：' + (rendered.visualUrl || new URL(entry.match.visualUrl, url).href),
          '动画视觉图等第三方素材版权归相应权利人，不因原站文章许可获得额外授权。',
          '转载资料卡请保留以上署名、出处和改动说明，并遵循非商业、相同方式共享要求。',
        ].join('\n') + '\n';
        await writeFile(path.join(outputDirectory, creditFilename), credit, 'utf8');
        const result = {
          entryId: entry.entryId,
          requestedTitle: entry.title,
          matchedTitle: entry.match.title,
          status: 'ok',
          visual: {
            filename: visualFilename,
            url: publicExportPath(season, visualFilename),
          },
          infoCard: {
            filename: cardFilename,
            url: publicExportPath(season, cardFilename),
          },
        };
        results.push(result);
        await onProgress({ type: 'entry-result', index: position + 1, total: prepared.length, result });
      } catch (error) {
        const result = {
          entryId: entry.entryId,
          requestedTitle: entry.title,
          matchedTitle: entry.match.title,
          status: 'error',
          message: error.message,
        };
        results.push(result);
        await onProgress({ type: 'entry-result', index: position + 1, total: prepared.length, result });
      }
    }

    return { catalogSize: catalog.length, outputDirectory, results, season };
  } finally {
    if (sourceBatch) {
      try {
        await sourceBatch.cleanup();
      } catch (error) {
        // Cleanup must not replace an export result or its original exception.
        console.warn('YUC 临时目录清理失败：', error.message);
      }
    }
  }
}

const isDirectRun = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  const [sourceUrl, ...titles] = process.argv.slice(2);
  if (!sourceUrl || titles.length === 0) {
    process.stderr.write('用法：node scripts/yuc-exporter.mjs <YUC季度地址> <动画名...>\n');
    process.exitCode = 1;
  } else {
    const result = await exportYucAssets({
      rootDirectory: process.cwd(),
      sourceUrl,
      entries: titles.map((title, index) => ({ entryId: `cli-${index + 1}`, title })),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.results.some((entry) => entry.status !== 'ok')) {
      process.exitCode = 2;
    }
  }
}
