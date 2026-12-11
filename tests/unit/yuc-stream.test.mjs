import assert from 'node:assert/strict';
import test from 'node:test';

import {readYucImportEvents} from '../../web/src/images/yuc-stream.js';

test('a plain-text 404 explains that the local service must be restarted', async () => {
  await assert.rejects(
    readYucImportEvents(new Response('Not found', { status: 404 }), () => {}),
    /本地服务尚未更新.*重新启动/,
  );
});

test('stream reader emits complete progress records across split network chunks', async () => {
  const encoder = new TextEncoder();
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('{"type":"entry-start","index":1'));
        controller.enqueue(encoder.encode('}\n{"type":"entry-result","index":1}\n'));
        controller.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'application/x-ndjson' } },
  );
  const events = [];

  await readYucImportEvents(response, (event) => events.push(event));

  assert.deepEqual(events, [
    { type: 'entry-start', index: 1 },
    { type: 'entry-result', index: 1 },
  ]);
});

test('stream import exposes JSON errors', async () => {
  await assert.rejects(readYucImportEvents(new Response(JSON.stringify({error:'已有 YUC 导入正在进行'}),{status:409}),()=>{}),/已有 YUC 导入正在进行/);
});
