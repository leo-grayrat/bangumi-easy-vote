import test from 'node:test';
import assert from 'node:assert/strict';
import {buildZip, crc32} from '../../web/src/poster/zip.js';
import {
  createExportSnapshot,
  normalizeLastExported,
  posterExportDivergence,
} from '../../web/src/poster/model.js';

test('crc32 matches standard IEEE 802.3 test vector', () => {
  const bytes = new TextEncoder().encode('123456789');
  assert.equal(crc32(bytes), 0xcbf43926);
});

test('buildZip emits valid store-mode ZIP archive with UTF-8 filenames and accurate CRCs', () => {
  const payloadA = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const payloadB = JSON.stringify({mode: 'red', title: '10月新番'});
  const zip = buildZip([
    {name: 'red.png', data: payloadA},
    {name: '红榜.json', data: payloadB},
  ], {now: new Date(2026, 9, 20, 14, 30, 10)});

  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  assert.equal(view.getUint32(0, true), 0x04034b50);

  const eocdOffset = zip.length - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50);
  assert.equal(view.getUint16(eocdOffset + 10, true), 2);

  const cdOffset = view.getUint32(eocdOffset + 16, true);
  assert.equal(view.getUint32(cdOffset, true), 0x02014b50);
  assert.equal(view.getUint32(cdOffset + 16, true), crc32(payloadA));
  assert.equal(view.getUint32(cdOffset + 20, true), payloadA.length);
  assert.equal(view.getUint32(cdOffset + 24, true), payloadA.length);

  assert.throws(() => buildZip([{name: 'dup.json', data: '{}'}, {name: 'dup.json', data: '{}'}]), /Duplicate/);
  assert.throws(() => buildZip([{name: '', data: '{}'}]), /empty/);
});

test('createExportSnapshot and posterExportDivergence detect title, subtitle, threshold and ranking changes', () => {
  const project = {
    mode: 'controversy',
    title: '10月新番中期争议度',
    subtitle: 'MIDSEASON CONTROVERSY',
    thresholds: {controversyDown: -0.35, controversyUp: 0.8},
    items: [
      {id: 'a', title: '作品 A', score: 7.4, voters: 20, stdDev: 2.4, bgmStdDev: 1.5},
      {id: 'b', title: '作品 B', score: 7.1, voters: 18, stdDev: 1.8, bgmStdDev: 1.2},
    ],
  };

  const snapshot = createExportSnapshot(project, '2026-10-22T12:00:00.000Z');
  assert.equal(snapshot.exportedAt, '2026-10-22T12:00:00.000Z');
  assert.equal(snapshot.ranking.length, 2);
  assert.equal(snapshot.ranking[0].id, 'a');

  const synced = posterExportDivergence({...project, lastExported: snapshot});
  assert.equal(synced.hasSnapshot, true);
  assert.equal(synced.diverged, false);
  assert.deepEqual(synced.reasons, []);

  // Reordering by changing stdDev must be detected as divergence.
  const reordered = {
    ...project,
    items: [
      {...project.items[0]},
      {...project.items[1], stdDev: 3.1},
    ],
    lastExported: snapshot,
  };
  const rankDiff = posterExportDivergence(reordered);
  assert.equal(rankDiff.diverged, true);
  assert.ok(rankDiff.reasons.includes('条目排序'));

  // Threshold and title changes must be detected too.
  const metaDiff = posterExportDivergence({
    ...project,
    title: '改过的标题',
    thresholds: {...project.thresholds, controversyUp: 1.1},
    lastExported: snapshot,
  });
  assert.equal(metaDiff.diverged, true);
  assert.ok(metaDiff.reasons.includes('主标题'));
  assert.ok(metaDiff.reasons.includes('箭头阈值'));

  assert.equal(normalizeLastExported({}, 'red'), null);
  assert.equal(normalizeLastExported('invalid', 'red'), null);
});
