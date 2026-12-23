'use strict';
// Minimal loopback-only Chrome DevTools Protocol client built on Node 24's
// native WebSocket. Rejects any non-127.0.0.1 target URL.
class CdpError extends Error {}
const ensure = (ok, msg) => { if (!ok) throw new CdpError(msg); };

async function connect(wsUrl, timeoutMs = 15000) {
  ensure(typeof wsUrl === 'string' && /^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[A-Za-z0-9_-]+$/i.test(wsUrl),
    '仅允许连接本机回环调试接口。');
  const ws = new WebSocket(wsUrl);
  let seq = 0;
  const pending = new Map();
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new CdpError('浏览器调试连接已断开。'));
    }
    pending.clear();
    try { ws.close(); } catch {}
  };

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new CdpError('连接本机浏览器超时。')); }, timeoutMs);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener('error', () => { clearTimeout(timer); cleanup(); reject(new CdpError('本机浏览器调试连接失败。')); }, { once: true });
  });

  ws.addEventListener('message', ev => {
    let msg;
    try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
    if (msg.id != null && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new CdpError(msg.error.message || 'CDP 调用错误'));
      else entry.resolve(msg.result);
    }
  });
  ws.addEventListener('close', cleanup);
  ws.addEventListener('error', cleanup);

  function send(method, params = {}, sessionId = undefined, cmdTimeoutMs = 20000) {
    ensure(!closed, '浏览器调试连接已关闭。');
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new CdpError('浏览器操作超时：' + method));
      }, cmdTimeoutMs);
      pending.set(id, { resolve, reject, timer });
      const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
      ws.send(JSON.stringify(payload));
    });
  }

  async function findPageTarget(urlFilter) {
    const { targetInfos } = await send('Target.getTargets');
    return (targetInfos || []).filter(t => t.type === 'page' && (!urlFilter || urlFilter(t)));
  }

  async function attachPage(targetId) {
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    ensure(typeof sessionId === 'string' && sessionId.length > 0, '未能附着到浏览器标签页。');
    await send('Runtime.enable', {}, sessionId);
    return {
      sessionId,
      evalJs: async (expression, awaitPromise = true) => {
        const res = await send('Runtime.evaluate', {
          expression,
          returnByValue: true,
          awaitPromise
        }, sessionId, 30000);
        if (res?.exceptionDetails) {
          throw new CdpError(res.exceptionDetails.text || '页面脚本执行异常');
        }
        return res?.result?.value;
      },
      navigate: url => send('Page.navigate', { url }, sessionId),
      setDownloadDir: downloadPath => send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath,
        eventsEnabled: false
      })
    };
  }

  return { send, findPageTarget, attachPage, close: cleanup };
}

module.exports = { CdpError, connect };
