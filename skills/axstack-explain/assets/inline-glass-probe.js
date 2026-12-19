// These functions are serialized into the offline probe. Each runs in its own document.
export function inspectFrame(receipt, width, dark) {
  document.currentScript.remove();

  // Chromium has already resolved the authored CSS. Read only the alpha in its
  // computed serialization, including the slash form used for modern colors.
  function alpha(color) {
    if (color === 'transparent') return 0;
    const match = /\/\s*(none|[\d.e+-]+)(%)?\s*\)$/i.exec(color)
      ?? /^rgba\([^)]*,\s*([\d.e+-]+)(%)?\s*\)$/i.exec(color);
    if (match?.[1] === 'none') return 0;
    return match ? Number(match[1]) / (match[2] ? 100 : 1) : 1;
  }

  function describe(element) {
    const suffix = element.id ? `#${element.id}` : [...element.classList].map((name) => `.${name}`).join('');
    return element.localName + suffix;
  }

  function snapshot() {
    const { documentElement: html, body } = document;
    const metadata = 'style, script, template, link, meta, noscript, title';
    const wrapper = [...body.children].find((element) => !element.matches(metadata));
    const shell = [html, body, wrapper].filter(Boolean);
    const outlines = new Map();
    const counts = new Map();
    const elements = [];
    for (const element of document.querySelectorAll('*')) {
      const parent = element.parentElement;
      const number = counts.get(parent) ?? 0;
      counts.set(parent, number + 1);
      const path = `${outlines.get(parent) ?? ''}/${element.localName}:${number}`;
      outlines.set(element, path);
      const target = describe(element);
      const surface = { shell: shell.includes(element), mark: !!element.closest('svg, .mark') };
      const pseudos = ['', '::before', '::after'];
      if (element.matches(':modal, :popover-open')) pseudos.push('::backdrop');
      for (const pseudo of pseudos) {
        const style = getComputedStyle(element, pseudo);
        const backdrop = pseudo === '::backdrop';
        if (pseudo && !backdrop && style.content === 'none') continue;
        elements.push({
          path: path + pseudo, target: target + pseudo, ...surface, shell: surface.shell || backdrop,
          color: style.color, background: style.backgroundColor, image: style.backgroundImage,
          alpha: alpha(style.backgroundColor),
        });
      }
    }

    const findings = [];
    function media(query, target) {
      if (/(?:^|[^\w-])prefers-color-scheme(?![\w-])/i.test(query)) {
        findings.push({ rule: 'no-palette-switch', target, detail: 'prefers-color-scheme bypasses the live T3 theme' });
      }
    }

    const seen = new Set();
    function sheetRules(sheet, target) {
      if (!sheet || seen.has(sheet)) return;
      seen.add(sheet);
      media(sheet.media?.mediaText, target);
      rules(sheet.cssRules, target);
    }

    function rules(list, target) {
      for (const rule of list) {
        if (rule instanceof CSSMediaRule || rule instanceof CSSImportRule) media(rule.media.mediaText, target);
        if (rule instanceof CSSImportRule) sheetRules(rule.styleSheet, '@import');
        if (rule.cssRules) rules(rule.cssRules, target);
      }
    }

    for (const element of document.querySelectorAll('link[media],style[media],source[media]')) {
      media(matchMedia(element.getAttribute('media')).media, `${element.localName}[media]`);
    }
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      const owner = sheet.ownerNode;
      sheetRules(sheet, owner instanceof Element ? owner.localName : 'style');
    }

    return { width: innerWidth, dark: matchMedia('(prefers-color-scheme: dark)').matches, elements, findings };
  }

  function finishAnimations() {
    const findings = [];
    for (const animation of document.getAnimations()) {
      const { effect } = animation;
      const { endTime } = effect.getComputedTiming();
      if (endTime === Infinity) {
        const changesPaint = effect.getKeyframes().some((keyframe) =>
          Object.keys(keyframe).some((property) => property === 'color' || property.startsWith('background')));
        if (changesPaint) {
          const target = effect.target ? describe(effect.target) + (effect.pseudoElement ?? '') : 'document';
          findings.push({ rule: 'rest-state-unstable', target, detail: 'endless animation changes audited paint' });
        }
      } else if (Number.isFinite(endTime) && animation.playState !== 'finished') {
        // finish() cannot seek a zero-rate animation to its end.
        if (animation.playbackRate === 0) animation.currentTime = endTime;
        else animation.finish();
      }
    }
    return findings;
  }

  async function waitFrames(count) {
    for (let frame = 0; frame < count; frame++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }

  function firstChange(previous, next) {
    const index = previous.elements.findIndex((element, index) =>
      JSON.stringify(element) !== JSON.stringify(next.elements[index]));
    return next.elements[index]?.target ?? previous.elements[index]?.target
      ?? next.elements[previous.elements.length]?.target ?? 'document';
  }

  async function settle() {
    const maxWindows = 10;
    const painted = new Map();
    const findings = new Map();
    let endless = false;
    function observe() {
      const animations = finishAnimations();
      endless ||= animations.length > 0;
      const frame = snapshot();
      for (const finding of [...frame.findings, ...animations]) findings.set(JSON.stringify(finding), finding);
      for (const element of frame.elements) {
        if ((element.shell || !element.mark) && (element.alpha > 0 || element.image !== 'none')) {
          const { path, target, shell, alpha, image, background } = element;
          const paint = { path, target, shell, alpha, image, background };
          painted.set(JSON.stringify(paint), paint);
        }
      }
      return frame;
    }

    let previous = observe();
    let canonical = JSON.stringify(previous);
    let changed = '';
    // Count completed sampling windows so style reads and scheduler delays do not consume the limit.
    for (let attempt = 0; attempt < maxWindows && !endless; attempt++) {
      let quiet = true;
      // Short, unequal steps expose recurring paint within the quiet window.
      for (const [delay, frames] of [[29, 1], [37, 1], [41, 1], [47, 1], [31, 1]]) {
        if (endless) break;
        await new Promise((resolve) => setTimeout(resolve, delay));
        await waitFrames(frames);
        const current = observe();
        const next = JSON.stringify(current);
        if (next !== canonical) {
          changed ||= firstChange(previous, current);
          quiet = false;
        }
        previous = current;
        canonical = next;
      }
      if (quiet && !endless) return previous;
    }
    if (!endless) {
      findings.set('sampling-limit', {
        rule: 'rest-state-unstable', target: changed || 'document', detail: `audited state kept changing across ${maxWindows} sampling windows`,
      });
    }
    return { ...previous, unstable: true, painted: [...painted.values()], findings: [...findings.values()] };
  }

  const scheme = matchMedia('(prefers-color-scheme: dark)');
  addEventListener('load', async () => {
    try {
      await waitFrames(2);
      while (innerWidth !== width || scheme.matches !== dark) await waitFrames(1);
      parent.postMessage({ receipt, ...await settle() }, '*');
    } catch (error) {
      parent.postMessage({ receipt, error: String(error) }, '*');
    }
  }, { once: true });
}

export function inspectPage({ html, frames, base, tokens, palettes }, inspectFrame) {
  const result = document.getElementById('result');
  const pending = new Map();
  const snapshots = new Map();
  const frameKey = (width, scheme, palette) => `${width}:${scheme}:${palette}`;

  // Keep the host virtual clock paused while sandboxed frames settle in real time.
  const hold = document.createElement('iframe');
  hold.hidden = true;
  document.body.append(hold);
  hold.contentDocument.open();

  function publish(data) {
    for (const { iframe } of pending.values()) iframe.remove();
    hold.remove();
    result.dataset.status = data.error ? 'error' : 'ok';
    result.textContent = encodeURIComponent(JSON.stringify(data));
  }

  function findings() {
    const output = new Map();
    function add(rule, target, detail) {
      const entry = { rule, target, detail };
      output.set(JSON.stringify(entry), entry);
    }

    for (const entry of frames) {
      const current = snapshots.get(frameKey(entry.width, entry.scheme, entry.palette));
      const otherPalette = snapshots.get(frameKey(entry.width, entry.scheme, entry.palette === 'A' ? 'B' : 'A'));
      const otherScheme = snapshots.get(frameKey(entry.width, 'light', entry.palette));
      const compareSchemes = entry.scheme === 'dark' && !current.unstable && !otherScheme?.unstable;
      const transientPalette = current.unstable || otherPalette?.unstable;
      const peerPaint = new Map();
      if (transientPalette) {
        for (const { path, background } of otherPalette?.painted ?? otherPalette?.elements.values() ?? []) {
          if (!peerPaint.has(path)) peerPaint.set(path, new Set());
          peerPaint.get(path).add(background);
        }
      }
      for (const finding of current.findings) add(finding.rule, finding.target, finding.detail);
      for (const element of current.painted ?? current.elements.values()) {
        const { path, target, shell, mark, alpha, image, background } = element;
        const transparent = alpha === 0 && image === 'none';
        if (shell && !transparent) {
          add('transparent-shell', target, 'computed shell background must be transparent');
        }
        if (!shell && !mark && !transparent) {
          const peer = otherPalette?.elements.get(path);
          const literal = transientPalette ? peerPaint.get(path)?.has(background) : !peer || background === peer.background;
          if (image !== 'none' || alpha > 0.34 || literal) {
            add('glass-cards', target, 'computed background must be transparent or a theme tint at most 34%');
          }
        }
        if (compareSchemes) {
          const peer = otherScheme?.elements.get(path);
          if (!peer || element.color !== peer.color || background !== peer.background || image !== peer.image) {
            add('no-palette-switch', target, 'computed color or background differs between light and dark');
          }
        }
      }
      if (compareSchemes && current.elements.size !== otherScheme?.elements.size) {
        add('no-palette-switch', 'document', 'element structure differs between light and dark');
      }
    }
    return [...output.values()];
  }

  addEventListener('message', (event) => {
    const slot = pending.get(event.source);
    const observation = event.data;
    if (!slot || observation?.receipt !== slot.receipt || result.dataset.status) return;
    const { width, scheme, palette } = slot;
    if (observation.error || observation.width !== width || observation.dark !== (scheme === 'dark')) {
      publish({ error: observation.error ?? `unexpected viewport or color scheme at ${width}px ${scheme}` });
      return;
    }
    snapshots.set(frameKey(width, scheme, palette), {
      unstable: observation.unstable,
      painted: observation.painted,
      elements: new Map(observation.elements.map((element) => [element.path, element])),
      findings: observation.findings,
    });
    if (snapshots.size === frames.length) publish({ samples: [...snapshots.keys()], findings: findings() });
  });

  for (const { width, scheme, palette } of frames) {
    const iframe = document.createElement('iframe');
    const receipt = crypto.randomUUID();
    const theme = tokens.map((token, index) => `--${token}:${palettes[palette][index % palettes[palette].length]}`).join(';');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.style.width = `${width}px`;
    iframe.style.height = '768px';
    iframe.style.colorScheme = scheme;
    iframe.style.position = 'absolute';
    iframe.style.inset = '0';
    iframe.srcdoc = '<!doctype html><meta charset="utf-8">'
      + `<style>${base}:root{color-scheme:${scheme};--font-sans:system-ui;--font-mono:ui-monospace,monospace;--radius:0.5rem;${theme}}</style>`
      + `<script>(${inspectFrame})(${JSON.stringify(receipt)},${width},${scheme === 'dark'})</` + 'script>' + html;
    document.body.append(iframe);
    pending.set(iframe.contentWindow, { iframe, receipt, width, scheme, palette });
  }
}
