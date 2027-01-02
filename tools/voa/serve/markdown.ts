const email = /(?:"[^"\r\n]+"|[\p{L}\p{N}.!#$%&'*+\/=?^_`{|}~-]+)@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const authValue = /\b(?:Bearer|Basic)\s+[^\s"'&;,<>`]+/gi;
const secretValue = /\b(?:password|(?:[\w-]+[_-])?(?:token|secret)|(?:x-)?api[-_ ]?key|authorization)["']?\s*[:=]\s*["']?[^\s"'&;,<>`]+|\b(?:gh[pousr]_[a-z\d]+|github_pat_[a-z\d_]+|sk-[a-z\d_-]{16,})\b/gi;

export function redact(value: unknown): string {
  return typeof value === "string"
    ? value.replace(email, "[redacted-email]")
      .replace(authValue, "[redacted-credential]").replace(secretValue, "[redacted-credential]")
    : "";
}

export function displayName(value: unknown): string {
  if (typeof value === "string") {
    const name = /^([a-z]+(?:[._-][a-z]+)+)@[\w-]+(?:\.[\w-]+)+$/i.exec(value.trim())?.[1];
    if (name) return name.toLowerCase().replace(/(^|[._-])([a-z])/g, (_, space, letter) =>
      (space ? " " : "") + letter.toUpperCase());
  }
  return redact(value);
}

export function safeHref(value: unknown): string | null {
  if (typeof value !== "string" || !/^(?:https?|t3-thread):\/\//i.test(value) || /[\s\\]/.test(value)) return null;
  const url = URL.parse(value);
  if (!url?.hostname || url.username || url.password) return null;
  // Drop the link if addresses or credentials occur in its path, query or fragment.
  try {
    let decoded = value;
    for (let i = 0; i < 2; i++) {
      if (redact(decoded) !== decoded) return null;
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    }
    if (redact(decoded) !== decoded) return null;
  } catch {
    return null;
  }
  return value;
}

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text: string) => text.replace(/[&<>"']/g, (char) => entities[char]!);
const unescapeLabel = (label: string) => label.replace(/\\([\\[\]])/g, "$1");
const inline = /(\x60[^`\n]+\x60)|\*\*([^*\n]+)\*\*|\[((?:\\.|[^\]\\\n])+)\]\(([^\s)]+)\)|(\b(?:https?|t3-thread):\/\/[^\s<>"'\])]+[^\s<>"'\]).,;:!?])/gi;

function inlineMarkup(text: string) {
  let html = "";
  let offset = 0;
  for (const match of text.matchAll(inline)) {
    const [token, code, bold, label, href, bare] = match;
    html += escape(redact(text.slice(offset, match.index)));
    offset = match.index + token.length;
    if (code) html += "<code>" + escape(redact(code.slice(1, -1))) + "</code>";
    else if (bold) html += "<strong>" + escape(redact(bold)) + "</strong>";
    else {
      const url = safeHref(href ?? bare);
      const safeLabel = escape(redact(label ? unescapeLabel(label) : bare));
      html += url ? '<a href="' + escape(url) + '">' + safeLabel + "</a>" : safeLabel;
    }
  }
  return html + escape(redact(text.slice(offset)));
}

export function renderMarkdown(markdown: string): string {
  const html: string[] = [];
  let list: "ul" | "ol" | null = null;
  let code: string[] | null = null;
  const closeList = () => {
    if (list) html.push("</" + list + ">");
    list = null;
  };
  // Match source Markdown first so a redacted URL can't break out of a link token.
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\x60{3}/.test(line)) {
      closeList();
      if (code) html.push("<pre><code>" + escape(code.join("\n")) + "</code></pre>");
      code = code ? null : [];
      continue;
    }
    if (code) {
      code.push(redact(line));
      continue;
    }
    const bullet = /^\s*([-*]|\d+\.)\s+(.+)$/.exec(line);
    if (bullet) {
      const kind = bullet[1]!.endsWith(".") ? "ol" : "ul";
      if (list !== kind) {
        closeList();
        list = kind;
        html.push("<" + kind + ">");
      }
      html.push("<li>" + inlineMarkup(bullet[2]!) + "</li>");
      continue;
    }
    closeList();
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      const level = Math.min(heading[1]!.length + 1, 6);
      html.push(`<h${level}>${inlineMarkup(heading[2]!)}</h${level}>`);
    } else if (line.trim()) html.push("<p>" + inlineMarkup(line) + "</p>");
  }
  closeList();
  if (code) html.push("<pre><code>" + escape(code.join("\n")) + "</code></pre>");
  return html.join("\n");
}
