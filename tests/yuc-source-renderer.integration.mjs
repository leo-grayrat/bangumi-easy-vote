import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { renderSourceBatch } from '../scripts/yuc-source-renderer.mjs';

test('batch renderer uses original style and returns both images, with no browser', async () => {
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  const counts = new Map();
  const server = createServer((req, res) => {
    counts.set(req.url, (counts.get(req.url) || 0) + 1);
    if (req.url === '/style.css') {
      res.setHeader('Content-Type', 'text/css');
      res.end('table{border-collapse:collapse} td{vertical-align:middle} .title_cn_r{font-size:24px;color:white;background:#333}.staff_r,.cast_r{font-size:16px;line-height:18px;vertical-align:top}.link_a_r{width:100px}');
    } else if (req.url === '/visual.gif') {
      res.setHeader('Content-Type', 'image/gif'); res.end(gif);
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const card = (title, platform='') => '<div style="float:left"><img width="180px" data-src="/visual.gif" referrerpolicy="no-referrer"></div><div><table width="500px"><tr><td colspan="2" rowspan="2"><p class="title_cn_r">'+title+'</p></td><td>type</td></tr><tr><td>tag</td></tr><tr><td class="staff_r" rowspan="2">STAFF<br>A<br>B</td><td class="cast_r" rowspan="2">CAST<br>C<br>D</td><td class="link_a_r">PV</td></tr><tr><td class="link_b_r">'+platform+'</td></tr></table></div>';
  const sourceHtml = '<html lang="zh-CN"><head><link rel="stylesheet" href="/style.css"></head><body><article><div class="post-body">'+card('动画甲')+card('动画乙','Platform')+card('未选择')+'</div></article></body></html>';
  let batch;
  try {
    batch = await renderSourceBatch({sourceUrl:url,sourceHtml,entries:[{index:0,match:{title:'动画甲'}},{index:1,match:{title:'动画乙'}},{index:2,match:{title:'不存在'}}]});
    for (const index of [0,1]) {
      const result = await batch.get(index);
      assert.deepEqual(result.visual, gif);
      assert.equal(result.card.subarray(1,4).toString(), 'PNG');
      assert.ok(Math.abs(result.card.readUInt32BE(16) - 2267) <= 1);
    }
    await assert.rejects(batch.get(2), /无法唯一定位/);
    assert.equal(counts.get('/visual.gif'), 1);
    assert.equal(counts.get('/style.css'), 1);
  } finally {
    if(batch) await batch.cleanup();
    await new Promise(resolve => server.close(resolve));
  }
});
