// These functions are serialized into the offline probe. Each runs in its own document.
export function inspectFrame(receipt) {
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
    const metadata = 'style, script, template, link, meta, noscript';
    const wrapper = [...body.children].find((element) => !element.matches(metadata));
    const shell = [html, body, wrapper].filter(Boolean);
    const outlines = new Map();
    const counts = new Map();
    const elements = [...document.querySelectorAll('*')].map((element) => {
      const parent = element.parentElement;
      const number = counts.get(parent) ?? 0;
      counts.set(parent, number + 1);
      const path = `${outlines.get(parent) ?? ''}/${element.localName}:${number}`;
      outlines.set(element, path);
      const style = getComputedStyle(element);
      return {
        path, target: describe(element), shell: shell.includes(element), mark: !!element.closest('svg, .mark'),
        color: style.color, background: style.backgroundColor, image: style.backgroundImage,
        alpha: alpha(style.backgroundColor),
      };
    });

    const findings = [];
    function media(query, target) {
      if (/(?:^|[^\w-])prefers-color-scheme(?![\w-])/i.test(query)) {
        findings.push({ rule: 'no-palette-switch', target, detail: 'prefers-color-scheme bypasses the live T3 theme' });
      }
    }

    const paint = ['background', 'background-color', 'background-image'];
    function paintsShell(element, declarations) {
      const original = element.getAttribute('style');
      try {
        element.style.setProperty('transition', 'none', 'important');
        element.style.setProperty('animation', 'none', 'important');
        element.style.setProperty('background', 'none transparent', 'important');
        for (const [property, value] of declarations) element.style.setProperty(property, value, 'important');
        const style = getComputedStyle(element);
        return style.backgroundImage !== 'none' || alpha(style.backgroundColor) !== 0;
      } finally {
        if (original === null) element.removeAttribute('style');
        else element.setAttribute('style', original);
      }
    }

    function checkState(rule, parentSelector) {
      let selector = rule.selectorText;
      if (parentSelector) {
        const parent = `:is(${parentSelector})`;
        selector = selector.includes('&') ? selector.replaceAll('&', parent) : `${parent} ${selector}`;
      }
      const declarations = paint.map((property) => [property, rule.style.getPropertyValue(property)])
        .filter(([, value]) => value);
      if (!declarations.length) return selector;

      // Preserve quoted attribute values while neutralizing state pseudo-classes.
      const states = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\.|:(?:hover|focus(?:-visible|-within)?|active)(?![\w-])/gi;
      const neutral = selector.replace(states, (token) => token.startsWith(':') ? ':is(*)' : token);
      if (selector !== neutral) {
        for (const element of shell) {
          if (element.matches(neutral) && paintsShell(element, declarations)) {
            findings.push({
              rule: 'transparent-shell', target: rule.selectorText,
              detail: `authored interaction state paints the ${describe(element)} background`,
            });
          }
        }
      }
      return selector;
    }

    const seen = new Set();
    function sheetRules(sheet, target) {
      if (!sheet || seen.has(sheet)) return;
      seen.add(sheet);
      media(sheet.media?.mediaText, target);
      rules(sheet.cssRules, target);
    }

    function rules(list, target, parentSelector = '') {
      for (const rule of list) {
        const selector = rule instanceof CSSStyleRule ? checkState(rule, parentSelector) : parentSelector;
        if (rule instanceof CSSMediaRule || rule instanceof CSSImportRule) media(rule.media.mediaText, target);
        if (rule instanceof CSSImportRule) sheetRules(rule.styleSheet, '@import');
        if (rule.cssRules) rules(rule.cssRules, target, selector);
      }
    }

    for (const element of document.querySelectorAll('link[media],style[media]')) {
      media(element.getAttribute('media'), `${element.localName}[media]`);
    }
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      const owner = sheet.ownerNode;
      sheetRules(sheet, owner instanceof Element ? owner.localName : 'style');
    }

    return { width: innerWidth, dark: matchMedia('(prefers-color-scheme: dark)').matches, elements, findings };
  }

  let answered = false;
  addEventListener('message', (event) => {
    const request = event.data;
    if (answered || event.source !== parent || request?.type !== 'inline-glass-sample'
      || document.readyState !== 'complete' || innerWidth !== request.width
      || matchMedia('(prefers-color-scheme: dark)').matches !== request.dark) return;
    answered = true;
    try {
      parent.postMessage({ receipt, ...snapshot() }, '*');
    } catch (error) {
      parent.postMessage({ receipt, error: String(error) }, '*');
    }
  });
}

export function inspectPage({ html, frames, base, tokens, palettes }, inspectFrame) {
  const result = document.getElementById('result');
  const pending = new Map();
  const snapshots = new Map();
  const frameKey = (width, scheme, palette) => `${width}:${scheme}:${palette}`;

  function publish(data) {
    clearInterval(poll);
    for (const { iframe } of pending.values()) iframe.remove();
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
      for (const finding of current.findings) add(finding.rule, finding.target, finding.detail);
      for (const [path, element] of current.elements) {
        const { target, shell, mark, alpha, image, background } = element;
        const transparent = alpha === 0 && image === 'none';
        if (shell && !transparent) {
          add('transparent-shell', target, 'computed shell background must be transparent');
        }
        if (!shell && !mark && !transparent) {
          const peer = otherPalette?.elements.get(path);
          if (image !== 'none' || alpha > 0.34 || !peer || background === peer.background) {
            add('glass-cards', target, 'computed background must be transparent or a theme tint at most 34%');
          }
        }
        if (entry.scheme === 'dark') {
          const peer = otherScheme?.elements.get(path);
          if (!peer || element.color !== peer.color || background !== peer.background || image !== peer.image) {
            add('no-palette-switch', target, 'computed color or background differs between light and dark');
          }
        }
      }
      if (entry.scheme === 'dark' && current.elements.size !== otherScheme?.elements.size) {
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
      elements: new Map(observation.elements.map((element) => [element.path, element])),
      findings: observation.findings,
    });
    if (snapshots.size === frames.length) publish({ samples: [...snapshots.keys()], findings: findings() });
  });

  // The headless virtual clock can advance before an opaque iframe has its
  // final viewport. Request samples until every frame reports its conditions.
  const poll = setInterval(() => {
    for (const [view, slot] of pending) {
      if (!snapshots.has(frameKey(slot.width, slot.scheme, slot.palette))) {
        view.postMessage({ type: 'inline-glass-sample', width: slot.width, dark: slot.scheme === 'dark' }, '*');
      }
    }
  }, 20);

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
      + `<style>${base}:root{color-scheme:${scheme};--font-sans:system-ui;${theme}}</style>`
      + `<script>(${inspectFrame})(${JSON.stringify(receipt)})</` + 'script>' + html;
    document.body.append(iframe);
    pending.set(iframe.contentWindow, { iframe, receipt, width, scheme, palette });
  }
}
