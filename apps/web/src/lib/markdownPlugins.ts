import { defaultSchema } from 'rehype-sanitize';
import { parse as parseYaml } from 'yaml';

export interface ParsedFrontmatter {
  data: Record<string, unknown> | null;
  body: string;
}

/**
 * Extracts leading YAML frontmatter cleanly so it can be rendered as a collapsible metadata card.
 */
export function parseFrontmatter(raw: string): ParsedFrontmatter {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { data: null, body: raw };
  try {
    const parsed = parseYaml(match[1]);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { data: parsed as Record<string, unknown>, body: raw.slice(match[0].length) };
    }
  } catch {
    // leave malformed YAML untouched
  }
  return { data: null, body: raw };
}

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  alt?: string;
  children?: MdNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, unknown>;
  };
}

const CALLOUT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(.*)(?:\r?\n)?/i;

function walk(node: MdNode, fn: (n: MdNode, parent?: MdNode, index?: number) => void, parent?: MdNode, index?: number) {
  fn(node, parent, index);
  if (Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i++) {
      walk(node.children[i], fn, node, i);
    }
  }
}

/**
 * Remark plugin transforming GitHub/Obsidian callout blockquotes:
 * > [!NOTE] Optional title
 */
export function remarkCallout() {
  return (tree: MdNode) => {
    walk(tree, (node) => {
      if (node.type !== 'blockquote' || !node.children?.length) return;
      const first = node.children[0];
      if (first.type !== 'paragraph' || !first.children?.length) return;
      const firstText = first.children[0];
      if (firstText.type !== 'text' || typeof firstText.value !== 'string') return;
      const m = firstText.value.match(CALLOUT_RE);
      if (!m) return;

      const kind = m[1].toLowerCase();
      const title = (m[2] || '').trim() || m[1].toUpperCase();
      firstText.value = firstText.value.slice(m[0].length);
      if (!firstText.value && first.children.length === 1) {
        node.children.shift();
      }
      node.data = {
        ...node.data,
        hProperties: {
          ...(node.data?.hProperties || {}),
          'data-callout': kind,
          'data-callout-title': title,
        },
      };
    });
  };
}

const OBSIDIAN_RE = /(!?)\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]/g;

/**
 * Remark plugin transforming Obsidian wikilinks [[doc]] and embeds ![[img.png]].
 */
export function remarkObsidianLinks() {
  return (tree: MdNode) => {
    walk(tree, (node) => {
      if (!node.children || node.type === 'code' || node.type === 'inlineCode') return;
      const next: MdNode[] = [];
      let changed = false;

      for (const child of node.children) {
        if (child.type !== 'text' || typeof child.value !== 'string' || !child.value.includes('[[')) {
          next.push(child);
          continue;
        }
        const text = child.value;
        let lastIdx = 0;
        let match: RegExpExecArray | null;
        OBSIDIAN_RE.lastIndex = 0;
        while ((match = OBSIDIAN_RE.exec(text)) !== null) {
          changed = true;
          if (match.index > lastIdx) {
            next.push({ type: 'text', value: text.slice(lastIdx, match.index) });
          }
          const isEmbed = match[1] === '!';
          const target = match[2].trim();
          const hash = match[3]?.trim();
          const alias = match[4]?.trim();
          if (isEmbed) {
            next.push({
              type: 'image',
              url: target,
              alt: alias || target,
            });
          } else {
            const href = hash ? `${target}#${hash}` : target;
            next.push({
              type: 'link',
              url: href.includes('.') ? href : `${target}.md${hash ? `#${hash}` : ''}`,
              children: [{ type: 'text', value: alias || target }],
            });
          }
          lastIdx = match.index + match[0].length;
        }
        if (lastIdx < text.length) {
          next.push({ type: 'text', value: text.slice(lastIdx) });
        }
      }
      if (changed) node.children = next;
    });
  };
}

/**
 * Strict XSS sanitization schema allowing math & callout data attributes
 * while still blocking <script>, javascript: URLs, and inline event handlers.
 */
export const readerSanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    blockquote: [
      ...(defaultSchema.attributes?.blockquote || []),
      'dataCallout',
      'dataCalloutTitle',
    ],
    code: [
      ...(defaultSchema.attributes?.code || []),
      ['className', /^language-/, 'math-inline', 'math-display'],
    ],
    span: [
      ...(defaultSchema.attributes?.span || []),
      ['className', /^math-/],
    ],
    div: [
      ...(defaultSchema.attributes?.div || []),
      ['className', /^math-/],
    ],
  },
};
