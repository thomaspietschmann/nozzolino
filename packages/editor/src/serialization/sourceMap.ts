import type { Node } from 'prosemirror-model';

/**
 * ProseMirror nodes are immutable and an edit only replaces the nodes on the
 * path to the change. A top-level block that is still the same object as after
 * loading is therefore unedited, and its original source can be written back
 * byte for byte.
 */
export interface SourceLayout {
  /** Top-level blocks in file order. */
  blocks: Node[];
  /** Text around the blocks: gaps[i] precedes blocks[i], the last entry follows the last block. */
  gaps: string[];
  /** Line ending for newly written blocks. */
  eol: string;
}

export interface BlockSource {
  layout: SourceLayout;
  index: number;
  text: string;
  /** Unclosed fence: would swallow whatever is written behind it. */
  openEnded: boolean;
}

const blockSources = new WeakMap<Node, BlockSource>();
const docSources = new WeakMap<Node, string>();

export function setBlockSource(node: Node, source: BlockSource): void {
  blockSources.set(node, source);
}

export function getBlockSource(node: Node): BlockSource | undefined {
  return blockSources.get(node);
}

export function setDocSource(doc: Node, markdown: string): void {
  docSources.set(doc, markdown);
}

export function getDocSource(doc: Node): string | undefined {
  return docSources.get(doc);
}
