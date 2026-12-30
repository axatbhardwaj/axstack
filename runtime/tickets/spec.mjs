// Adapted from Axstack 12.0.0, skills/axstack/scripts/mermaid-check.js (MIT, see LICENSE).
import { checkSpecModel, specErrors, specKind } from './spec-diagrams.mjs';
import { loadRenderer, renderer } from './renderer.mjs';
import { hasProse, strokeColor } from './syntax.mjs';

const TARGET_WIDTH = 860;
const NATURAL_LABEL_SIZE = 16;
const MIN_LABEL_SIZE = 12;
const DENSE_EDGES = 25;
const NO_CLASSES = new Set(['sequenceDiagram', 'stateDiagram-v2', 'timeline']);
const STATUS_WORD = /\b(?:planned|unknown|retiring|open|partial|deprecated|proposed)\b/i;

const TYPES = new Set(['flowchart', 'sequenceDiagram', 'stateDiagram-v2', 'erDiagram', 'timeline']);
const ELK_TYPES = new Set([
  'flowchart',
  'stateDiagram-v2',
  'erDiagram',
  'classDiagram',
  'mindmap',
  'requirementDiagram',
]);
const SPACING = new Map([
  ['flowchart', ['config.flowchart.nodeSpacing', 'config.flowchart.rankSpacing']],
  ['sequenceDiagram', ['config.sequence.actorMargin', 'config.sequence.messageMargin']],
]);
const NODE_STYLE = new Set(['fill', 'stroke', 'stroke-width', 'stroke-dasharray']);
const LINK_STYLE = new Set(['stroke-width']);
const QUOTED = /"(?:[^"\\]|\\.)*"/g;
function visibleLine(line, comment) {
  // Skip paired backtick runs so literal comment markers stay inside code spans.
  const tokens = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|<!--/g;
  let visible = '';
  let start = 0;
  while (true) {
    if (comment) {
      const end = line.indexOf('-->', start);
      if (end < 0) return { visible: visible + '\n', comment: true };
      start = end + 3;
      comment = false;
    }
    tokens.lastIndex = start;
    let token = tokens.exec(line);
    while (token?.[1]) token = tokens.exec(line);
    if (!token) return { visible: visible + line.slice(start), comment: false };
    visible += line.slice(start, token.index);
    start = tokens.lastIndex;
    comment = true;
  }
}

function markdownBlocks(markdown) {
  const blocks = [];
  const lines = markdown.split(/(?<=\n)/);
  let fence;
  let section;
  let comment = false;
  for (const [index, line] of lines.entries()) {
    const text = line.trimEnd();
    if (fence) {
      const marker = text.trimStart();
      if (marker.startsWith(fence.marker) && [...marker].every((char) => char === fence.marker[0])) {
        if (fence.mermaid) blocks.push({ source: fence.source, line: fence.line, firstLine: fence.line + 1, section });
        fence = undefined;
      } else if (fence.mermaid) {
        // Drop container indentation while preserving the payload's whitespace and line endings.
        const indent = line.match(/^[ \t]*/)[0].length;
        fence.source += line.slice(Math.min(indent, fence.indent));
      }
      continue;
    }
    if (!comment && /^(?: {4}| {0,3}\t)/.test(text)) continue;
    const opening = !comment && text.match(/^([ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+)?)(`{3,}|~{3,})(.*)$/);
    if (!opening || (opening[2][0] === '`' && opening[3].includes('`'))) {
      const result = visibleLine(line, comment);
      comment = result.comment;
      if (/^ {0,3}#{1,6}\s+\S/.test(result.visible)) section = { text: '' };
      else if (section) section.text += result.visible;
      continue;
    }
    fence = {
      marker: opening[2],
      indent: opening[1].length,
      mermaid: /^mermaid(?:\s|$)/i.test(opening[3].trim()),
      line: index + 1,
      source: '',
    };
  }
  if (fence?.mermaid) throw new Error(`unclosed Mermaid fence at line ${fence.line}`);
  for (const block of blocks) {
    if (block.section) block.section.prose ??= hasProse(block.section.text);
    block.metadata = sourceHeader(block.source);
    block.kind = specKind(block.metadata.type);
  }
  return blocks;
}

function rejectSemicolon(label, text) {
  if (!text?.includes(';')) return;
  const hint =
    label === 'participant alias' ? 'use a comma or dash and move status to message text' : 'use a comma or dash';
  throw new Error(`semicolon in ${label}; ${hint}`);
}

function sequenceText(line) {
  const alias = line.match(/^(?:actor|participant)\s+\S+?(?:\s*@\{[^{}]*\})?\s+as\s+(.*)$/i);
  if (alias) return ['participant alias', alias[1]];
  const message = line.match(/^[^:\s]+\s*(?:<<)?-+[-<>x)]+\s*[^:\s]+\s*:\s*(.*)$/);
  if (message) return ['sequence message', message[1]];
  return [];
}

function withoutMermaidEntities(text) {
  // Mermaid entities such as #42; use a semicolon as syntax.
  return text.replace(/#(?:\d+|[a-z]+);/gi, '');
}

function textBeforeParse(type, line) {
  if (type === 'sequenceDiagram') {
    const [label, text] = sequenceText(line);
    if (!label) return;
    // Pele can read a quoted semicolon as a separator and accept the altered sequence.
    for (const [quoted] of withoutMermaidEntities(text).matchAll(QUOTED)) rejectSemicolon(label, quoted);
  }
  if (type === 'stateDiagram-v2') {
    const label = line.match(/^(?!acc(?:Title|Descr)\s*:)([^:\s]+(?:\s*-->\s*[^:\s]+)?)\s*:\s*(.*)$/i);
    if (!label) return;
    // Pele drops text after an ambiguous semicolon in a state label. Leave explicit next statements alone.
    const text = withoutMermaidEntities(label[2]).split(/;\s*(?:(?:state|note|direction|class)\b|[^;\s]+\s*-->)/i)[0];
    rejectSemicolon(label[1].includes('-->') ? 'edge label' : 'node label', text.replace(/;$/, ''));
  }
}

function parseDiagram(pele, source, type) {
  try {
    return pele.parse(source);
  } catch (error) {
    if (error instanceof pele.PeleError && error.line) {
      const line = source.split(/\r?\n/)[error.line - 1]?.trim() ?? '';
      if (type === 'sequenceDiagram') {
        const [label, text] = sequenceText(line);
        if (label) rejectSemicolon(label, withoutMermaidEntities(text).replace(/;$/, ''));
      }
      if (type === 'erDiagram') {
        const label = line.match(/^\S+\s+[^:\s]*[-.]{2}[^:\s]*\s+\S+\s*:\s*(.*)$/)?.[1];
        if (label) rejectSemicolon('edge label', withoutMermaidEntities(label).replace(/;$/, ''));
      }
    }
    throw error;
  }
}

function frontmatterPaths(lines) {
  const fields = new Map();
  const stack = [{ path: '', indent: -1, childIndent: 0 }];
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const entry = line.match(/^( *)([A-Za-z]\w*):(?: +(\S.*))?$/);
    if (!entry) throw new Error('expected multiline frontmatter with nested maps and scalar values');
    const [, spaces, key, value] = entry;
    const indent = spaces.length;
    while (stack.at(-1).indent >= indent) stack.pop();
    const parent = stack.at(-1);
    parent.childIndent ??= indent;
    if (indent !== parent.childIndent) throw new Error('inconsistent indentation in frontmatter');
    if (/^(?:theme|themeVariables|themeCSS|look|font\w*)$/i.test(key)) {
      throw new Error(`${key} key is forbidden in frontmatter`);
    }
    const path = parent.path ? `${parent.path}.${key}` : key;
    if (fields.has(path)) throw new Error(`duplicate frontmatter key: ${path}`);
    if (/^[[{|>&*!]/.test(value ?? ''))
      throw new Error(`expected multiline frontmatter, not a flow mapping or special scalar at ${path}`);
    fields.set(path, value);
    if (!value) stack.push({ path, indent, childIndent: undefined });
  }
  return fields;
}

function checkFrontmatter(lines, type) {
  const fields = frontmatterPaths(lines);
  const spacing = SPACING.get(type) ?? [];
  const node = type === 'flowchart' ? 'config.flowchart' : 'config.sequence';
  const maps = new Set();
  if (spacing.length || ELK_TYPES.has(type)) maps.add('config');
  if (spacing.length) maps.add(node);
  let elk = false;
  for (const [path, value] of fields) {
    if (maps.has(path)) {
      if (value) throw new Error(`expected a multiline frontmatter map for ${path}`);
    } else if (spacing.includes(path)) {
      if (!/^\d+$/.test(value ?? '') || Number(value) < 40 || Number(value) > 150) {
        throw new Error(`${path} must be an integer from 40 to 150`);
      }
    } else if (path === 'config.layout') {
      if (!ELK_TYPES.has(type)) throw new Error(`config.layout is unsupported for ${type}`);
      if (!/^(elk|"elk"|'elk')$/.test(value ?? '')) throw new Error('config.layout must be elk');
      elk = true;
    } else if (path === 'config.flowchart.curve' && type === 'flowchart') {
      if (!/^(?:step|linear|basis|(["'])(?:step|linear|basis)\1)$/.test(value ?? '')) {
        throw new Error('config.flowchart.curve must be step, linear or basis');
      }
    } else if (path === 'title') {
      if (!value) throw new Error('frontmatter title must be a scalar');
    } else {
      throw new Error(`unknown frontmatter key: ${path}`);
    }
  }
  for (const key of spacing) {
    if (!fields.has(key)) throw new Error(`required frontmatter key is missing: ${key}`);
  }
  return elk;
}

function strokeHue(value) {
  const rgb = strokeColor(value);
  if (!rgb) throw new Error(`stroke must be a colour with a measurable hue: ${value}`);
  const [red, green, blue] = [rgb.r / 255, rgb.g / 255, rgb.b / 255];
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const spread = max - min;
  if (!spread || spread / (1 - Math.abs(max + min - 1)) <= 0.15) return undefined;
  let sector = (red - green) / spread + 4;
  if (max === red) sector = (green - blue) / spread;
  else if (max === green) sector = (blue - red) / spread + 2;
  return (sector * 60 + 360) % 360;
}

function checkAccentHues(hues) {
  if (hues.length < 2) return;
  const sorted = hues.toSorted((a, b) => a - b);
  // The complement of the largest gap is the shortest arc covering every accent.
  const maxGap = sorted.reduce(
    (largest, hue, index) => (index ? Math.max(largest, hue - sorted[index - 1]) : largest),
    360 + sorted[0] - sorted.at(-1),
  );
  if (360 - maxGap > 30) throw new Error('use neutral grey strokes and one accent hue within ±15° per diagram');
}

function checkStyle(rule, kind, accentStrokes) {
  const declaration = rule.match(/^\w+\s+[^\s,]+(?:\s*,\s*[^\s,]+)*\s+(.+)$/);
  if (!declaration) throw new Error(`expected ${kind} targets and style properties`);
  const allowed = kind === 'linkStyle' ? LINK_STYLE : NODE_STYLE;
  for (const property of declaration[1].split(/(?<!\\),/)) {
    const [, key, value] = property.match(/^\s*([\w-]+)\s*:\s*(\S.*?)\s*$/) ?? [];
    if (!key) throw new Error(`invalid ${kind} property: ${property.trim()}`);
    if (!allowed.has(key)) throw new Error(`${kind} property ${key} is forbidden`);
    if (key === 'fill' && !/^(?:transparent|none)$/i.test(value)) {
      throw new Error(`${kind} fill must be transparent or none`);
    }
    if (key === 'stroke') {
      const hue = strokeHue(value);
      if (hue !== undefined) accentStrokes.set(value.toLowerCase(), hue);
    }
  }
}

function lintableBody(lines) {
  // Accessibility descriptions can contain whole lines that look like Mermaid statements.
  return lines
    .join('\n')
    .replace(/^[ \t]*accDescr\s*\{[^}]*\}/gm, (description) => description.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*(?:%%|acc(?:Title|Descr)\s*:).*$/gm, '');
}

function checkMetadataLabels(body) {
  // Pele calls metadata labels Markdown whether or not the value was double-quoted.
  const unquoted = body.replace(QUOTED, '""');
  for (const [, metadata] of unquoted.matchAll(/@\{([^{}]*)\}/g)) {
    const label = metadata.match(/(?:^|[,\n])\s*label\s*:\s*([^,\n]*)/)?.[1];
    rejectSemicolon('node label', withoutMermaidEntities(label ?? ''));
  }
}

function checkLayout(body, headerIndex, type, elk) {
  const fallback = /^\s*%%\s*layout-fallback\s*:/i;
  const markers = body.filter((line) => fallback.test(line));
  if (markers.length === 0 && (elk || !ELK_TYPES.has(type))) return '';
  const reason = body[headerIndex + 1]?.match(/^\s*%% layout-fallback: (.+)$/)?.[1].trim();
  if (ELK_TYPES.has(type) && !elk && markers.length === 1 && reason) return reason;
  throw new Error(
    'layout rule: use config.layout: elk or omit layout and put exactly one %% layout-fallback: <reason> immediately after the diagram header',
  );
}

function sourceHeader(source) {
  const lines = source.split(/\r?\n/);
  const opening = lines.findIndex((line) => line.trim());
  const frontmatter = lines[opening] === '---';
  const closing = frontmatter ? lines.indexOf('---', opening + 1) : -1;
  if (frontmatter && closing === -1) throw new Error('expected frontmatter with closing ---');

  const body = lines.slice(closing + 1);
  const headerIndex = body.findIndex((line) => line.trim() && !line.trimStart().startsWith('%%'));
  const type = body[headerIndex]?.trim().split(/[\s;]/)[0];
  return { lines, opening, closing, frontmatter, body, headerIndex, type };
}

function sourceRules(source, metadata) {
  const init = source.match(/%%\s*\{\s*(init|initialize)\b/i);
  if (init) throw new Error(`${init[1]} directive is forbidden`);

  const { lines, opening, closing, frontmatter, body, headerIndex, type } = metadata ?? sourceHeader(source);
  if (!TYPES.has(type)) {
    throw new Error(`unsupported diagram type: ${type ?? '(empty)'}`);
  }

  const elk = checkFrontmatter(frontmatter ? lines.slice(opening + 1, closing) : [], type);
  checkLayout(body, headerIndex, type, elk);
  const lintable = lintableBody(body);
  if (type === 'flowchart') checkMetadataLabels(lintable);

  // Flowcharts accept semicolons both between statements and inside labels.
  const flowLabels =
    /(?:--|-\.+|==)\s+.+?\s+(?:--+>|\.+->|==+>)|"(?:[^"\\]|\\.)*"|\[[^\]]*\]|\([^()]*\)|\{[^{}]*\}|\|[^|]*\|/g;
  const accentStrokes = new Map();
  for (const line of lintable.split('\n')) {
    textBeforeParse(type, line.trim());
    const statements =
      type === 'flowchart' ? line.replace(flowLabels, (label) => label.replaceAll(';', '\u0000')).split(';') : [line];
    for (const statement of statements) {
      const rule = statement.trim();
      if (rule.startsWith('%%')) break;
      if (/^rect(?=\s|$)/.test(rule)) throw new Error('rect statement is forbidden');
      if (type === 'stateDiagram-v2' && /^[^:]*-\.->/.test(rule)) {
        throw new Error('stateDiagram-v2 cannot use -.->; put status in the transition label');
      }
      const kind = rule.match(/^(classDef|style|linkStyle)(?=\s|$)/)?.[1];
      if (!kind) continue;
      if (kind === 'classDef' && NO_CLASSES.has(type)) throw new Error(`classDef is forbidden in ${type}`);
      checkStyle(rule, kind, accentStrokes);
    }
  }
  checkAccentHues([...accentStrokes.values()]);
  return { type, elk, header: body[headerIndex] };
}

const overviewDirection = 'overview block 1 must be a flowchart TB unless a dense overview uses LR';

function overviewWarnings(type, model, dense) {
  if (type !== 'flowchart' || (model.direction !== 'TB' && !(dense && model.direction === 'LR'))) {
    throw new Error(overviewDirection);
  }
  if (!dense && !model.subgraphs.length) throw new Error('overview block 1 must have at least one subgraph');

  const warnings = [];
  const subgraphIds = new Set(model.subgraphs.map((subgraph) => subgraph.id));
  for (const subgraph of model.subgraphs) {
    const direct = subgraph.nodes.filter((id) => !subgraphIds.has(id)).length;
    if (direct > 5)
      warnings.push(`overview subgraph "${subgraph.title}" has ${direct} direct nodes; aim for about 5 per tier`);
  }
  for (const node of model.nodes.values()) {
    if (subgraphIds.has(node.id)) continue;
    const label = node.text?.trim() || node.id;
    const words = label
      .replace(/\s*\(([^()]+)\)$/, (suffix, text) => (STATUS_WORD.test(text) ? '' : suffix))
      .split(/\s+/);
    if (words.length > 3) warnings.push(`overview label "${label}" is long; use the name and at most one status word`);
  }
  return warnings;
}

function hasDashPattern(styles) {
  return styles?.some((style) => /^stroke-dasharray\s*:/.test(style));
}

function checkDashedStatus(type, model) {
  const dashed = new Set(
    [...(model.classes?.values() ?? [])].filter(({ styles }) => hasDashPattern(styles)).map(({ id }) => id),
  );

  function requireStatus({ id, text, classes, styles }, labelKind) {
    const statusClass =
      classes.find((name) => dashed.has(name)) ??
      (labelKind === 'node' && dashed.has('default') ? 'default' : undefined);
    if (!statusClass && !hasDashPattern(styles)) return;
    if (!STATUS_WORD.test((text || id).replace(/<[^>]*>/g, ' '))) {
      const marker = statusClass ? `dashed class ${statusClass}` : 'dashed style';
      throw new Error(`${marker} on ${id} requires a status word in the ${labelKind} label`);
    }
  }

  const nodes =
    type === 'flowchart'
      ? [...model.nodes.values()].filter(({ id }) => !model.subgraphLookup.has(id))
      : [...model.entities.values()].map((entity) => ({
          id: entity.label,
          text: entity.alias || entity.label,
          classes: entity.cssClasses.split(/\s+/),
          styles: entity.cssStyles,
        }));
  for (const node of nodes) requireStatus(node, 'node');
  for (const group of model.subgraphs) {
    requireStatus(
      {
        id: group.id,
        text: group.title,
        classes: group.classes,
        // Pele exposes flowchart subgraph styles on the node with the same ID.
        styles: group.cssStyles ?? model.nodes?.get(group.id)?.styles,
      },
      'subgraph',
    );
  }
}

function checkModel(type, model, overview, dense) {
  for (const field of ['accTitle', 'accDescr']) {
    if (!model[field]?.trim()) throw new Error(`${field} is required`);
  }

  if (type === 'timeline' && model.periods.length > 4 && model.direction !== 'TD') {
    throw new Error('use timeline TD for more than 4 periods');
  }
  const warnings = overview ? overviewWarnings(type, model, dense) : [];
  const counts = overview
    ? []
    : [
        [model.nodes?.size ?? model.states?.size ?? model.entities?.size, 9, 'nodes'],
        [model.edges?.length ?? model.relations?.length ?? model.relationships?.length, 12, 'edges'],
        [model.actors?.size, 5, 'participants'],
      ];
  for (const [count, limit, label] of counts) {
    if (count > limit) warnings.push(`${count} ${label} exceeds ${limit}; consider splitting the view`);
  }
  const nodes = [...(model.nodes?.values() ?? [])];
  if (model.boxes?.some((box) => box.fill !== 'transparent')) throw new Error('coloured box is forbidden');
  if (type === 'flowchart' || type === 'erDiagram') checkDashedStatus(type, model);

  const edges = model.edges ?? [];
  if (type === 'flowchart') {
    for (const node of nodes) {
      if (node.labelType === 'text') rejectSemicolon('node label', node.text);
    }
    for (const edge of edges) {
      if (edge.labelType === 'text') rejectSemicolon('edge label', edge.text);
    }
    for (const group of model.subgraphs) {
      if (group.labelType === 'text') rejectSemicolon('subgraph label', group.title);
    }
  }

  const nodeLabels = [
    ...nodes.map((node) => node.text),
    ...[...(model.states?.values() ?? [])].flatMap((state) => state.descriptions),
    ...[...(model.entities?.values() ?? [])].map((entity) => entity.alias || entity.label),
    ...(model.periods ?? []).flatMap((period) => [period.text, ...period.events]),
  ];
  const edgeLabels = [
    ...edges.map((edge) => edge.text),
    ...(model.relations ?? []).map((edge) => edge.relationTitle),
    ...(model.relationships ?? []).map((edge) => edge.roleA),
  ];
  const actors = [...(model.actors?.values() ?? [])];
  const aliases = actors.filter((actor) => actor.description !== actor.name).map((actor) => actor.description);
  const messages = (model.messages ?? []).map((message) => message.message);

  for (const [label, texts] of [
    ['node label', nodeLabels],
    ['edge label', edgeLabels],
    ['participant alias', aliases],
    ['sequence message', messages],
  ]) {
    for (const text of texts) {
      if (!text) continue;
      if (type !== 'flowchart') rejectSemicolon(label, text);
      if (type === 'flowchart' && text.includes('*')) {
        throw new Error(`asterisk in flowchart ${label}; use ✱`);
      }
      if (label === 'participant alias' && /[()[\]]/.test(text)) {
        throw new Error(
          'brackets or parentheses in participant alias; use a plain name and move status to message text',
        );
      }
    }
  }
  const labels = [...nodeLabels, ...edgeLabels, ...actors.map((actor) => actor.description ?? actor.name)];
  if (labels.some((label) => label?.length > 40))
    warnings.push('label exceeds 40 characters; shorten it or split the view');
  if (messages.some((message) => message?.length > 28)) {
    warnings.push('sequence message exceeds 28 characters; shorten it or split the view');
  }
  return warnings;
}

function edgeCount(model) {
  return (
    model.edges?.filter((edge) => edge.stroke !== 'invisible').length ??
    model.relations?.length ??
    model.relationships?.length ??
    model.messages?.filter(({ from, to, placement }) => from && to && placement === undefined).length ??
    0
  );
}

export function scanSpec(source) {
  const blocks = markdownBlocks(source);
  const errors = specErrors(blocks);
  const first = blocks[0]?.metadata;
  if (errors.length && first?.type === 'flowchart' && !/^\s*flowchart\s+TB\b/.test(first.body[first.headerIndex])) {
    errors.unshift(overviewDirection);
  }
  return { blocks, errors };
}

export async function renderSpec(path, blocks) {
  let pele;
  try {
    pele = await loadRenderer();
  } catch (error) {
    const reason = error.code === 'ENOENT' ? 'missing: ' + renderer.pathname : error.message;
    console.error('Pele 1.13.0 renderer: ' + reason);
    return 3;
  }

  let failed = false;
  for (const [index, block] of blocks.entries()) {
    const number = index + 1;
    const where = `${path} block ${number} (line ${block.line})`;
    try {
      const { type, elk, header } = sourceRules(block.source, block.metadata);
      const model = parseDiagram(pele, block.source, type);
      const overview = index === 0 && type === 'flowchart';
      const overEdgeLimit = edgeCount(model) > DENSE_EDGES;
      const dense = overview && type === 'flowchart' && overEdgeLimit;
      const warnings = checkModel(type, model, overview, dense);
      checkSpecModel(type, model, elk, header);
      const { width } = pele.render(block.source);
      const labelSize = NATURAL_LABEL_SIZE * (dense ? 1 : Math.min(1, TARGET_WIDTH / width));
      if (labelSize < MIN_LABEL_SIZE) {
        throw new Error(
          `label size ${labelSize.toFixed(3)}px is below ${MIN_LABEL_SIZE}px at ${TARGET_WIDTH}px; restructure the view`,
        );
      }
      for (const warning of warnings) console.warn(`${where}: warning: ${warning}`);
    } catch (error) {
      const location = error.line ? ` at line ${block.firstLine + error.line - 1}, column ${error.column}` : '';
      const message =
        error instanceof pele.PeleError ? `Pele parse/render failure${location}: ${error.message}` : error.message;
      const kind = block.kind ? `${block.kind} diagram: ` : '';
      console.error(`${where}: ${kind}${message}`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}
