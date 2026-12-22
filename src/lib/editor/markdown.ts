import MarkdownIt from "markdown-it";
import katex from "katex";
import { splitFrontmatter } from "../services/frontmatter";

const WIKILINK_RE = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
const TAG_RE = /(?:^|\s)(#[a-zA-Z][\w/-]*)/g;

function wikilinkPlugin(md: MarkdownIt) {
  const defaultRender =
    md.renderer.rules.text ||
    ((tokens: any, idx: any) => md.utils.escapeHtml(tokens[idx].content));

  md.renderer.rules.text = (tokens, idx, options, env, self) => {
    // Escape HTML first to prevent XSS — escapeHtml only touches & < > "
    // so [ ] | # are preserved for wikilink and tag regex matching
    let text = md.utils.escapeHtml(tokens[idx].content);

    // Replace wiki links (captured groups are already escaped)
    text = text.replace(WIKILINK_RE, (_match, target: string, alias?: string) => {
      const display = alias ?? target;
      return `<a class="wikilink" href="#" data-target="${target}">${display}</a>`;
    });

    // Replace tags (captured groups are already escaped)
    text = text.replace(TAG_RE, (match, tag: string) => {
      const prefix = match.startsWith(" ") ? " " : "";
      return `${prefix}<span class="md-tag">${tag}</span>`;
    });

    return text;
  };
}

/** `[ ]`, `[x]` or `[X]` at the start of a list item, followed by a space or nothing. */
const TASK_MARKER = /^\[([ xX])\](?:\s+|$)/;

/**
 * Task lists: `- [ ] text` renders as a checkbox followed by the text.
 *
 * The marker is cut out of the parsed tokens, once inline parsing is done.
 * (An earlier version cut it from the item's source text while rendering,
 * which was too late: the text shown comes from the parsed children, so the
 * preview read "☐ [ ] Milk", #126.)
 */
function taskListPlugin(md: MarkdownIt) {
  md.core.ruler.push("task_list", (state) => {
    const tokens = state.tokens;
    for (let i = 0; i + 2 < tokens.length; i++) {
      // A list item's text is its first paragraph: item, paragraph, inline
      if (tokens[i].type !== "list_item_open" || tokens[i + 1].type !== "paragraph_open") continue;
      const inline = tokens[i + 2];
      const first = inline.type === "inline" ? inline.children?.[0] : undefined;
      if (!first || first.type !== "text") continue;
      const marker = TASK_MARKER.exec(first.content);
      if (!marker) continue;

      first.content = first.content.slice(marker[0].length);
      inline.content = inline.content.slice(marker[0].length);
      tokens[i].meta = { ...tokens[i].meta, task: marker[1] === " " ? "open" : "done" };
    }
  });

  md.renderer.rules.list_item_open = (tokens, idx) => {
    const task: unknown = tokens[idx].meta?.task;
    if (task !== "open" && task !== "done") return "<li>";
    return `<li class="task-item"><input type="checkbox"${task === "done" ? " checked" : ""} disabled> `;
  };
}

/** KaTeX math rendering: $inline$ and $$block$$ */
function mathPlugin(md: MarkdownIt) {
  // Block math: $$...$$
  md.renderer.rules.math_block = (tokens, idx) => {
    try {
      return `<div class="math-block">${katex.renderToString(tokens[idx].content, { displayMode: true, throwOnError: false })}</div>`;
    } catch {
      return `<div class="math-block math-error">${md.utils.escapeHtml(tokens[idx].content)}</div>`;
    }
  };

  // Inline math: $...$
  md.renderer.rules.math_inline = (tokens, idx) => {
    try {
      return katex.renderToString(tokens[idx].content, { displayMode: false, throwOnError: false });
    } catch {
      return `<code class="math-error">${md.utils.escapeHtml(tokens[idx].content)}</code>`;
    }
  };

  // A display formula inside a paragraph. KaTeX's own .katex-display is a
  // block-level span, so it is legal inside the <p> and needs no wrapper.
  md.renderer.rules.math_display = (tokens, idx) => {
    try {
      return katex.renderToString(tokens[idx].content, { displayMode: true, throwOnError: false });
    } catch {
      return `<code class="math-error">${md.utils.escapeHtml(tokens[idx].content)}</code>`;
    }
  };

  // Block math rule: a line that starts with $$, up to the first line that
  // ends with $$. That line may be the same one ($$x^2$$, #135) or a later one
  // (the three-line form, with $$ alone on its first and last line).
  md.block.ruler.after("fence", "math_block", (state, startLine, endLine, silent) => {
    const startPos = state.bMarks[startLine] + state.tShift[startLine];
    const startMax = state.eMarks[startLine];
    if (startPos + 2 > startMax) return false;
    if (state.src.slice(startPos, startPos + 2) !== "$$") return false;

    // Where the formula's text starts, and the line whose end closes it
    const contentStart = startPos + 2;
    let closeLine = -1;
    let contentEnd = -1;
    for (let line = startLine; line < endLine; line++) {
      const from = line === startLine ? contentStart : state.bMarks[line] + state.tShift[line];
      const end = state.src.slice(from, state.eMarks[line]).trimEnd();
      if (end.endsWith("$$")) {
        closeLine = line;
        contentEnd = from + end.length - 2;
        break;
      }
    }
    if (closeLine === -1) return false; // never closed: leave it as text
    if (silent) return true;

    state.line = closeLine + 1;
    const token = state.push("math_block", "math", 0);
    token.block = true;
    token.content = state.src.slice(contentStart, contentEnd).trim();
    token.map = [startLine, state.line];
    return true;
  });

  // Inline math rule: $...$, and $$...$$ in running text (a display formula
  // in the middle of a paragraph; without this the outer $ signs were printed
  // around an inline formula, #135)
  md.inline.ruler.after("escape", "math_inline", (state, silent) => {
    if (state.src[state.pos] !== "$") return false;
    if (state.src[state.pos + 1] === "$") {
      const from = state.pos + 2;
      const to = state.src.indexOf("$$", from);
      if (to === -1 || to + 2 > state.posMax) return false; // never closed: text
      const content = state.src.slice(from, to).trim();
      if (!content) return false;
      if (!silent) {
        const token = state.push("math_display", "math", 0);
        token.content = content;
      }
      state.pos = to + 2;
      return true;
    }

    const start = state.pos + 1;
    let end = start;
    while (end < state.posMax && state.src[end] !== "$") end++;
    if (end >= state.posMax) return false;
    if (end === start) return false; // empty $$

    if (!silent) {
      const token = state.push("math_inline", "math", 0);
      token.content = state.src.slice(start, end);
    }
    state.pos = end + 1;
    return true;
  });
}

/** Rewrite vault-relative image srcs via env.resolveImage (set per render). */
function imagePlugin(md: MarkdownIt) {
  const defaultRender =
    md.renderer.rules.image ||
    ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));

  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const src = token.attrGet("src");
    const resolve = (env as RenderEnv | undefined)?.resolveImage;
    if (src && resolve) {
      const resolved = resolve(src);
      if (resolved) token.attrSet("src", resolved);
    }
    return defaultRender(tokens, idx, options, env, self);
  };
}

export interface RenderEnv {
  /** Map a markdown image src (possibly vault-relative) to a displayable URL. */
  resolveImage?: (src: string) => string | null;
}

const md = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: true,
  // A line break in the note is a line break in the preview (#124, Sid's
  // call 2026-12-12). Plain markdown joins such lines into one paragraph,
  // which turned notes typed line by line (on the phone, or brought in from
  // Google Keep) into one run-on sentence. A blank line still starts a new
  // paragraph; code, headings and tables are not affected.
  breaks: true,
})
  .use(wikilinkPlugin)
  .use(taskListPlugin)
  .use(mathPlugin)
  .use(imagePlugin);

/**
 * A note's markdown as HTML, for the preview pane.
 *
 * The frontmatter block is left out: it is the note's data (pinned, tags,
 * dates), not its text, and markdown would read `key: value` lines followed
 * by `---` as a rule and a large heading (#127). The same strict detector as
 * everywhere else decides what counts: a note that merely opens with a rule
 * keeps every line.
 */
export function renderMarkdown(source: string, env?: RenderEnv): string {
  return md.render(splitFrontmatter(source).body, env ?? {});
}
