// 只编入 smoke 构建。监听 WebView 事件，使用真正的三维视口和本机命令。
(() => {
  const { invoke } = window.__TAURI_INTERNALS__;
  const space = __TEST_SPACE__;
  let requested = false;
  let selected = false;
  function finish(ok, detail) {
    changes.disconnect();
    clearTimeout(limit);
    invoke('finish_smoke', { ok, detail });
  }
  let rendered = false;
  let running = false;
  let progress = false;
  const limit = setTimeout(() => finish(false, '超时 ' + document.body.innerText), space ? 300000 : 90000);
  const changes = new MutationObserver(advance);
  changes.observe(document.body, { childList: true, subtree: true, attributes: true });
  async function advance() {
    const error = document.querySelector('[role="alert"]');
    if (error) return finish(false, error.innerText);
    if (space && !requested && document.querySelector('.online-open') && document.querySelector('canvas')) {
      requested = true;
      document.querySelector('.online-open').click();
      return;
    }
    if (space && !selected) {
      const row = Array.from(document.querySelectorAll('.space-list small')).find(el => el.textContent === space);
      if (row) {
        selected = true;
        row.closest('button').click();
      }
      return;
    }
    if (space && !document.querySelector('.project select')?.selectedOptions[0]?.textContent.includes('· ' + space + ' ·')) return;
    if (running && document.querySelector('[role="status"]')) progress = true;
    const canvas = document.querySelector('canvas');
    if (!canvas || canvas.style.visibility !== 'visible') return;
    const action = document.querySelector('aside .primary');
    if (running || !action || action.disabled) return;
    if (action.innerText.includes('安装')) {
      return finish(true, '无引擎时离线预览可用，安装需用户确认');
    }
    running = true;
    action.click();
  }
  document.addEventListener('load', async ({target}) => {
    if (rendered || !running || !(target instanceof HTMLImageElement)) return;
    rendered = true;
    const demo = (await invoke('projects')).find(p => p.id === document.querySelector('.project select').value);
    const ok = target.naturalWidth === 640 && target.naturalHeight === 360 &&
      demo.outputs.length === 1 && progress;
    finish(ok, JSON.stringify({ demo, progress, width: target.naturalWidth, height: target.naturalHeight }));
  }, true);
  advance();
})();
