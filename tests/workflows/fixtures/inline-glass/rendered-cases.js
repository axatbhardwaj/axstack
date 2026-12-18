const reset = 'html{background:transparent}';
const card = '<main><section class="card">Sample</section></main>';
const shell = '<main><p>Sample</p></main>';
const page = (css, body = shell, head = '') =>
  `<!doctype html><html><head><style>${css}</style>${head}</head><body>${body}</body></html>`;
const fail = (name, html, rule, target) => ({ name, html, rule, target });
const pass = (name, html) => ({ name, html });
const mainTint = 'main{background:color-mix(in srgb,var(--card) 34%,transparent)}';

function paintOnLoad(action, body = shell) {
  return page(reset, `${body}<script>
    addEventListener('load', () => requestAnimationFrame(() => { ${action} }));
  </script>`);
}

export const loadPaintCases = [
  fail('opaque body painted in a load animation frame',
    paintOnLoad("document.body.style.background = '#fff';"), 'transparent-shell', 'body'),
  pass('DOM appended in a load animation frame',
    paintOnLoad("document.querySelector('main').append(document.createElement('span'));")),
  pass('theme tint applied in a load animation frame', paintOnLoad(
    "document.querySelector('.card').style.background = 'color-mix(in srgb,var(--card) 20%,transparent)';", card)),
];

const tint = 'color-mix(in srgb,var(--card) 20%,transparent)';
const opaqueBody = "document.body.style.background = '#fff';";
const appendSpan = "document.querySelector('main').append(document.createElement('span'));";
const paintCard = `document.querySelector('.card').style.background = '${tint}';`;
const scriptPage = (script, body = shell) => page(reset, `${body}<script>${script}</script>`);
const afterFrames = (code, frames) => 'requestAnimationFrame(() => {'.repeat(frames) + code + '});'.repeat(frames);
const afterLoad = (code) => `addEventListener('load', () => { ${code} });`;
const animation = (selector, property, to, timing, body) => page(
  `${reset} ${selector}{animation:paint ${timing}} @keyframes paint{to{${property}:${to}}}`, body);
const observedPaint = (action) => afterLoad(afterFrames(`
  const observer = new ResizeObserver(() => {
    observer.disconnect();
    requestAnimationFrame(() => { ${action} });
  });
  observer.observe(document.querySelector('main'));
`, 2));
const fontsPaint = (action) => afterLoad(afterFrames(`
  document.fonts.ready.then(() => requestAnimationFrame(() => { ${action} }));
`, 2));

export const settleCases = [
  ...[200, 3000].map((rows) => pass(`settling: static ${rows}-row table`, page(reset,
    `<main><table>${'<tr><td>Sample</td></tr>'.repeat(rows)}</table></main>`))),
  pass('settling: 100ms of synchronous load-frame work', paintOnLoad(
    'const start = performance.now(); while (performance.now() - start < 100) {}')),
  ...[2, 3].map((frames) => fail(`settling: opaque body after ${frames} animation frames`,
    scriptPage(afterLoad(afterFrames(opaqueBody, frames))), 'transparent-shell', 'body')),
  ...[50, 190].map((delay) => fail(`settling: opaque body after a ${delay}ms timer`,
    scriptPage(afterLoad(`setTimeout(() => { ${opaqueBody} }, ${delay});`)), 'transparent-shell', 'body')),
  fail('settling: opaque CSS fill with a 300ms delay', animation('body', 'background', '#111', '1ms 300ms forwards'),
    'transparent-shell', 'body'),
  fail('settling: 300ms CSS ramp to an 80% card', animation(
    '.card', 'background', 'color-mix(in srgb,var(--card) 80%,transparent)', '300ms forwards', card),
    'glass-cards', 'section.card'),
  pass('settling: valid 200ms CSS fade to a 20% card', animation('.card', 'background', tint, '200ms forwards', card)),
  pass('settling: span appended after two animation frames', scriptPage(afterLoad(afterFrames(appendSpan, 2)))),
  fail('settling: delayed endless background pulse', animation('body', 'background', '#111', '700ms 500ms infinite'),
    'rest-state-unstable', 'body'),
  pass('settling: endless transform-only spinner', animation('main', 'transform', 'rotate(1turn)', '700ms infinite')),
  pass('settling: five-second transform-only slide', animation('main', 'transform', 'translateX(10px)', '5s forwards')),
  fail('settling: paused WAAPI animation paints its final background', scriptPage(`
    const paint = document.body.animate({ backgroundColor: ['transparent', '#111'] }, { duration: 5000, fill: 'forwards' });
    paint.pause();
  `), 'transparent-shell', 'body'),
  fail('settling: opaque body after ResizeObserver and an animation frame',
    scriptPage(observedPaint(opaqueBody)), 'transparent-shell', 'body'),
  pass('settling: valid card after ResizeObserver and an animation frame', scriptPage(observedPaint(paintCard), card)),
  fail('settling: opaque body after fonts.ready and an animation frame',
    scriptPage(fontsPaint(opaqueBody)), 'transparent-shell', 'body'),
  pass('settling: valid card after fonts.ready and an animation frame', scriptPage(fontsPaint(paintCard), card)),
  ...[75, 85, 90, 100, 180].map((interval) => ({
    ...fail(`settling: ${interval}ms background flash preserves observed findings`, page(
      `${reset} @media (prefers-color-scheme: dark){}`, `${card}<script>
        const card = document.querySelector('.card');
        if (matchMedia('(prefers-color-scheme: dark)').matches) card.append(document.createElement('span'));
        let painted = false;
        setInterval(() => {
          painted = !painted;
          document.body.style.background = painted ? '#fff' : 'transparent';
          card.style.background = painted ? 'rgba(255,255,255,.2)' : 'transparent';
        }, ${interval});
      </script>`), 'rest-state-unstable', 'body'),
    observed: [['transparent-shell', 'body'], ['glass-cards', 'section.card'], ['no-palette-switch', 'style']],
    noComputedPaletteFinding: true,
  })),
];

export const bomShellPage = `\uFEFF${page(reset + mainTint, shell, '<title>Sample</title>')}`;

// Keep the expected token inventory independent of sentinel injection.
export const colorTokens = ('background foreground ring border input card card-foreground popover popover-foreground primary primary-foreground '
  + 'secondary secondary-foreground muted muted-foreground accent accent-foreground accent-surface accent-surface-foreground '
  + 'destructive destructive-foreground destructive-surface success success-foreground warning warning-foreground warning-surface '
  + 'info info-foreground code-background code-foreground chart-1 chart-2 chart-3 chart-4 chart-5 chart-6 sidebar sidebar-foreground sidebar-primary '
  + 'sidebar-primary-foreground sidebar-accent sidebar-accent-foreground sidebar-border sidebar-ring').split(' ');
export const colorTokenPage = page(reset, `<main>${colorTokens.map((token) =>
  `<div id="${token}" style="background:var(--${token})"></div>`).join('')}</main>
<script>
  const theme = getComputedStyle(document.documentElement);
  if (['--font-sans', '--radius', '--font-mono'].some(token => !theme.getPropertyValue(token).trim())) {
    document.body.style.background = 'red';
  }
</script>`);

function backdropPage(element, method) {
  const attributes = element === 'dialog' ? '' : 'popover';
  return page(`${reset} #surface{background:transparent;color:inherit} #surface::backdrop{background:#111}`,
    `<main><${element} id="surface" ${attributes}>Sample</${element}></main>`
    + (method ? `<script>document.getElementById('surface').${method}()</script>` : ''));
}

export const renderedCases = [
  fail('unclosed string with no later quote', page(`${reset}
    .broken { --label: "unterminated
    ; }
    body { background: white; }
  `), 'transparent-shell'),
  fail('unclosed string with a later quote', page(`${reset}
    .broken { --label: "unterminated
    ; }
    body { background: white; }
    p::before { content: "later"; }
  `), 'transparent-shell'),
  fail('unclosed comment before the reset', page(`/* open\n${reset}`), 'transparent-shell'),
  fail('invalid html comma-list member', page('html, . { background: transparent }'), 'transparent-shell'),
  fail('unknown html comma-list member', page('html, :future-state { background: transparent }'), 'transparent-shell'),
  fail('body paint via data stylesheet link', page(reset, shell,
    '<link rel="stylesheet" href="data:text/css,body%7Bbackground%3Ared%7D">'), 'transparent-shell'),
  fail('body paint via data stylesheet import', page(`@import "data:text/css,body%7Bbackground%3Ared%7D";${reset}`), 'transparent-shell'),
  fail('scoped body tint', page(`${reset} @scope (body) { & { background: color-mix(in srgb, var(--card) 34%, transparent) } }`), 'transparent-shell'),
  pass('scoped inner card tint', page(`${reset} @scope (.card) { :scope { background: color-mix(in srgb, var(--card) 20%, transparent) } }`, card)),
  pass('minified color weight', page(`${reset} .card{background:color-mix(in srgb,var(--card)20%,transparent)}`, card)),
  pass('theme token indirection', page(`${reset} .card{--surface:var(--card);background:color-mix(in srgb,var(--surface) 20%,transparent)}`, card)),
  fail('SVG stylesheet paints an HTML card', page(reset, '<main><svg><style>.card{background:red}</style></svg><section class="card">Sample</section></main>'), 'glass-cards'),
  fail('script paints the body', page(reset, `${shell}<script>document.body.style.background='red'</script>`), 'transparent-shell'),
  fail('computed light-dark text switch', page(`${reset} p{color:light-dark(red,blue)}`), 'no-palette-switch'),
  fail('computed light-dark background image on a mark', page(
    `${reset} .mark{background-image:linear-gradient(light-dark(red,blue),light-dark(red,blue))}`,
    '<main><div class="mark">Sample</div></main>'), 'no-palette-switch', 'div.mark'),
  fail('literal translucent card', page(`${reset} .card{background:rgba(255,255,255,.2)}`, card), 'glass-cards'),
  fail('unimportant layered root reset', page(`@layer base{${reset}}`), 'transparent-shell'),
  pass('important layered root reset', page('@layer base{html{background:transparent!important}}')),
  fail('empty media query in data stylesheet link', page(reset, shell,
    '<link rel="stylesheet" href="data:text/css,%40media%28prefers-color-scheme%3Adark%29%7B%7D">'), 'no-palette-switch'),
  fail('empty media query in data stylesheet import', page(`@import "data:text/css,%40media%28prefers-color-scheme%3Adark%29%7B%7D";${reset}`), 'no-palette-switch'),
  fail('prefers-color-scheme on an import condition', page(`@import "data:text/css,p%7B%7D" (prefers-color-scheme: dark);${reset}`), 'no-palette-switch'),
  fail('card with transparent color and opaque image', page(`${reset} .card{background-image:linear-gradient(red,red)}`, card), 'glass-cards'),
  fail('viewport-only shell paint', page(`${reset} @media (min-width: 700px){body{background:red}}`), 'transparent-shell'),
  fail('computed over-limit modern alpha', page(`${reset} .card{background:color-mix(in oklab,var(--card) 34.1%,transparent)}`, card), 'glass-cards'),
  pass('computed missing alpha paints transparent', page('html{background:oklch(.7 .1 30 / none)} .card{background:color(srgb 1 0 0 / none)}', card)),
  pass('percentage before theme token', page(`${reset} .card{background:color-mix(in oklch,20% var(--accent),transparent)}`, card)),
  pass('compound marks outside the shell', page(`${reset} .legend .mark.series-a{background:red}`, '<main class="legend"><i class="mark series-a"></i></main>')),
  fail('mark on the wrapper does not exempt it', page(`${reset} .mark.series-a{background:red}`, '<main class="mark series-a"></main>'), 'transparent-shell'),
  fail('wrapper after non-content elements', page(reset, '<template></template><style></style><script></script><link><meta><noscript></noscript><main style="background:red"></main>'), 'transparent-shell'),
  pass('invalid declarations with no computed paint', page(`${reset} .card{background:red bogus}`, card)),
  pass('opaque fill within SVG', page(reset, '<main><svg><foreignObject><p style="background:red">Label</p></foreignObject></svg></main>')),
  ...['accent-surface', 'accent-surface-foreground', 'destructive-surface', 'warning-surface', 'code-background', 'code-foreground']
    .map((token) => fail(`opaque card using --${token}`, page(`${reset} .card{background:var(--${token})}`, card), 'glass-cards')),
  fail('opaque root using --code-background', page('html{background:var(--code-background)}'), 'transparent-shell'),
  pass('card tint using --code-background with a fallback', page(
    `${reset} .card{background:color-mix(in srgb,var(--code-background,#222) 20%,transparent)}`, card)),
  ...['radius', 'font-mono'].map((token) => pass(`sentinel defines --${token}`, page(reset,
    `${shell}<script>if (!getComputedStyle(document.documentElement).getPropertyValue('--${token}').trim()) document.body.style.background='red';</script>`))),
  fail('UTF-8 BOM before a title and tinted wrapper', bomShellPage, 'transparent-shell'),
  fail('title before a tinted wrapper', page(reset + mainTint, `<title>Sample</title>${shell}`), 'transparent-shell'),
  fail('BOM leaves main as the first body child',
    '\uFEFF<!doctype html><html><head><title>T</title><style>html{background:transparent} body > :first-child{background:red}</style></head><body><main><p>Hi</p></main></body></html>',
    'transparent-shell', 'main'),
  fail('opaque shell before pseudo-element', page(
    `${reset} body::before{content:"";position:fixed;inset:0;background:#111;z-index:-1}`), 'transparent-shell', 'body::before'),
  pass('theme tint on a card before pseudo-element', page(
    `${reset} .card::before{content:"";background:color-mix(in srgb,var(--card) 20%,transparent)}`, card)),
  fail('literal tint on a card after pseudo-element', page(
    `${reset} .card::after{content:"";background:rgba(255,255,255,.2)}`, card), 'glass-cards', 'section.card::after'),
  fail('computed palette switch on an after pseudo-element', page(
    `${reset} p::after{content:"";color:light-dark(red,blue)}`), 'no-palette-switch', 'p::after'),
  pass('opaque pseudo-element without content', page(`${reset} body::before{content:none;background:red}`)),
  fail('opaque modal dialog backdrop', backdropPage('dialog', 'showModal'), 'transparent-shell', 'dialog#surface::backdrop'),
  fail('opaque open popover backdrop', backdropPage('div', 'showPopover'), 'transparent-shell', 'div#surface::backdrop'),
  pass('opaque backdrop on a closed dialog', backdropPage('dialog')),
  fail('palette query on a picture source', page(reset,
    '<main><picture><source media="(prefers-color-scheme: dark)"><img alt=""></picture></main>'), 'no-palette-switch', 'source[media]'),
  fail('normalized picture source catches an escaped palette feature', page(reset,
    String.raw`<main><picture><source media="(prefers-color-sch\65 me: dark)"><img alt=""></picture></main>`),
  'no-palette-switch', 'source[media]'),
  pass('normalized picture source ignores a palette feature in a comment', page(reset,
    '<main><picture><source media="(width > 0px) /* prefers-color-scheme */"><img alt=""></picture></main>')),
];
