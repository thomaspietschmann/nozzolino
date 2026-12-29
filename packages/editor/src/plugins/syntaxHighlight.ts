import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import bash from 'highlight.js/lib/languages/bash';
import java from 'highlight.js/lib/languages/java';
import rust from 'highlight.js/lib/languages/rust';
import ruby from 'highlight.js/lib/languages/ruby';
import kotlin from 'highlight.js/lib/languages/kotlin';

// Register exactly the 7 languages from ADR-0003 / constants.ts
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('java', java);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('ruby', ruby);
hljs.registerLanguage('kotlin', kotlin);

const key = new PluginKey<DecorationSet>('syntaxHighlight');

export function buildSyntaxHighlightPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key,
    state: {
      init(_config, state) {
        return highlightDoc(state.doc);
      },
      apply(tr, old) {
        if (!tr.docChanged) return old;
        return highlightDoc(tr.doc);
      },
    },
    props: {
      decorations(state) {
        return key.getState(state) ?? DecorationSet.empty;
      },
    },
  });
}

function highlightDoc(doc: import('prosemirror-model').Node): DecorationSet {
  const decorations: Decoration[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name !== 'code_block') return;
    const lang = (node.attrs as { language: string | null })['language'];
    if (!lang) return;

    const code = node.textContent;
    let highlighted: string;
    try {
      highlighted = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    } catch {
      return;
    }

    let from = pos + 1; // +1 for the opening of the code_block node itself
    for (const token of parseHljsHtml(highlighted)) {
      const to = from + token.text.length;
      if (token.cls) decorations.push(Decoration.inline(from, to, { class: token.cls }));
      from = to;
    }
  });

  return DecorationSet.create(doc, decorations);
}

interface HljsToken {
  text: string;
  /** Class of the innermost scope, exactly as highlight.js writes it. */
  cls: string | null;
}

/** Splits highlight.js output, whose spans may be nested, into flat text runs. */
function parseHljsHtml(html: string): HljsToken[] {
  const tokens: HljsToken[] = [];
  const scopes: string[] = [];
  for (const [, cls, close, text] of html.matchAll(/<span class="([^"]*)">|(<\/span>)|([^<]+)/g)) {
    if (cls !== undefined) scopes.push(cls);
    else if (close) scopes.pop();
    else if (text) tokens.push({ text: unescapeHtml(text), cls: scopes[scopes.length - 1] ?? null });
  }
  return tokens;
}

function unescapeHtml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, '&');
}
