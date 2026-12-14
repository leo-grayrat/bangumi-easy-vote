// Serialise local writes and replay an unconfirmed snapshot before a newer one.
export function createRevisionedSaver() {
  let pending = Promise.resolve();
  const unconfirmed = new Map();

  return function save(url, key, value, id, revisions, fetchImpl) {
    const snapshot = JSON.stringify(value);
    const request = pending.catch(()=>{}).then(async()=>{
      async function send(body) {
        unconfirmed.set(url,body);
        const response = await fetchImpl(url,{
          method:'PUT',headers:{'content-type':'application/json'},body,
        });
        // A rejected client request cannot have committed this snapshot.
        if (response.status >= 400 && response.status < 500) unconfirmed.delete(url);
        const result = await response.json().catch(()=>null);
        if (!response.ok) throw new Error(result?.error || `本地保存失败（HTTP ${response.status}）`);
        if (typeof result?.revision !== 'string') throw new Error('本地保存响应格式无效。');
        revisions.set(id,result.revision);
        unconfirmed.delete(url);
      }
      const previous = unconfirmed.get(url);
      if (previous !== undefined) {
        await send(previous);
        if (JSON.stringify(JSON.parse(previous)[key]) === snapshot) return;
      }
      await send(JSON.stringify({[key]:JSON.parse(snapshot),revision:revisions.get(id) ?? null}));
    });
    pending = request;
    return request;
  };
}
