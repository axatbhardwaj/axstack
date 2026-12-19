import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { observePaint } from '../../skills/axstack-explain/assets/paint-activity.js';
import { chromiumWallTimeout, dumpChromiumPage, findChromium, RendererUnavailable } from '../../skills/axstack/scripts/mermaid-export.js';

function replay(times, { flash, interval } = {}) {
  let now = 0;
  let mutation;
  let opaque = false;
  const clock = {
    document: { getAnimations: () => [] },
    performance: { now: () => now },
    MutationObserver: class {
      constructor(callback) { mutation = callback; }
      observe() {}
      disconnect() {}
    },
    setTimeout: queueMicrotask,
    requestAnimationFrame(callback) {
      queueMicrotask(() => {
        now = times.shift();
        if (interval) opaque = now < 1000 && Math.floor(now / 100) % 2 === 1;
        if (flash) {
          opaque = true;
          mutation();
          opaque = false;
          mutation();
        }
        callback();
      });
    },
  };
  return observePaint(() => {
    if (now === undefined) throw Error('trace ended');
    return {
      width: 360, dark: false, findings: opaque ? [{ rule: 'flash' }] : [],
      elements: [{ target: 'body', shell: true, alpha: Number(opaque), image: 'none' }],
    };
  }, clock);
}

test('quiet requires both elapsed time and consecutive frames', async () => {
  await expect(replay(Array(8).fill(500))).rejects.toThrow('trace ended');
  await expect(replay(Array(20).fill(199))).rejects.toThrow('trace ended');
  expect((await replay(Array(9).fill(200))).unstable).toBeFalsy();
  await expect(observePaint(() => null, {
    document: { getAnimations: () => [] },
    MutationObserver: class { observe() {} disconnect() {} },
  })).rejects.toThrow(/evidence/);
});

test('ten 100ms ticks settle after five changed windows', async () => {
  const times = Array.from({ length: 60 }, (_, i) => (i + 1) * 20);
  const result = await replay(times, { interval: true });
  expect(result.unstable).toBeFalsy();
  expect(result.elements[0].alpha).toBe(0);
  expect(result.findings).toEqual([]);
  expect(times).toHaveLength(0);
});

test('between-frame flashes reset quiet and preserve transient evidence at the limit', async () => {
  const result = await replay(Array.from({ length: 101 }, (_, i) => i * 20), { flash: true });
  expect(result.unstable).toBe(true);
  expect(result.painted).toContainEqual(expect.objectContaining({ alpha: 1 }));
  expect(result.findings).toContainEqual({ rule: 'flash' });
});

async function exercise(observe, mode) {
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  while (innerWidth !== 360) await new Promise(requestAnimationFrame);
  const { body } = document;
  // CSSOM changes bypass MutationObserver. The frame reads must catch them.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync('body {}');
  document.adoptedStyleSheets = [sheet];
  const style = mode <= 4 ? sheet.cssRules[0].style : body.style;
  let n = 0;
  function toggle() {
    style.background = ++n % 2 ? 'white' : 'transparent';
  }
  if (mode === 'finite' || mode === 'endless') {
    body.animate({ backgroundColor: ['white', 'transparent'] }, {
      duration: 60000, fill: 'both', iterations: mode === 'finite' ? 1 : Infinity,
    });
  } else if (mode === 'recurring') {
    setInterval(() => body.animate({ background: ['white', 'transparent'] }, 80), 100);
  } else if (mode === 'custom') {
    sheet.replaceSync('@keyframes b{50%{--bg:white}}body{background:var(--bg,transparent);animation:b 2s infinite}');
  } else if (mode === 'spinner') {
    body.animate({ transform: ['none', 'rotate(360deg)'] }, { duration: 2000, iterations: Infinity });
  } else if (mode === 'frozen') {
    body.animate({ background: ['white', 'transparent'] }, { duration: 60000, fill: 'both' }).playbackRate = 0;
  } else if (mode === 'slow') {
    body.insertAdjacentHTML('beforeend', '<div>row</div>'.repeat(3000));
  } else if (mode === 'burst') {
    toggle();
    setTimeout(toggle, 60);
  } else if (mode === 'interval') {
    const timer = setInterval(() => {
      toggle();
      if (n === 10) clearInterval(timer);
    }, 100);
  } else if (mode >= 75) {
    setInterval(toggle, mode);
  } else {
    let count = 0;
    requestAnimationFrame(function tick() {
      if (++count % mode === 0) toggle();
      requestAnimationFrame(tick);
    });
  }
  const result = await observe(() => {
    const elements = [...document.querySelectorAll('body, div')].map((element) => {
      const background = getComputedStyle(element).backgroundColor;
      const alpha = Number(background === 'rgb(255, 255, 255)');
      return { shell: true, target: element.localName, background, alpha, image: 'none' };
    });
    return { width: innerWidth, dark: false, elements, findings: [] };
  });
  parent.postMessage({
    mode, unstable: !!result.unstable, alpha: result.elements[0].alpha,
    flash: result.painted?.some((paint) => paint.alpha === 1) ?? false,
    findings: result.findings,
  }, '*');
}

const browser = findChromium();
test.skipIf(!browser)('Chromium observes consecutive frames, intervals and finite paint', async () => {
  const scratch = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/paint-`);
  const modes = [1, 2, 4, 75, 87, 100, 'interval', 'slow', 'burst', 'finite', 'endless',
    'recurring', 'custom', 'spinner', 'frozen'];
  try {
    const page = `${scratch}/page.html`;
    await Bun.write(page, `<body><pre></pre><iframe hidden></iframe><script>
      const hold = document.querySelector('iframe');
      hold.contentDocument.open();
      const results = [];
      onmessage = ({ data }) => {
        results.push(data);
        if (results.length === ${modes.length}) {
          document.querySelector('pre').textContent = JSON.stringify(results);
          hold.remove();
        }
      };
      for (const mode of ${JSON.stringify(modes)}) {
        const frame = document.createElement('iframe');
        frame.style.cssText = 'position:absolute;inset:0;width:360px';
        frame.sandbox = 'allow-scripts';
        frame.srcdoc = '<body><script>onload = () => (' + ${JSON.stringify(exercise.toString())}
          + ')((' + ${JSON.stringify(observePaint.toString())} + '),' + JSON.stringify(mode)
          + ').catch(error => parent.postMessage({error:String(error)}, "*"))<\\/script>';
        document.body.append(frame);
      }
    </script>`);
    const dom = await dumpChromiumPage(browser, page).catch((error) => {
      if (!(error instanceof RendererUnavailable)
        || !error.message.startsWith('Chromium sandbox startup failed (')) throw error;
      // Only this synthetic fixture may retry without the browser sandbox.
      console.warn('Chromium sandbox startup failed. Retrying the paint fixture with --no-sandbox.');
      return dumpChromiumPage(browser, page, { browserNoSandbox: true });
    });
    const results = JSON.parse(dom.match(/<pre>([^<]+)<\/pre>/)[1]);
    expect(results.filter((entry) => entry.error)).toEqual([]);
    for (const mode of modes) {
      const result = results.find((entry) => entry.mode === mode);
      if (mode === 'recurring' || mode === 'custom') {
        expect(result.unstable, mode).toBe(true);
        expect(result.findings).toContainEqual({
          rule: 'rest-state-unstable', target: 'body',
          detail: expect.stringMatching(mode === 'custom' ? /--bg/ : /10 sampling windows/),
        });
      } else if (typeof mode === 'number' || mode === 'endless') {
        expect(result.unstable, String(mode)).toBe(true);
        expect(result.findings).toContainEqual(expect.objectContaining({ rule: 'rest-state-unstable' }));
        if (mode !== 'endless') expect(result.flash).toBe(true);
      } else {
        expect(result).toEqual({ mode, unstable: false, alpha: 0, flash: false, findings: [] });
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 2 * chromiumWallTimeout() + 5000);
