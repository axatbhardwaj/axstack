const reset = 'html{background:transparent}';
const card = '<main><section class="card">Sample</section></main>';
const shell = '<main><p>Sample</p></main>';
const page = (css, body = shell, head = '') =>
  `<!doctype html><html><head><style>${css}</style>${head}</head><body>${body}</body></html>`;
const fail = (name, html, rule) => ({ name, html, rule });
const pass = (name, html) => ({ name, html });
const mainTint = 'main{background:color-mix(in srgb,var(--card) 34%,transparent)}';

export const bomShellPage = `\uFEFF${page(reset + mainTint, shell, '<title>Sample</title>')}`;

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
  fail('literal translucent card', page(`${reset} .card{background:rgba(255,255,255,.2)}`, card), 'glass-cards'),
  fail('authored shell hover', page(`${reset} main:hover{background:red}`), 'transparent-shell'),
  fail('authored shell focus within', page(`${reset} main:focus-within{background:var(--card)}`), 'transparent-shell'),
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
  ...['@media (min-width:1px)', '@supports (display:grid)', '@layer x'].map((group) =>
    fail(`authored shell hover with declarations inside ${group}`, page(
      `${reset} main:hover{${group}{background:red}}`), 'transparent-shell')),
  fail('authored shell hover with declarations after a nested rule',
    page(`${reset} main:hover{.x{} background:red}`), 'transparent-shell'),
  ...[':scope', '&'].map((selector) => pass(`scoped inner card hover via ${selector}`, page(
    `${reset} @scope (.card){${selector}:hover{background:color-mix(in srgb,var(--card) 20%,transparent)}}`, card))),
  pass('inner scope excludes an outer shell hover selector', page(`${reset} @scope (.card){main:hover{background:red}}`, card)),
  fail('scoped shell hover via the scope root', page(`${reset} @scope (main){&:hover{background:red}}`), 'transparent-shell'),
  fail('UTF-8 BOM before a title and tinted wrapper', bomShellPage, 'transparent-shell'),
  fail('title before a tinted wrapper', page(reset + mainTint, `<title>Sample</title>${shell}`), 'transparent-shell'),
  fail('authored shell hover uses a same-rule custom property',
    page(`${reset} main:hover{--bg:red;background:var(--bg)}`), 'transparent-shell'),
];
