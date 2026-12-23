// Load the pinned experimental build only when needed. No media URLs leave Okima.
let pending: Promise<any> | undefined;
export function loadShaka(): Promise<any> {
  if ((window as any).shaka?.Player) return Promise.resolve((window as any).shaka);
  if (!pending) pending = new Promise<any>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/vendor/shaka-player.experimental.js';
    const timer = window.setTimeout(() => finish(new Error('Shaka load timeout')), 15000);
    function finish(error?: Error) {
      clearTimeout(timer);
      script.onload = script.onerror = null;
      if (error) { script.remove(); reject(error); }
      else resolve((window as any).shaka);
    }
    script.onload = () => (window as any).shaka?.Player ? finish() : finish(new Error('Shaka unavailable'));
    script.onerror = () => finish(new Error('Shaka download failed'));
    document.head.appendChild(script);
  }).catch(e => { pending = undefined; throw e; });
  return pending;
}
