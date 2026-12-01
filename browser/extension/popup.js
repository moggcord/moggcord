'use strict';
(() => {
  const ext = globalThis.chrome?.runtime?.id ? globalThis.chrome : null;
  const discordApp = /^https:\/\/(?:canary\.|ptb\.)?discord\.com\/(?:app|channels)(?:[/?]|$)/;

  if (ext) {
    const { version, version_name: versionName = version } = ext.runtime.getManifest();
    const pill = document.getElementById('version');
    pill.lastChild.textContent = `v${versionName.split(' ')[0]}`;
    pill.title = `Moggcord Web ${versionName}`;
  }

  async function detectTab() {
    const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url || !discordApp.test(tab.url)) return;
    const reply = await ext.tabs.sendMessage(tab.id, { type: 'moggcord:status' }).catch(() => null);
    if (reply?.running) {
      document.body.dataset.state = 'running';
      return;
    }
    document.body.dataset.state = 'reload';
    document.getElementById('reload').addEventListener('click', async () => {
      await ext.tabs.reload(tab.id);
      window.close();
    }, { once: true });
  }
  if (ext) detectTab();

  const canvas = document.getElementById('digits');
  const context = canvas.getContext('2d');
  const glyphs = '0123456789SX$#';
  const ink = '131,163,255';
  const cellWidth = 11, lineHeight = 13, frameMs = 70, drift = 0.45, flipsPerFrame = 5;
  let grid = [], columns = 0, offset = 0, last = 0;

  const randomCell = (spread = 0.3) => Math.random() < 0.5
    ? { char: glyphs[Math.floor(Math.random() * glyphs.length)], alpha: 0.06 + Math.random() * spread }
    : null;
  const randomRow = () => Array.from({ length: columns }, () => randomCell());

  function draw() {
    context.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    context.font = '500 9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    grid.forEach((row, index) => {
      const y = index * lineHeight + offset - lineHeight + 9;
      row.forEach((item, column) => {
        if (!item) return;
        context.fillStyle = `rgba(${ink},${item.alpha})`;
        context.fillText(item.char, column * cellWidth + 2, y);
      });
    });
  }

  function tick(time) {
    if (time - last > frameMs) {
      last = time;
      offset += drift;
      if (offset >= lineHeight) {
        offset -= lineHeight;
        grid.pop();
        grid.unshift(randomRow());
      }
      for (let i = 0; i < flipsPerFrame; i++) {
        const row = grid[Math.floor(Math.random() * grid.length)];
        row[Math.floor(Math.random() * columns)] = randomCell(0.34);
      }
      draw();
    }
    requestAnimationFrame(tick);
  }

  const ratio = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.round(canvas.clientWidth * ratio);
  canvas.height = Math.round(canvas.clientHeight * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  columns = Math.ceil(canvas.clientWidth / cellWidth) + 1;
  grid = Array.from({ length: Math.ceil(canvas.clientHeight / lineHeight) + 2 }, randomRow);
  draw();
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) requestAnimationFrame(tick);
})();
