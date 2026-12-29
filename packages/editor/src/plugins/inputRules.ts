import { inputRules, wrappingInputRule, textblockTypeInputRule, InputRule } from 'prosemirror-inputrules';
import type { MarkType } from 'prosemirror-model';
import type { Plugin } from 'prosemirror-state';
import { schema } from '../schema.js';

/** Removes the delimiters around group 1 and marks the text in between. */
function markInputRule(pattern: RegExp, markType: MarkType): InputRule {
  return new InputRule(pattern, (state, match, start, end) => {
    const content = match[1] ?? '';
    const from = start + match[0].indexOf(content);
    const to = from + content.length;
    // Marking in place keeps wikilinks and other marks inside the range.
    return state.tr
      .delete(to, end)
      .delete(start, from)
      .addMark(start, start + content.length, markType.create())
      .removeStoredMark(markType);
  });
}

const LINK_TARGET = String.raw`\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*|<[^<>]+>)(?:\s+"([^"]*)")?\)$`;

function linkAttrs(target: string, title: string | undefined): { url: string; title: string | null } {
  return { url: target.replace(/^<(.*)>$/, '$1'), title: title || null };
}

export function buildInputRules(): Plugin {
  return inputRules({
    rules: [
      // Headings: # ## ###
      textblockTypeInputRule(/^(#{1,6})\s$/, schema.nodes['heading']!, (match) => ({
        level: match[1]!.length,
      })),

      // Blockquote: >
      wrappingInputRule(/^\s*>\s$/, schema.nodes['blockquote']!),

      // Bullet list: - or * or +
      wrappingInputRule(/^\s*[-*+]\s$/, schema.nodes['bullet_list']!),

      // Ordered list: 1.
      wrappingInputRule(
        /^(\d+)\.\s$/,
        schema.nodes['ordered_list']!,
        (match) => ({ order: parseInt(match[1] ?? '1', 10) }),
        (match, node) => node.childCount + (node.attrs['order'] as number) === parseInt(match[1] ?? '1', 10)
      ),

      // Code block: ``` or ```lang
      textblockTypeInputRule(/^```(\w*)\s$/, schema.nodes['code_block']!, (match) => ({
        language: match[1] || null,
        info: match[1] ?? '',
      })),

      // Task item: [ ] or [x] at the start of a list item
      new InputRule(/^\[([ xX])\]\s$/, (state, match, start, end) => {
        const $start = state.doc.resolve(start);
        const item = $start.node(-1);
        if (item?.type.name !== 'list_item' || $start.index(-1) !== 0) return null;
        return state.tr
          .delete(start, end)
          .setNodeMarkup($start.before(-1), null, { checked: match[1] !== ' ' });
      }),

      // Footnote definition: [^1]: at the start of a paragraph
      wrappingInputRule(/^\[\^([^\]\s]+)\]:\s$/, schema.nodes['footnote_def']!, (match) => ({
        label: match[1],
      })),
      // … which may already have become a reference when the bracket was typed
      new InputRule(/^\ufffc:\s$/, (state, _match, start, end) => {
        const ref = state.doc.nodeAt(start);
        if (ref?.type.name !== 'footnote_ref') return null;
        const tr = state.tr.delete(start, end);
        const range = tr.doc.resolve(start).blockRange();
        return range && tr.wrap(range, [{ type: schema.nodes['footnote_def']!, attrs: ref.attrs }]);
      }),

      // Footnote reference: [^1]
      new InputRule(/\[\^([^\]\s]+)\]$/, (state, match, start, end) =>
        state.tr.replaceWith(start, end, schema.nodes['footnote_ref']!.create({ label: match[1] })),
      ),

      // Image: ![alt](src)
      new InputRule(new RegExp(String.raw`!\[([^[\]]*)\]` + LINK_TARGET), (state, match, start, end) => {
        const { url, title } = linkAttrs(match[2]!, match[3]);
        if (!url) return null;
        const image = schema.nodes['image']!.create({ src: url, alt: match[1] || null, title });
        return state.tr.replaceWith(start, end, image);
      }),

      // Link: [text](url)
      new InputRule(new RegExp(String.raw`(?<![!\[])\[([^[\]]+)\]` + LINK_TARGET), (state, match, start, end) => {
        const { url, title } = linkAttrs(match[2]!, match[3]);
        if (!url) return null;
        const length = match[1]!.length;
        return state.tr
          .delete(start + 1 + length, end)
          .delete(start, start + 1)
          .addMark(start, start + length, schema.marks['link']!.create({ href: url, title }))
          .removeStoredMark(schema.marks['link']!);
      }),

      // Horizontal rule: ---
      new InputRule(/^---$/, (state, _match, start, end) => {
        const hr = schema.nodes['horizontal_rule']!.create();
        return state.tr.replaceRangeWith(start, end, hr);
      }),

      // Bold: **text** (must be checked before the italic *text* rule)
      markInputRule(/\*\*([^*]+)\*\*$/, schema.marks['strong']!),

      // Bold: __text__
      markInputRule(/__([^_]+)__$/, schema.marks['strong']!),

      // Italic: *text* — negative lookbehind/lookahead prevents premature match
      // when the user is still typing **text** (would otherwise match *text* midway).
      markInputRule(/(?<!\*)\*([^*]+)\*(?!\*)$/, schema.marks['em']!),

      // Italic: _text_ — same guard against __text__ triggering italic early.
      markInputRule(/(?<!_)_([^_]+)_(?!_)$/, schema.marks['em']!),

      // Inline code: `text`
      markInputRule(/`([^`]+)`$/, schema.marks['code']!),

      // Strikethrough: ~~text~~
      markInputRule(/~~([^~]+)~~$/, schema.marks['strikethrough']!),
    ],
  });
}
