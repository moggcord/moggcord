(() => {
  if (!/^\/(?:app|channels)(?:\/|$)/.test(location.pathname)) return;
  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message?.type === 'moggcord:status') reply({ running: true });
  });
  const sendMetadata = () => {
    window.postMessage({
      type: 'vencord:meta',
      meta: {
        EXTENSION_VERSION: chrome.runtime.getManifest().version,
        EXTENSION_BASE_URL: chrome.runtime.getURL(''),
        RENDERER_CSS_URL: chrome.runtime.getURL('dist/moggcord.css')
      }
    }, location.origin);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', sendMetadata, { once: true });
  else sendMetadata();
})();
