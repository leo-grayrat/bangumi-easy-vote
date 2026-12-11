async function throwImportError(response) {
  const text = await response.text();
  let payload;

  try {
    payload = JSON.parse(text);
  } catch {
    if (response.status === 404) {
      throw new Error('本地服务尚未更新，请关闭工作台后重新启动 Start.bat。');
    }
    throw new Error(`本地服务返回了无法识别的内容（HTTP ${response.status}）。`);
  }

  throw new Error(payload?.error || `获取失败：HTTP ${response.status}`);
}

export async function readYucImportEvents(response, onEvent) {
  if (!response.ok) {
    await throwImportError(response);
  }
  if (!response.body) {
    throw new Error('浏览器无法读取导出进度。');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const emitLines = async (flush = false) => {
    const lines = buffer.split('\n');
    buffer = flush ? '' : lines.pop();
    for (const line of lines) {
      if (line.trim()) await onEvent(JSON.parse(line));
    }
    if (flush && buffer.trim()) await onEvent(JSON.parse(buffer));
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    await emitLines();
  }
  buffer += decoder.decode();
  await emitLines(true);
}
