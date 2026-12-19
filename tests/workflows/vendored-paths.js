// The pinned upstream payload only; owned front-door guidance and theme.js stay checked.
export const VENDORED_PATHS = [
  'skills/axstack/vendor/pele/pele.js',
  'skills/axstack/vendor/pele/LICENSE',
  'skills/axstack/vendor/mermaid/mermaid.min.js',
  'skills/axstack/vendor/mermaid/LICENSE',
  'skills/axstack/vendor/mermaid/ELK-LICENSE',
  'skills/axstack/vendor/mermaid/THIRD-PARTY-NOTICES',
  'skills/axstack-anatomy/kit/**',
  'skills/axstack-anatomy/scripts/**',
  'skills/axstack-anatomy/references/**',
  'skills/axstack-anatomy/examples/**',
  'skills/axstack-anatomy/ANATOMY.md',
  'skills/axstack-anatomy/README.md',
  'skills/axstack-anatomy/CHANGELOG.md',
  'skills/axstack-anatomy/LICENSE',
  'skills/axstack-explain/references/frontend-design/FRONTEND-DESIGN.md',
  'skills/axstack-explain/references/frontend-design/LICENSE.txt',
  'skills/axstack-teach/SOCRATIC-TUTOR.md',
  'skills/axstack-teach/LICENSE.md',
  'skills/axstack-plan/references/grill-me/GRILL-ME.md',
  'skills/axstack-plan/references/grill-me/GRILL-ME.yaml',
  'skills/axstack-plan/references/grill-me/GRILLING.md',
  'skills/axstack-plan/references/grill-me/GRILLING.yaml',
  'skills/axstack-plan/references/grill-me/LICENSE',
];

export const isVendored = (path) => VENDORED_PATHS.some((pattern) =>
  pattern.endsWith('/**') ? path.startsWith(pattern.slice(0, -2)) : path === pattern);
