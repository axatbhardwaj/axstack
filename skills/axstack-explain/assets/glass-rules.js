// Serialized separately into the frame and host. Keep each export self-contained.
export function readGlass() {
  function alpha(color) {
    if (color === 'transparent') return 0;
    const match = /(?:\/|^rgba\([^)]*,)\s*(none|[\d.e+-]+)(%)?\s*\)$/i.exec(color);
    if (!match) return 1;
    return match[1] === 'none' ? 0 : Number(match[1]) / (match[2] ? 100 : 1);
  }

  const { documentElement, body } = document;
  const wrapper = [...body.children].find(node =>
    !node.matches('style, script, template, link, meta, noscript, title'));
  const elements = [];
  const paths = new Map();
  const counts = new Map();
  for (const node of document.querySelectorAll('*')) {
    const parent = node.parentElement;
    const index = counts.get(parent) ?? 0;
    counts.set(parent, index + 1);
    const path = `${paths.get(parent) ?? ''}/${node.localName}:${index}`;
    paths.set(node, path);
    const suffix = node.id ? '#' + node.id : [...node.classList].map(name => '.' + name).join('');
    const shell = node === documentElement || node === body || node === wrapper;
    const mark = !!node.closest('svg, .mark');
    const pseudos = ['', '::before', '::after'];
    if (node.matches(':modal, :popover-open')) pseudos.push('::backdrop');
    for (const pseudo of pseudos) {
      const style = getComputedStyle(node, pseudo);
      const backdrop = pseudo === '::backdrop';
      if (pseudo && !backdrop && style.content === 'none') continue;
      const background = style.backgroundColor;
      elements.push({
        path: path + pseudo, target: node.localName + suffix + pseudo, shell: shell || backdrop, mark,
        color: style.color, background, image: style.backgroundImage, alpha: alpha(background),
      });
    }
  }

  const findings = [];
  function media(query, target) {
    if (/(?:^|[^\w-])prefers-color-scheme(?![\w-])/i.test(query)) {
      findings.push({ rule: 'no-palette-switch', target, detail: 'prefers-color-scheme bypasses the live T3 theme' });
    }
  }

  const visited = new Set();
  function inspect(container, target) {
    if (!container || visited.has(container)) return;
    visited.add(container);
    if (container.media) media(container.media.mediaText, target);
    if (container instanceof CSSImportRule) inspect(container.styleSheet, '@import');
    for (const rule of container.cssRules ?? []) inspect(rule, target);
  }
  for (const node of document.querySelectorAll('link[media],style[media],source[media]')) {
    media(matchMedia(node.getAttribute('media')).media, node.localName + '[media]');
  }
  for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
    inspect(sheet, sheet.ownerNode?.localName ?? 'style');
  }
  return { width: innerWidth, dark: matchMedia('(prefers-color-scheme: dark)').matches, elements, findings };
}

export function glassFindings(samples) {
  function requireEvidence(valid) {
    if (!valid) throw new Error('incomplete glass evidence');
  }
  const text = value => typeof value === 'string' && value.length > 0;
  function validatePaint(item) {
    requireEvidence(text(item.path) && text(item.target) && typeof item.shell === 'boolean'
      && text(item.background) && text(item.image) && Number.isFinite(item.alpha)
      && item.alpha >= 0 && item.alpha <= 1);
  }

  const output = new Map();
  function add(rule, target, detail) {
    requireEvidence(text(rule) && text(target) && text(detail));
    output.set(JSON.stringify([rule, target, detail]), { rule, target, detail });
  }

  requireEvidence(Array.isArray(samples) && samples.length === 8);
  const frames = new Map();
  for (const { width, scheme, palette, dark, elements, findings, unstable = false, painted } of samples) {
    const key = `${width}:${scheme}:${palette}`;
    requireEvidence([360, 728].includes(width) && ['light', 'dark'].includes(scheme)
      && (dark === undefined || dark === (scheme === 'dark'))
      && ['A', 'B'].includes(palette) && !frames.has(key) && Array.isArray(elements)
      && Array.isArray(findings) && typeof unstable === 'boolean');
    const byPath = new Map();
    for (const item of elements) {
      validatePaint(item);
      requireEvidence(text(item.color) && typeof item.mark === 'boolean' && !byPath.has(item.path));
      byPath.set(item.path, item);
    }
    requireEvidence(byPath.get('/html:0')?.shell
      && elements.some(item => /^\/html:0\/body:\d+$/.test(item.path) && item.shell));
    for (const { rule, target, detail } of findings) add(rule, target, detail);
    if (unstable) {
      requireEvidence(Array.isArray(painted) && findings.some(f => f.rule === 'rest-state-unstable'));
    } else requireEvidence(painted === undefined);
    const paints = new Map();
    for (const item of painted ?? []) {
      validatePaint(item);
      if (!paints.has(item.path)) paints.set(item.path, new Set());
      paints.get(item.path).add(item.background);
    }
    frames.set(key, { width, scheme, palette, byPath, unstable, painted, paints });
  }

  for (const { width, scheme, palette, byPath, unstable, painted } of frames.values()) {
    const peer = frames.get(`${width}:${scheme}:${palette === 'A' ? 'B' : 'A'}`);
    for (const { path, target, shell, mark, alpha, image, background } of painted ?? byPath.values()) {
      if (alpha === 0 && image === 'none') continue;
      if (shell) {
        add('transparent-shell', target, 'computed shell background must be transparent');
      } else if (!mark) {
        const other = peer.byPath.get(path);
        const literal = peer.unstable ? peer.paints.get(path)?.has(background)
          : other ? other.background === background : !unstable;
        if (image !== 'none' || alpha > 0.34 || literal) {
          add('glass-cards', target, 'computed background must be transparent or a theme tint at most 34%');
        }
      }
    }

    const light = frames.get(`${width}:light:${palette}`);
    if (scheme !== 'dark' || unstable || light.unstable) continue;
    if (byPath.size !== light.byPath.size) {
      add('no-palette-switch', 'document', 'element structure differs between light and dark');
    }
    for (const [path, item] of byPath) {
      const other = light.byPath.get(path);
      if (!other || item.color !== other.color || item.background !== other.background || item.image !== other.image) {
        add('no-palette-switch', item.target, 'computed color or background differs between light and dark');
      }
    }
  }
  return [...output.values()];
}
