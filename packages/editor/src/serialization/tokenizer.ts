import { defaultMarkdownParser } from 'prosemirror-markdown';
import { WIKILINK_REGEX } from '@notes-app/common';

type MarkdownIt = typeof defaultMarkdownParser.tokenizer;
export type Token = ReturnType<MarkdownIt['parse']>[number];
type BlockRule = Parameters<MarkdownIt['block']['ruler']['at']>[1];
type StateBlock = Parameters<BlockRule>[0];
/** markdown-it environment; carries the link reference definitions. */
export type MarkdownEnv = Record<string, unknown>;

// The pipes of [[Title||TYPE]] would split a table cell. They are swapped for
// these noncharacters while markdown-it runs and restored in the tokens.
const PIPES = '\ufdd0\ufdd1';
const TYPED_WIKILINK = new RegExp(`(\\[\\[[^\\]|\\n]+)\\|\\|(?=[^\\]\\n]+\\]\\])`, 'g');
const WIKILINK_AT = new RegExp(WIKILINK_REGEX.source, 'y');
const FOOTNOTE_REF_AT = /\[\^([^\]\s]+)\]/y;
const FOOTNOTE_DEF = /^\[\^([^\]\s]+)\]:/;

const md = createTokenizer();

function createTokenizer(): MarkdownIt {
  // A private instance: the tokenizer of defaultMarkdownParser is shared.
  const MarkdownItClass = defaultMarkdownParser.tokenizer.constructor as new (
    preset: string,
    options: { html: boolean },
  ) => MarkdownIt;
  const instance = new MarkdownItClass('commonmark', { html: true });
  instance.enable(['table', 'strikethrough']);

  // Keep destinations exactly as written instead of percent-encoding them.
  instance.normalizeLink = (url) => url;
  instance.normalizeLinkText = (text) => text;
  const validateLink = instance.validateLink.bind(instance);
  instance.validateLink = (url) => /^\s*file:/i.test(url) || validateLink(url);

  addFootnotes(instance);
  keepReferenceDefinitions(instance);
  keepSurplusCells(instance);
  addWikilinks(instance);
  addTasks(instance);
  return instance;
}

function lineAt(state: StateBlock, line: number): string {
  return state.src.slice(state.bMarks[line]! + state.tShift[line]!, state.eMarks[line]);
}

function blockRule(instance: MarkdownIt, name: string): BlockRule {
  const { ruler } = instance.block;
  const rules = (ruler as unknown as { __rules__: { name: string; fn: BlockRule }[] }).__rules__;
  return rules.find((rule) => rule.name === name)!.fn;
}

/** Emits link reference definitions as raw blocks; markdown-it drops them. */
function keepReferenceDefinitions(instance: MarkdownIt): void {
  const { ruler } = instance.block;
  const original = blockRule(instance, 'reference');

  ruler.at('reference', (state, startLine, endLine, silent) => {
    if (!original(state, startLine, endLine, silent)) return false;
    if (!silent) {
      const token = state.push('raw_block', '', 0);
      token.content = state.getLines(startLine, state.line, state.blkIndent, false);
      token.map = [startLine, state.line];
    }
    return true;
  });
}

/** GFM drops the cells of rows that are longer than the header; keeps such tables as raw blocks. */
function keepSurplusCells(instance: MarkdownIt): void {
  const original = blockRule(instance, 'table');
  instance.block.ruler.at(
    'table',
    (state, startLine, endLine, silent) => {
      const before = state.tokens.length;
      if (!original(state, startLine, endLine, silent)) return false;
      if (silent) return true;
      const columns = state.tokens.slice(before).filter((t) => t.type === 'th_open').length;
      let hasSurplus = false;
      for (let line = startLine + 2; line < state.line; line++) {
        const row = lineAt(state, line).trim().replace(/^\|/, '').replace(/(^|[^\\])\|$/, '$1');
        if (row.split(/(?<!\\)\|/).length > columns) hasSurplus = true;
      }
      if (hasSurplus) {
        state.tokens.length = before;
        const token = state.push('raw_block', '', 0);
        token.content = state.getLines(startLine, state.line, state.blkIndent, false);
        token.map = [startLine, state.line];
      }
      return true;
    },
    { alt: ['paragraph', 'reference'] },
  );
}

function addFootnotes(instance: MarkdownIt): void {
  instance.block.ruler.before(
    'reference',
    'footnote_def',
    (state, startLine, endLine, silent) => {
      if (state.sCount[startLine]! - state.blkIndent >= 4) return false;
      const match = FOOTNOTE_DEF.exec(lineAt(state, startLine));
      if (!match) return false;
      if (silent) return true;

      const open = state.push('footnote_def_open', '', 1);
      open.meta = { label: match[1] };
      const map: [number, number] = [startLine, 0];
      open.map = map;

      // Same bookkeeping as for list items: the text behind the label becomes
      // the first line of a container that is indented by four columns.
      const bMark = state.bMarks[startLine]!;
      const tShift = state.tShift[startLine]!;
      const sCount = state.sCount[startLine]!;
      const parentType = state.parentType;
      const contentStart = bMark + tShift + match[0].length;
      let pos = contentStart;
      while (pos < state.eMarks[startLine]! && /[ \t]/.test(state.src[pos]!)) pos++;

      state.bMarks[startLine] = contentStart;
      state.tShift[startLine] = pos - contentStart;
      state.blkIndent += 4;
      state.sCount[startLine] = state.blkIndent;
      state.parentType = 'footnote' as typeof parentType;
      state.md.block.tokenize(state, startLine, endLine);
      state.parentType = parentType;
      state.blkIndent -= 4;
      state.bMarks[startLine] = bMark;
      state.tShift[startLine] = tShift;
      state.sCount[startLine] = sCount;

      state.push('footnote_def_close', '', -1);
      map[1] = state.line;
      return true;
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  );

  instance.inline.ruler.before('link', 'footnote_ref', (state, silent) => {
    FOOTNOTE_REF_AT.lastIndex = state.pos;
    const match = FOOTNOTE_REF_AT.exec(state.src);
    if (!match) return false;
    if (!silent) state.push('footnote_ref', '', 0).meta = { label: match[1] };
    state.pos += match[0].length;
    return true;
  });
}

function addWikilinks(instance: MarkdownIt): void {
  instance.inline.ruler.before('link', 'wikilink', (state, silent) => {
    // `[[[a]]](b)` and `[[^1]](b)` are links around a wikilink or footnote.
    if (!/^\[\[(?![[^])/.test(state.src.slice(state.pos, state.pos + 3))) return false;
    // Same length, so positions stay valid.
    WIKILINK_AT.lastIndex = state.pos;
    const match = WIKILINK_AT.exec(state.src.replaceAll(PIPES, '||'));
    if (!match || match[0].includes('\n')) return false;
    if (!silent) {
      state.push('wikilink', '', 0).meta = {
        title: match[1]!.trim(),
        relationshipType: match[2]?.trim() || null,
      };
    }
    state.pos += match[0].length;
    return true;
  });
}

/** Moves a leading `[ ]` / `[x]` from the text of a list item to its open token. */
function addTasks(instance: MarkdownIt): void {
  instance.core.ruler.after('block', 'task_items', (state) => {
    state.tokens.forEach((token, i) => {
      const inline = state.tokens[i + 2];
      if (token.type !== 'list_item_open' || inline?.type !== 'inline') return;
      if (state.tokens[i + 1]!.type !== 'paragraph_open') return;
      const match = /^\[([ xX])\](?:[ \t]+|(?=\n)|$)/.exec(inline.content);
      if (!match) return;
      token.meta = { checked: match[1] !== ' ' };
      inline.content = inline.content.slice(match[0].length);
    });
  });
}

function restorePipes(tokens: Token[]): void {
  for (const token of tokens) {
    if (token.content.includes(PIPES)) token.content = token.content.replaceAll(PIPES, '||');
    if (token.info.includes(PIPES)) token.info = token.info.replaceAll(PIPES, '||');
    for (const attr of token.attrs ?? []) {
      // `start` of ordered lists is a number despite the typings.
      if (typeof attr[1] === 'string') attr[1] = attr[1].replaceAll(PIPES, '||');
    }
    if (token.children) restorePipes(token.children);
  }
}

/** Tokenizes Markdown into the tokens that `fromMarkdown` maps to the schema. */
export function tokenize(markdown: string, env: MarkdownEnv = {}): Token[] {
  const tokens = md.parse(markdown.replace(TYPED_WIKILINK, `$1${PIPES}`), env);
  restorePipes(tokens);

  // Table cells contain bare inline tokens; the schema wants a paragraph in between.
  const result: Token[] = [];
  let inCell = false;
  for (const token of tokens) {
    const cellOpen = token.type === 'th_open' || token.type === 'td_open';
    const cellClose = token.type === 'th_close' || token.type === 'td_close';
    if (cellOpen) inCell = true;
    if (cellClose) {
      inCell = false;
      result.push(syntheticToken(token, 'paragraph_close', -1));
    }
    if (inCell && token.type === 'inline') {
      for (const child of token.children ?? []) {
        if (child.type === 'html_inline' && /^<br\s*\/?>$/i.test(child.content)) {
          child.type = 'hardbreak';
        }
      }
    }
    result.push(token);
    if (cellOpen) result.push(syntheticToken(token, 'paragraph_open', 1));
  }
  return result;
}

function syntheticToken(like: Token, type: string, nesting: 1 | -1): Token {
  const TokenClass = like.constructor as new (type: string, tag: string, nesting: number) => Token;
  const token = new TokenClass(type, 'p', nesting);
  token.level = like.level + 1;
  return token;
}
