import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { loadedReferences, prohibits, requires, sentences } from './prose-contract.js';

const root = `${import.meta.dir}/../..`;
const explain = 'skills/axstack-explain/SKILL.md';
const qa = 'skills/axstack-explain/references/visual-qa.md';
const pages = 'skills/axstack-explain/references/inline-pages.md';
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');

// Prompt contracts, not live compliance. Existing explain coverage predates
// diagram routing, card exemptions, and finalize-bound QA. Each mutation uses
// the real source in memory; tests never write tracked files.

// Outcome model: each format claim in an owning passage applies always, only
// on a request, or only without one. "if/when/on/only on" gate it on the
// request; "unless/except/without" (or a negated condition) apply it without
// the request; "Otherwise F" takes the opposite of the prior sentence's
// condition. A condition opening a clause binds forward, any other binds
// backward. A format named inside a condition is its object, not a claim.
const denied = /\b(?:no|not|never|skip|avoid\w*|optional(?:ly)?|may)\b/i;
const formats = [['chat', /\bchat\b|\bMarkdown\b|\bMermaid\b|\bprose\b/gi],
  ['page', /\b(?:inline|visual) (?:T3 )?pages?\b/gi], ['html', /\bstandalone HTML\b/gi],
  ['other', /\banother format\b|\b(?:a )?different format\b|\bother formats?\b|\bPDF\b|\bEPUB\b|\bDOCX\b/gi]];
const keys = 'only (?:on|if|when)|except (?:on|if|when)|if|when|on|by|upon|unless|without';
// A condition starts at the keyword nearest its request word and ends at the request's object.
const condition = new RegExp(String.raw`\b(?:${keys})\b(?:(?!\b(?:${keys})\b)[^,;.])*?\b(?:requests?|requested|asks?|asked)\b`
  + String.raw`(?:\s+(?:for\s+)?(?:an?\s+)?(?:visual|another format|different format|it)\b)?`, 'gi');
const negative = /^(?:unless|except|without)\b/i;
const defaultMark = /\bby default\b|\bdefaults? to\b|\b(?:usual|normal|standard|default) (?:format|route|output)\b|\b(?:usually|normally)\b/gi;
const complement = /^(?:otherwise|else|in (?:all )?other cases)\b/i;
// Only the user may make the explicit visual request that opens a page.
const userRequest = (text) => /\bexplicit(?:ly)?\b/i.test(text) && /\bvisual\b/i.test(text)
  && !/\b(?:driver|agent|author|reviewer|worker|assistant|model|system)\b/i.test(text);
function outcomes(units) {
  const status = [];
  let previous = [];
  for (const unit of units) {
    const conditions = [...unit.matchAll(condition)];
    const inside = (at) => conditions.some((c) => at >= c.index && at < c.index + c[0].length);
    const marks = formats.flatMap(([kind, pattern]) => [...unit.matchAll(pattern)].map((m) => ({ kind, at: m.index })))
      .filter((m) => !inside(m.at)).sort((a, b) => a.at - b.at);
    const before = (at) => marks.filter((m) => m.at < at).at(-1)?.kind;
    const after = (at) => marks.find((m) => m.at > at)?.kind;
    const opens = (at) => /(?:^|[,;:]|\band)\s*$/i.test(unit.slice(0, at)) && after(at);
    const own = conditions.map((c) => ({ kind: opens(c.index) ? after(c.index) : before(c.index), text: c[0],
      when: negative.test(c[0]) !== denied.test(c[0].replace(negative, '')) ? 'without' : 'request' }));
    for (const m of unit.matchAll(defaultMark)) {
      own.push({ kind: /^by/i.test(m[0]) ? before(m.index) ?? after(m.index) : after(m.index) ?? before(m.index), when: 'always' });
    }
    const prior = previous.at(-1);
    if (complement.test(unit.trim()) && marks[0]) {
      own.push({ kind: marks[0].kind, text: prior?.text ?? '', when: prior?.when === 'request' ? 'without' : 'request' });
    }
    for (const { kind } of marks) if (!own.some((claim) => claim.kind === kind)) own.push({ kind, when: 'always' });
    status.push(...own);
    previous = own.filter(({ when }) => when !== 'always');
  }
  const kinds = (when) => new Set(status.filter((claim) => when.includes(claim.when)).map(({ kind }) => kind));
  const requested = kinds(['request']);
  return { status, requested, without: kinds(['always', 'without']), with: requested.size ? requested : kinds(['always']) };
}
const sole = (set, kind) => set.size === 1 && set.has(kind);
// Closed vocabulary: after removing a rule's declared phrases, no content word
// may remain, so an undeclared word (image, updated, EPUB, whenever) fails closed.
const functionWords = /\b(?:a|an|the|as|in|to|of|for|with|under|on|by|if|when|is|are|do|does|and|that|this|its|their|it)\b/gi;
const closed = (text, vocabulary) => !/\w/.test(vocabulary
  .reduce((rest, phrase) => rest.replace(phrase, ' '), text.replace(/<[^>]+>/g, ' ')).replace(functionWords, ' '));
const has = (text, ...anchors) => anchors.every((anchor) => anchor.test(text));
const words = {
  deliver: /\b(?:deliver|answer|present|give|put|render|show|use|get|receive|create|make|produce|add|follow|see|stay|switch)\w*\b/gi,
  keep: /\b(?:keep|retain|preserve|maintain|stay|remain)\w*\b/gi,
  helpful: /\b(?:when|if|where) (?:helpful|useful)\b/gi,
  mermaid: /\b(?:native )?Mermaid(?: (?:fences?|diagrams?|blocks?))?/gi,
  chat: /\bchat\b|\bMarkdown\b|\bprose\b/gi,
  page: /\b(?:inline|that|this) (?:T3 )?pages?\b/gi,
  gate: /\bonly\b|\bexplicit(?:ly)?\b|\bvisual\b|\brequests?\b|\basks?\b|\buser\b|\botherwise\b|\bunless\b/gi,
};
const eligible = /\b(?:meet|meets|meeting|satisfy|satisfies|satisfying|within|match|matches|matching) the description's conditions/gi;
const chatRoutes = [/workflow ceremonies/gi, /diagram-led explanations/gi, /explicit chat requests?/gi,
  /answers? outside the description's conditions/gi, /interim blocked status(?: under Delivery)?/gi];
const chatDelivery = (units, subject, extra) => {
  const text = units.join('. ');
  const outcome = outcomes(units);
  return !denied.test(text) && has(text, subject, /\bchat\b/i, /Markdown|prose/i, /native Mermaid fences/i, ...extra.anchors)
    && sole(outcome.without, 'chat') && !outcome.requested.has('chat')
    && closed(text, [new RegExp(subject.source, 'gi'), words.deliver, words.chat, words.mermaid, defaultMark, ...extra.vocabulary]);
};
// Each protected subject keeps both its routes and its formats.
const keepsBoth = (clause) => has(clause, new RegExp(words.keep.source, 'i'), /\broutes\b/i, /\bformats\b/i);
const eachSubjectKeepsBoth = (text) => {
  if (/prototype pages and whiteboard defense|whiteboard defense and prototype pages/i.test(text)) return keepsBoth(text);
  const [first, second] = [text.search(/prototype pages/i), text.search(/whiteboard defense/i)].sort((a, b) => a - b);
  return first >= 0 && keepsBoth(text.slice(first, second)) && keepsBoth(text.slice(second));
};
// Each rule judges its whole owning passage.
const owns = {
  chatList: ([list, ...rest]) => !denied.test(list) && chatRoutes.every((route) => new RegExp(route.source, 'i').test(list))
    && /\bchat\b/i.test(list) && (/\bonly\b/i.test(list) || (rest.length === 1 && !denied.test(rest[0])
      && /^(?:outside (?:these|those) cases|otherwise|in (?:all )?other cases)\b.*\b(?:visual route|inline (?:T3 )?pages?)\b/i.test(rest[0])))
    && closed(list, [...chatRoutes, words.deliver, /\bchat\b|\bonly\b|\bor\b/gi]),
  ceremony: (units) => chatDelivery(units, /workflow ceremonies/i, { anchors: [/\b(?:when|if|where) (?:helpful|useful)\b/i], vocabulary: [words.helpful] }),
  diagramLed: (units) => chatDelivery(units, /diagram-led explanations/i, { anchors: [], vocabulary: [] }),
  readbackGate: (units) => {
    const text = units.join('. ');
    const outcome = outcomes(units);
    return !denied.test(text) && has(text, /spec readbacks?/i, /inline (?:T3 )?pages?/i)
      && sole(outcome.with, 'page') && !outcome.without.has('page')
      && outcome.status.filter(({ when }) => when === 'request').every(({ text: gate }) => userRequest(gate))
      && closed(text, [/spec readbacks?/gi, words.deliver, words.page, words.chat, words.gate]);
  },
  routes: (units) => {
    const text = units.join('. ');
    return !denied.test(text) && eachSubjectKeepsBoth(text)
      && closed(text, [/prototype pages/gi, /whiteboard defense/gi, words.keep, /\b(?:own|existing|current|same|both)\b/gi, /\broutes\b/gi, /\bformats\b/gi]);
  },
  pageDefault: (units) => {
    const text = units.join('. ');
    const outcome = outcomes(units);
    return !denied.test(text) && has(text, /non-diagram layouts/i, /inline (?:T3 )?pages?/i, new RegExp(eligible.source, 'i'))
      && sole(outcome.without, 'page') && !outcome.requested.size
      && closed(text, [/non-diagram layouts/gi, eligible, words.deliver, words.page, defaultMark]);
  },
  html: (units) => {
    const text = units.join('. ');
    const outcome = outcomes(units);
    return !denied.test(text) && has(text, /standalone HTML/i, /Publish articles?/i)
      && sole(outcome.without, 'html') && !outcome.requested.has('html')
      && closed(text, [/Publish(?: articles?)?/gi, /standalone HTML/gi, defaultMark, words.deliver, words.keep,
        /\bunless\b|\buser\b|\brequests?\b|\basks?\b/gi, /\b(?:another|a different) format\b/gi, /\b(?:article )?adaptation workflow\b/gi]);
  },
};
// Ownership: the format rules live in Explain's "Choose proportional output"
// section. A rule owns its first subject sentence plus every following sentence
// that names the same subject or attaches as a continuation (a fallback, or an
// imperative format claim naming no rule subject). The whole passage is judged.
const section = (text) => text.split(/^##\s*2\.[^\n]*$/m)[1]?.split(/^##\s*3\./m)[0] ?? '';
const subjects = /\b(?:workflow ceremonies|diagram-led explanations|spec readbacks?|prototype pages|whiteboard defense|non-diagram layouts|Publish articles?)\b/i;
const claimsFormat = (unit) => [...formats.map(([, pattern]) => pattern), defaultMark].some((pattern) => new RegExp(pattern.source, 'i').test(unit));
const continues = (unit) => /^(?:otherwise|else|outside (?:these|those) cases|in (?:all )?other cases)\b/i.test(unit.trim())
  || (/^(?:use|render|follow|see|deliver|present|show|make|create|give|switch|stay|keep|add|put|get|if|when|unless|only)\b/i.test(unit.trim())
    && !subjects.test(unit) && claimsFormat(unit));
function ownedSpan(rule, units) {
  const first = units.findIndex(rule.anchor);
  if (first < 0) return null;
  let end = first + 1;
  while (end < units.length && (rule.anchor(units[end]) || continues(units[end]))) end += 1;
  return units.slice(end).some(rule.anchor) ? null : units.slice(first, end);
}
const chatListAnchor = (unit) => /\bchat\b/i.test(unit) && /workflow ceremonies/i.test(unit) && /diagram-led explanations/i.test(unit) && !/Mermaid/i.test(unit);

// Reviewer probes from PR #789 reviews r1-r4 and the step-back advice.
const pageDefault = 'Deliver workflow ceremonies and diagram-led explanations as an inline page by default, with Markdown and native Mermaid fences in chat on request.';
const chatListText = "workflow ceremonies, diagram-led explanations, explicit chat requests, answers outside the description's conditions, or interim blocked status under Delivery";
const eligibleLayouts = "non-diagram layouts that meet the description's conditions";

// Format-routing claims: anchored on their subject, owned independently of
// whether they pass, and exercised through removal, rewording, negation,
// counterexamples and equivalents in the full test path.
const claimRules = [
  { name: 'limited chat path', owns: owns.chatList,
    anchor: chatListAnchor,
    rewording: `Chat is used only for ${chatListText}.`,
    inversions: [([list, ...rest]) => [`${list} and whenever a visual page could be authored`, ...rest].join('. '), `Use chat for ${chatListText}.`,
      `Use chat for ${chatListText}. Outside these cases do not use the applicable visual route.`],
    equivalents: [`Use chat for ${chatListText}. Outside these cases use the applicable visual route.`] },
  { name: 'ceremony chat delivery', owns: owns.ceremony,
    anchor: (unit) => /workflow ceremonies/i.test(unit) && claimsFormat(unit) && !chatListAnchor(unit),
    rewording: 'Answer workflow ceremonies in chat with Markdown, adding native Mermaid fences when useful.',
    inversions: [pageDefault, 'Deliver workflow ceremonies as Markdown in chat only on request, adding native Mermaid fences when helpful.'],
    equivalents: ['Workflow ceremonies get Markdown in chat and add native Mermaid fences if helpful.'] },
  { name: 'diagram-led chat delivery', owns: owns.diagramLed,
    anchor: (unit) => /diagram-led explanations/i.test(unit) && claimsFormat(unit) && !chatListAnchor(unit),
    rewording: 'Answer diagram-led explanations in chat as prose with native Mermaid fences.',
    inversions: [pageDefault, 'Deliver diagram-led explanations as Markdown with Mermaid images in chat.'],
    equivalents: ['Diagram-led explanations get Markdown with native Mermaid fences in chat.'] },
  { name: 'spec readback page on request', owns: owns.readbackGate,
    anchor: (unit) => /spec readbacks?/i.test(unit) && claimsFormat(unit),
    rewording: 'Spec readbacks get an inline page only on an explicit visual request.',
    inversions: ['Spec readbacks use inline pages by default, switching to chat only on explicit visual request.',
      'Spec readbacks get an inline page by default and also on an explicit visual request.',
      'Spec readbacks use inline pages only on explicit visual request or whenever the driver prefers.',
      'Spec readbacks use inline pages on explicit visual request, or whenever the driver prefers.',
      'Unless the user explicitly asks for a visual, render the spec readback as an inline T3 page. Otherwise use chat.',
      'Spec readbacks use inline pages even without an explicit visual request.',
      'Spec readbacks use inline pages only on visual request.',
      'If the user explicitly asks for a visual, render the spec readback as an inline T3 page. Otherwise use an inline page.',
      'Use chat for spec readbacks unless the driver explicitly asks for a visual. Otherwise render spec readbacks as an inline T3 page.'],
    equivalents: ['If the user explicitly asks for a visual, render the spec readback as an inline T3 page. Otherwise use chat.',
      'Spec readbacks get an inline page only when the user explicitly asks for a visual.',
      'Only on an explicit visual request do spec readbacks use inline pages.',
      'Use chat for spec readbacks unless the user explicitly asks for a visual. Otherwise render spec readbacks as an inline T3 page.'] },
  { name: 'preserved Explain routes', owns: owns.routes,
    anchor: (unit) => /prototype pages/i.test(unit) && /whiteboard defense/i.test(unit),
    rewording: 'Prototype pages and whiteboard defense retain their routes and formats.',
    inversions: ['Keep prototype pages and whiteboard defense under new routes and formats.',
      'Keep prototype pages and whiteboard defense on their existing routes and replace their formats.',
      'Prototype pages and whiteboard defense keep their routes and get updated formats.',
      'Prototype pages keep their formats and whiteboard defense keeps its routes.'],
    equivalents: ['Prototype pages and whiteboard defense preserve their routes and formats.',
      'Whiteboard defense and prototype pages retain both their existing routes and their formats.'] },
  { name: 'inline page default', owns: owns.pageDefault,
    anchor: (unit) => /non-diagram layouts/i.test(unit),
    rewording: `Make an inline page by default for ${eligibleLayouts}.`,
    inversions: [`Create chat answers by default for ${eligibleLayouts}, making an inline page only on request.`,
      `Create an inline page only on request for ${eligibleLayouts}.`,
      'Create an inline page by default for all non-diagram layouts, including those outside the description’s conditions.',
      'Create an inline page by default for non-diagram layouts.',
      "Create an inline page by default for non-diagram layouts, whether or not they meet the description's conditions."],
    equivalents: [`The usual format for ${eligibleLayouts} is an inline page.`,
      "By default, non-diagram layouts that satisfy the description's conditions get an inline page."] },
  { name: 'Publish standalone HTML default', owns: owns.html,
    anchor: (unit) => /standalone HTML/i.test(unit) && /\bPublish articles?\b(?!\s+adaptations?)/i.test(unit),
    rewording: 'Publish articles default to standalone HTML.',
    inversions: ['Publish articles use PDF by default and standalone HTML by request.',
      'Publish articles default to EPUB or standalone HTML.', 'Publish articles default to standalone HTML or EPUB.',
      'Publish articles default to PDF or standalone HTML.', 'Publish articles use standalone HTML only on request.',
      'Publish articles never default to standalone HTML and keep their adaptation workflow.',
      'Publish articles avoid standalone HTML except when the user requests it.',
      'Publish articles default to standalone HTML. Use another format by default.'],
    equivalents: ['Publish articles are standalone HTML unless the user requests another format.',
      'Use standalone HTML for Publish articles by default, and keep the article adaptation workflow.'] },
];

const rules = [
  ['shared page gate owner', 'skills/axstack/references/ui-verification.md', [/follow|read/i, /page checks/i],
    /follow|read/i, 'ignore', 'Read [Inline pages](../../axstack-explain/references/inline-pages.md) for the page checks.', null, '../../axstack-explain/references/inline-pages.md'],
  ['discovery triggers', explain, [/description: When/i, /asks how, why, explain, or show/i, /do not understand|cannot understand/i, /spec.*finaliz/i, /judge.*need to understand/i, /use axstack-explain/i, /show how it works/i, /exists/i, /missing/i, /unverified/i],
    /use axstack-explain/i, 'ignore axstack-explain', 'description: When the user asks how, why, explain, or show, says they cannot understand, a spec is being finalized, or you judge they need to understand something, use axstack-explain to show how it works and what exists, is missing, or remains unverified.', /do not understand|cannot understand/i],
  ['diagram-led content', explain, [/diagram-led/i, /main content/i, /structure/i, /flow/i, /sequence/i, /state/i, /map/i, /prose/i],
    /main content/i, 'incidental detail', 'An explanation is diagram-led when the diagram shows its main content, such as a structure, flow, sequence, state or map, with prose as annotation.'],
  ['Mermaid routing', explain, [/diagrams/i, /follow|read/i], /follow|read/i, 'ignore',
    'For diagrams, read [Mermaid](references/mermaid.md).', null, 'references/mermaid.md'],
  ['requested artifact format', explain, [/explicitly requested artifact format/i, /honou?r|use/i],
    /honou?r|use/i, 'ignore', 'Use an explicitly requested artifact format.'],
  ['page QA routing', explain, [/inline pages/i, /follow|read/i],
    /follow|read/i, 'ignore', 'For inline pages, read [Inline pages](references/inline-pages.md).', null, 'references/inline-pages.md'],
  ['non-inline visual QA routing', explain, [/every explicitly requested (?:HTML or visual|visual or HTML) artifact/i, /outside inline T3 pages|separate from inline T3 pages/i, /follow|read/i],
    /every/i, 'some', 'For every explicitly requested visual or HTML artifact separate from inline T3 pages, read [Visual QA](references/visual-qa.md).', null, 'references/visual-qa.md'],
  ['independent claim review', explain, [/require|obtain/i, /independent/i, /axstack-explainer-review/i, /consequential or complex claims/i, /on request/i],
    /require|obtain/i, 'waive', 'Obtain independent axstack-explainer-review for consequential or complex claims or on request.'],
  ['consequential examples', explain, [/consequential claims/i, /include|cover/i, /gap or missing-claim reports/i, /blast-radius safety facts/i, /spec readbacks/i],
    /include|cover/i, 'exclude', 'Consequential claims cover gap or missing-claim reports, blast-radius safety facts, and spec readbacks.'],
  ['reply complements page', explain, [/reply/i, /add|contain/i, /only/i, /page omits/i],
    /only/i, 'everything beyond what', 'The reply contains only what the page omits.'],
  ['explain ownership', explain, [/explain owns/i, /evidence gathering/i, /claim labels/i, /700-word cap/i, /dispatch/i, /delivery/i],
    /explain owns/i, 'diagram owns', 'Explain owns evidence gathering, claim labels, the 700-word cap, dispatch, and delivery.'],
  ['all page words counted', explain, [/count|include/i, /node labels/i, /headings/i, /captions/i, /all page text/i],
    /count|include/i, 'exclude', 'Include node labels, headings, captions, and all page text in the word count.'],
  ['essential answers and evidence visible', explain, [/essential answers/i, /hidden|hide/i, /links/i, /evidence/i, /silently discard/i],
    /must not be hidden behind links, and evidence must not be silently discarded|never hide/i, 'must be hidden', 'Never hide essential answers behind links or silently discard evidence.', /must not be hidden behind links, and evidence must not be silently discarded|never hide/i],
  ['one page', pages, [/publish|show/i, /one page per answer/i],
    /one/i, 'multiple', 'Show one page per answer.'],
  ['live theme', pages, [/use|follow/i, /T3 theme variables/i, /live theme/i],
    /live/i, 'fixed', 'Follow the live theme with T3 theme variables.'],
  ['theme override', pages, [/only|alone/i, /explicit user theme request/i, /overrides/i],
    /only|alone/i, 'any inferred preference or', 'An explicit user theme request alone overrides the page theme.'],
  ['fluid width', pages, [/use|keep/i, /fluid width/i],
    /fluid/i, 'fixed', 'Keep fluid width.'],
  ['embed viewport heights', pages, [/viewport heights/i],
    /never use|do not use/i, 'use', 'Do not use viewport heights.', /never use|do not use/i],
  ['content height', pages, [/let/i, /content/i, /set/i, /page height/i],
    /content/i, 'viewport', 'Let content set the page height.'],
  ['chart heights', pages, [/fixed chart heights/i, /use|set/i],
    /fixed/i, 'viewport', 'Set fixed chart heights.'],
  ['frame height', pages, [/height/i, /larger contentHeight/i, /two previews/i, /capped at 2000/i, /set|use/i],
    /larger/i, 'smaller', 'Use the larger contentHeight of the two previews for height, capped at 2000.'],
  ['content chooses shape', pages, [/choose|derive/i, /shape from.*content/i, /fixed template/i],
    /from.*content/i, 'from a fixed template', 'Derive the shape from the content rather than a fixed template.'],
  ['content layout mapping', pages, [/map|match/i, /stages.*connected diagram/i, /sequence.*timeline/i, /comparison.*side by side or table/i, /separate equal items.*list/i],
    /map|match/i, 'ignore', 'Match stages to a connected diagram, sequence to a timeline, comparison to side by side or table, and separate equal items to a list.'],
  ['network resources', pages, [/network resources/i, /CDN scripts/i, /fonts/i, /images/i, /Mermaid/i],
    /never load|do not load/i, 'load', 'Do not load network resources, including CDN scripts, fonts, images, or Mermaid.', /never load|do not load/i],
  ['inline images and paths', pages, [/images/i, /data:/i, /use|embed/i],
    /data:/i, 'https:', 'Embed images as data: URIs.'],
  ['absolute local paths', pages, [/absolute local paths/i],
    /never include|do not include/i, 'include', 'Do not include absolute local paths in page bytes.', /never include|do not include/i],
  ['plain links', pages, [/allow|permit/i, /plain.*href.*links/i, /source links/i, /GitHub URLs/i, /path@(?:sha|<sha>)/i],
    /allow|permit/i, 'reject', 'Permit plain <a href> links, with GitHub URLs or path@<sha> for source links.'],
  ['diagram alternative', pages, [/embed|insert/i, /pre-rendered SVG/i, /Mermaid diagrams/i, /text alternative/i],
    /text alternative/i, 'image-only labels', 'Insert pre-rendered SVG for Mermaid diagrams with a text alternative.'],
  ['page word count', pages, [/count|include/i, /page and reply together/i, /700-word/i],
    /together/i, 'separately', 'Include page and reply together in the 700-word cap.'],
  ['page text measurement', pages, [/use|measure/i, /body.*textContent/i, /minus script and style/i, /collapsed content/i, /SVG labels/i],
    /minus/i, 'plus', 'Measure body textContent minus script and style, including collapsed content and SVG labels.'],
  ['no page card exemption', pages, [/inline pages/i, /card exemption/i],
    /have no|never receive/i, 'receive', 'Inline pages never receive a card exemption.', /have no|never receive/i],
  ['static preference', pages, [/prefer|favor/i, /static pages/i],
    /prefer|favor/i, 'avoid', 'Favor static pages.'],
  ['interactive definition', pages, [/interactive/i, /means|defined/i, /script/i, /form controls/i, /details/i],
    /script/i, 'plain links', 'Interactive is defined as having script, form controls, or <details>.'],
  ['links stay static', pages, [/plain links/i, /interactive/i],
    /are not|never count as/i, 'are', 'Plain links never count as interactive.', /are not|never count as/i],
  ['resource attribute scan', pages, [/scan/i, /exact bytes/i, /every page/i, /remote.*src.*srcset.*href/i, /loaded resources/i],
    /every/i, 'some', 'For every page, scan its exact bytes for remote src, srcset, and href on loaded resources.'],
  ['CSS and API scan', pages, [/scan/i, /@import/i, /\burl\(/i, /fetch/i, /XHR/i, /WebSocket/i, /EventSource/i, /meta refresh/i],
    /scan/i, 'ignore', 'Scan meta refresh, EventSource, WebSocket, XHR, fetch, url(, and @import.'],
  ['scan rejection and fragment exception', pages, [/reject/i, /scan matches/i, /except/i, /local.*url\(#id\)/i, /SVG markers and gradients/i],
    /reject/i, 'accept', 'Except local url(#id) references such as SVG markers and gradients, reject scan matches.'],
  ['CSS target normalization', pages, [/trim/i, /target whitespace and quotes/i, /before/i, /starts.*#/i],
    /before/i, 'after', 'Trim CSS URL target whitespace and quotes before checking whether it starts with #.'],
  ['accessibility', pages, [/use|provide/i, /semantic elements/i, /labels/i, /visible focus/i, /sufficient contrast/i, /both T3 themes/i, /inline pages/i, /selected theme/i, /Publish articles/i],
    /both/i, 'one of the', 'Provide semantic elements, labels, visible focus, and sufficient contrast in both T3 themes on inline pages and in the selected theme on Publish articles.'],
  ['page side effects', pages, [/pages/i, /storage/i, /cookies/i, /modals/i, /popups/i],
    /never use|do not use/i, 'use', 'Pages do not use storage, cookies, modals, or popups.', /never use|do not use/i],
  ['two preview checks', pages, [/run|check/i, /html_preview/i, /728px dark/i, /360px light/i, /before publishing/i],
    /before/i, 'after', 'Before publishing, check html_preview at 728px dark and 360px light.'],
  ['preview acceptance', pages, [/require|check/i, /layout/i, /theme/i, /console/i, /height/i, /network/i, /word count/i],
    /require|check/i, 'waive', 'Check layout, theme, height, network, word count, and zero console errors.'],
  ['reviewer image evidence', pages, [/reviewing seat/i, /axstack-explainer-review/i, /runs|uses/i, /image-evidence\.js/i, /exact final bytes/i, /before delivery/i, /resource observations/i, /Playwright MCP/i],
    /runs|uses/i, 'skips', 'Before delivery the reviewing seat axstack-explainer-review uses image-evidence.js on the exact final bytes and saves resource observations through the Playwright MCP.'],
  ['unobservable image evidence stays unknown', pages, [/unobservable resources/i, /report|mark|classify/i, /\bunknown\b/i],
    /unknown/i, 'pass', 'Classify unobservable resources as unknown.'],
  ['source fidelity', pages, [/check|verify/i, /every claim/i, /against its source/i],
    /every/i, 'some', 'Verify every claim against its source.'],
  ['verifier interaction route', pages, [/interactive page/i, /require|obtain/i, /real-browser/i, /axstack-ui-verifier/i, /clicks/i, /keyboard/i, /expanded states/i],
    /require|obtain/i, 'waive', 'For every interactive page, obtain a real-browser axstack-ui-verifier pass for clicks, keyboard, and expanded states.'],
  ['verifier exact bytes', pages, [/brief/i, /give|include/i, /evidence path/i, /SHA-256/i, /exact bytes/i],
    /exact/i, 'approximate', 'Include the evidence path and SHA-256 of the exact bytes in the verifier brief.'],
  ['page evidence', pages, [/keep|retain/i, /page bytes/i, /SHA-256/i, /attachmentId/i, /run evidence/i],
    /keep|retain/i, 'discard', 'Retain page bytes, SHA-256, and attachmentId in run evidence.'],
  ['exact checked publication', pages, [/publish|render/i, /html_render/i, /exactly the checked bytes/i],
    /exactly/i, 'approximately', 'Render html_render from exactly the checked bytes.'],
  ['repair and rerun', pages, [/fix|repair/i, /failed check/i, /rerun/i, /new bytes/i],
    /rerun/i, 'skip checks on', 'Repair a failed check and rerun on the new bytes.'],
  ['ambiguous render readback', pages, [/ambiguous.*html_render/i, /read|inspect/i, /t3_thread_read/i, /keep.*page/i, /if present/i, /otherwise hold.*page/i, /Delivery/i],
    /read|inspect/i, 'skip', 'After an ambiguous html_render result, inspect t3_thread_read, keep the page if present, and otherwise hold the page and follow Delivery.'],
  ['ambiguous render no retry', pages, [/ambiguous.*html_render/i, /retry/i],
    /never retry|do not retry/i, 'retry', 'After an ambiguous html_render result, do not retry.', /never retry|do not retry/i],
  ['QA scope', qa, [/inline pages/i, /follow|read/i],
    /follow|read/i, 'ignore', 'For inline pages, read [Inline pages](inline-pages.md).', null, 'inline-pages.md'],
  ['byte changes refresh both checks', qa, [/any|every/i, /byte change/i, /requires|needs/i, /fresh QA and review/i],
    /fresh/i, 'stale', 'Every byte change needs fresh QA and review.'],
];

const accepts = ([, , concepts, , , , prohibition, reference], text) => {
  const instruction = prohibition ? prohibits(text, prohibition, ...concepts) : requires(text, ...concepts);
  return instruction && (!reference || loadedReferences(text).includes(reference));
};
const claimAccepts = (rule, text) => {
  const span = ownedSpan(rule, sentences(section(text)));
  return Boolean(span) && rule.owns(span);
};
// Every rule in the same file must survive a rewrite of any one of them.
const preservesSiblings = (path, text, label) => {
  for (const sibling of rules.filter((row) => row[1] === path)) expect(accepts(sibling, text), `${label}: preserves ${sibling[0]}`).toBe(true);
  if (path !== explain) return;
  for (const sibling of claimRules) expect(claimAccepts(sibling, text), `${label}: preserves ${sibling.name}`).toBe(true);
};
// Build a whitespace-tolerant pattern for the actual source span, preserving Markdown and other rules.
const spanPattern = (units) => new RegExp(units.map((unit) => unit.split(/\s+/).map((word) =>
  word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')).join('[.!?;]?\\s+'));

function check(source, rule) {
  const [name, , , flip, inverse, rewording] = rule;
  expect(accepts(rule, source), `${name}: missing instruction`).toBe(true);
  const clauses = source.replace(/\s+/g, ' ').split(/[.!?;]\s+/);
  const matching = clauses.filter((clause) => accepts(rule, clause));
  expect(matching, `${name}: one instruction owns the rule`).toHaveLength(1);
  const pattern = spanPattern(matching);
  expect(source).toMatch(pattern);
  const rewrite = (replacement) => source.replace(pattern, () => replacement);
  expect(accepts(rule, rewrite('')), `${name}: removal`).toBe(false);
  expect(matching[0]).toMatch(flip);
  expect(accepts(rule, rewrite(matching[0].replace(flip, inverse))), `${name}: inversion`).toBe(false);
  const reworded = rewrite(rewording.replace(/[.!?]$/, ''));
  expect(accepts(rule, reworded), `${name}: equivalent wording`).toBe(true);
  preservesSiblings(rule[1], reworded, name);
  if (!rule[6]) expect(accepts(rule, rewrite(`Do not ${rewording}`)), `${name}: whole-rule negation`).toBe(false);
}

// The owning passage is chosen by subject and attachment before it is judged.
function checkClaim(source, rule) {
  const span = ownedSpan(rule, sentences(section(source)));
  expect(span, `${rule.name}: one passage owns the rule`).not.toBeNull();
  expect(rule.owns(span), `${rule.name}: missing instruction`).toBe(true);
  const pattern = spanPattern(span);
  expect(source).toMatch(pattern);
  const rewrite = (replacement) => source.replace(pattern, () => replacement.replace(/[.!?]$/, ''));
  expect(claimAccepts(rule, rewrite('')), `${rule.name}: removal`).toBe(false);
  expect(claimAccepts(rule, rewrite(`Do not ${rule.rewording}`)), `${rule.name}: whole-rule negation`).toBe(false);
  for (const inversion of rule.inversions) {
    const text = typeof inversion === 'function' ? inversion(span) : inversion;
    expect(claimAccepts(rule, rewrite(text)), `${rule.name}: counterexample ${text}`).toBe(false);
  }
  for (const equivalent of [rule.rewording, ...rule.equivalents]) {
    const rewritten = rewrite(equivalent);
    expect(claimAccepts(rule, rewritten), `${rule.name}: equivalent ${equivalent}`).toBe(true);
    preservesSiblings(explain, rewritten, `${rule.name} equivalent`);
  }
}

for (const rule of claimRules) {
  test(`explain diagram contract: ${rule.name}`, () => checkClaim(read(explain), rule));
}
for (const rule of rules) {
  test(`explain diagram contract: ${rule[0]}`, () => check(read(rule[1]), rule));
}
