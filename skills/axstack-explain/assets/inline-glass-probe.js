// Both entry points are serialized. Only the frame runs alongside authored scripts.
export function inspectFrame(receipt, width, dark, readGlass, observePaint) {
  document.currentScript.remove();
  const send = parent.postMessage.bind(parent);
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  if (innerWidth !== width || scheme.matches !== dark) {
    send({ receipt, error: `initial layout: ${innerWidth}px dark=${scheme.matches}` }, '*');
    return;
  }
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  addEventListener('load', async () => {
    try {
      await frame();
      while (innerWidth !== width || scheme.matches !== dark) await frame();
      send({ receipt, sample: await observePaint(readGlass) }, '*');
    } catch (error) {
      send({ receipt, error: String(error) }, '*');
    }
  }, { once: true });
}

export function inspectPage({ html, sha256, frames, base, tokens, palettes }, inspectFrame, readGlass, observePaint, glassFindings) {
  const result = document.getElementById('result');
  const pending = new Map();
  const samples = [];

  // Pause virtual time until the sandboxed frames finish in real time.
  const hold = document.createElement('iframe');
  hold.hidden = true;
  document.body.append(hold);
  hold.contentDocument.open();

  function publish(data) {
    for (const { iframe } of pending.values()) iframe.remove();
    pending.clear();
    hold.remove();
    result.dataset.status = data.error ? 'error' : 'ok';
    result.textContent = encodeURIComponent(JSON.stringify({ sha256, ...data }));
  }

  addEventListener('message', ({ source, data }) => {
    const slot = pending.get(source);
    if (!slot || data?.receipt !== slot.receipt) return;
    try {
      const { width, scheme, palette, iframe } = slot;
      const { sample, error } = data;
      if (error || sample?.width !== width || sample.dark !== (scheme === 'dark')) {
        throw new Error(error || `unexpected viewport or color scheme at ${width}px ${scheme}`);
      }
      pending.delete(source);
      iframe.remove();
      samples.push({ ...sample, scheme, palette });
      if (!pending.size) {
        const keys = samples.map(item => [item.width, item.scheme, item.palette].join(':'));
        publish({ samples: keys, findings: glassFindings(samples) });
      }
    } catch (error) {
      publish({ error: String(error) });
    }
  });

  for (const { width, scheme, palette } of frames) {
    const iframe = document.createElement('iframe');
    const receipt = crypto.randomUUID();
    const colors = palettes[palette];
    const theme = tokens.map((token, index) => `--${token}:${colors[index % colors.length]}`).join(';');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.style.cssText = `width:${width}px;height:768px;color-scheme:${scheme};position:absolute;inset:0`;
    document.body.append(iframe);
    // Flush layout before navigation so parser scripts see the final width and scheme.
    iframe.getBoundingClientRect();
    iframe.srcdoc = '<!doctype html><meta charset="utf-8">'
      + `<style>${base}:root{color-scheme:${scheme};--font-sans:system-ui;--font-mono:ui-monospace,monospace;--radius:0.5rem;${theme}}</style>`
      + `<script>(${inspectFrame})("${receipt}",${width},${scheme === 'dark'},${readGlass},${observePaint})</` + 'script>' + html;
    pending.set(iframe.contentWindow, { iframe, receipt, width, scheme, palette });
  }
}
