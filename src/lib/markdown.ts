/**
 * Math is a micromark construct (`remark-math` / Cherry Studio / Streamdown):
 * code, links, HTML, and fences are the real parser's, not a second lexer.
 *
 * Inline `$` is single-line and rejects a closer followed by a digit (Pandoc),
 * so `$5 and $3` stays currency. `$$` is flow, so `aligned` keeps `|` / `&` /
 * `\\`; the flow also reads TeX-style `$$a`…`b$$`. `\(` is CommonMark's
 * escaped `(`, not math.
 *
 * `|` inside code is made inert before GFM tables tokenize (GFM splits cells
 * on raw `|`; GitHub documents `\|` / `&vert;` for the same reason).
 */

import { mathFromMarkdown, mathToMarkdown } from 'mdast-util-math';
import { blankLine } from 'micromark-core-commonmark';
import { factorySpace } from 'micromark-factory-space';
import { cjkFriendlyExtension } from 'micromark-extension-cjk-friendly';
import { gfmStrikethroughCjkFriendly } from 'micromark-extension-cjk-friendly-gfm-strikethrough';
import {
  markdownLineEnding,
  markdownLineEndingOrSpace,
  unicodeWhitespace,
} from 'micromark-util-character';

interface Node {
  type: string;
  value?: string;
  children?: Node[];
  [key: string]: unknown;
}

/** Inert stand-in for `|` inside code so GFM tables do not split cells. */
const PIPE = '\uE000';

function copyCode(s: string): string {
  return s.includes('|') ? s.replace(/\|/g, PIPE) : s;
}

function fenceOpen(
  md: string,
  i: number,
): { marker: string; len: number; body: number } | null {
  let j = i;
  let spaces = 0;
  while (spaces < 3 && md[j] === ' ') {
    j++;
    spaces++;
  }
  const marker = md[j];
  if (marker !== '`' && marker !== '~') return null;
  let len = 0;
  while (md[j] === marker) {
    j++;
    len++;
  }
  if (len < 3) return null;
  const nl = md.indexOf('\n', j);
  const lineEnd = nl === -1 ? md.length : nl;
  if (marker === '`' && md.slice(j, lineEnd).includes('`')) return null;
  return { marker, len, body: nl === -1 ? md.length : nl + 1 };
}

function fenceClose(
  md: string,
  open: { marker: string; len: number; body: number },
): number {
  let i = open.body;
  while (i < md.length) {
    const line = i;
    let spaces = 0;
    while (spaces < 3 && md[i] === ' ') {
      i++;
      spaces++;
    }
    let n = 0;
    while (md[i] === open.marker) {
      i++;
      n++;
    }
    if (n >= open.len) {
      while (md[i] === ' ' || md[i] === '\t') i++;
      if (i >= md.length || md[i] === '\n') return i < md.length ? i + 1 : i;
    }
    const nl = md.indexOf('\n', line);
    if (nl === -1) return md.length;
    i = nl + 1;
  }
  return md.length;
}

function inlineCodeEnd(md: string, i: number): number {
  let n = 0;
  while (md[i + n] === '`') n++;
  if (n === 0) return -1;
  let j = i + n;
  while (j < md.length) {
    if (
      md[j] === '\n' &&
      (j + 1 >= md.length || md[j + 1] === '\n' || md[j + 1] === '\r')
    ) {
      return -1;
    }
    if (md[j] === '`') {
      let m = 0;
      while (md[j + m] === '`') m++;
      if (m === n) return j + m;
      j += m;
    } else {
      j++;
    }
  }
  return -1;
}

/** Make `|` inside fenced / inline code (and unclosed fence tails) inert,
 *  so GFM tables do not split cells there; `remarkRestorePipes` puts it back. */
export function protectCodePipes(md: string): string {
  let out = '';
  let i = 0;
  let lineStart = true;
  while (i < md.length) {
    const open: ReturnType<typeof fenceOpen> = lineStart ? fenceOpen(md, i) : null;
    const end = open
      ? fenceClose(md, open)
      : md[i] === '`'
        ? inlineCodeEnd(md, i)
        : -1;
    if (end !== -1) {
      out += copyCode(md.slice(i, end));
      lineStart = !!open;
      i = end;
      continue;
    }
    out += md[i];
    lineStart = md[i] === '\n';
    i++;
  }
  return out;
}

/**
 * micromark math (text) with Pandoc currency rules: inline `$` cannot span
 * lines (`$$` can), and a closer `$` followed by a digit is not a closer
 * (`$5 and $3`). `\$` is micromark's characterEscape.
 */
function mathTextPandoc() {
  return {
    tokenize: tokenizeMathText,
    resolve: resolveMathText,
    previous,
    name: 'mathText',
  };

  function tokenizeMathText(this: unknown, effects: any, ok: any, nok: any) {
    let sizeOpen = 0;
    let size = 0;
    let token: { type: string } | undefined;
    return start;

    function start(code: number): unknown {
      effects.enter('mathText');
      effects.enter('mathTextSequence');
      return sequenceOpen(code);
    }

    function sequenceOpen(code: number): unknown {
      if (code === 36) {
        effects.consume(code);
        sizeOpen++;
        return sequenceOpen;
      }
      effects.exit('mathTextSequence');
      // Pandoc: opener has a non-space immediately to its right.
      if (code === 32 || code === 9 || markdownLineEnding(code) || code === null) {
        return nok(code);
      }
      return between(code);
    }

    function between(code: number): unknown {
      if (code === null) return nok(code);
      if (markdownLineEnding(code)) {
        if (sizeOpen < 2) return nok(code);
        effects.enter('lineEnding');
        effects.consume(code);
        effects.exit('lineEnding');
        return between;
      }
      if (code === 36) {
        token = effects.enter('mathTextSequence');
        size = 0;
        return sequenceClose(code);
      }
      if (code === 32) {
        effects.enter('space');
        effects.consume(code);
        effects.exit('space');
        return between;
      }
      effects.enter('mathTextData');
      return data(code);
    }

    function data(code: number): unknown {
      if (
        code === null ||
        code === 32 ||
        code === 36 ||
        markdownLineEnding(code)
      ) {
        effects.exit('mathTextData');
        return between(code);
      }
      effects.consume(code);
      return data;
    }

    function sequenceClose(code: number): unknown {
      if (code === 36) {
        effects.consume(code);
        size++;
        return sequenceClose;
      }
      if (size === sizeOpen) {
        // Pandoc: closer `$` followed by a digit is currency, not math.
        if (code >= 48 && code <= 57) {
          token!.type = 'mathTextData';
          return data(code);
        }
        effects.exit('mathTextSequence');
        effects.exit('mathText');
        return ok(code);
      }
      token!.type = 'mathTextData';
      return data(code);
    }
  }
}

function resolveMathText(events: any[]) {
  let tailExitIndex = events.length - 4;
  let headEnterIndex = 3;
  let index: number;
  let enter: number | undefined;
  if (
    (events[headEnterIndex][1].type === 'lineEnding' ||
      events[headEnterIndex][1].type === 'space') &&
    (events[tailExitIndex][1].type === 'lineEnding' ||
      events[tailExitIndex][1].type === 'space')
  ) {
    index = headEnterIndex;
    while (++index < tailExitIndex) {
      if (events[index][1].type === 'mathTextData') {
        events[tailExitIndex][1].type = 'mathTextPadding';
        events[headEnterIndex][1].type = 'mathTextPadding';
        headEnterIndex += 2;
        tailExitIndex -= 2;
        break;
      }
    }
  }
  index = headEnterIndex - 1;
  tailExitIndex++;
  while (++index <= tailExitIndex) {
    if (enter === undefined) {
      if (index !== tailExitIndex && events[index][1].type !== 'lineEnding') {
        enter = index;
      }
    } else if (index === tailExitIndex || events[index][1].type === 'lineEnding') {
      events[enter][1].type = 'mathTextData';
      if (index !== enter + 2) {
        events[enter][1].end = events[index - 1][1].end;
        events.splice(enter + 2, index - enter - 2);
        tailExitIndex -= index - enter - 2;
        index = enter + 2;
      }
      enter = undefined;
    }
  }
  return events;
}

function previous(this: { events: [string, { type: string }][] }, code: number) {
  return (
    code !== 36 ||
    this.events[this.events.length - 1][1].type === 'characterEscape'
  );
}

const nonLazyContinuation = {
  tokenize: tokenizeNonLazyContinuation,
  partial: true,
};

function tokenizeNonLazyContinuation(this: any, effects: any, ok: any, nok: any) {
  const self = this;
  return start;

  function start(code: number | null): any {
    if (code === null) return ok(code);
    effects.enter('lineEnding');
    effects.consume(code);
    effects.exit('lineEnding');
    return lineStart;
  }

  function lineStart(code: number | null): any {
    return self.parser.lazy[self.now().line] ? nok(code) : ok(code);
  }
}

/**
 * micromark math (flow) that also reads display math as TeX / Pandoc / LLMs
 * write it: content may start on the opening line (`$$a`) and the closer may
 * end a content line (`b$$`), so `$$x$$` alone on a line is display. In a
 * `$$a` block, a `$$` that does not end its line hands the text back to
 * paragraphs (`$$x$$ y` is inline). An unclosed `$$a` block ends at a blank
 * line; an unclosed `$$` fence runs to the end of its container, as stock.
 */
function mathFlowTex() {
  return { tokenize: tokenizeMathFlow, concrete: true, name: 'mathFlow' };

  function tokenizeMathFlow(this: any, effects: any, ok: any, nok: any) {
    const self = this;
    const tail = self.events[self.events.length - 1];
    const initialSize =
      tail && tail[1].type === 'linePrefix'
        ? tail[2].sliceSerialize(tail[1], true).length
        : 0;
    const closingFence = { tokenize: tokenizeClosingFence, partial: true };
    const closer = { tokenize: tokenizeCloser, partial: true };
    let sizeOpen = 0;
    let run = 0;
    // Content began on the opening line.
    let tex = false;
    let firstLine = true;
    return start;

    function start(code: number | null): any {
      effects.enter('mathFlow');
      effects.enter('mathFlowFence');
      effects.enter('mathFlowFenceSequence');
      return sequenceOpen(code);
    }

    function sequenceOpen(code: number | null): any {
      if (code === 36) {
        effects.consume(code);
        sizeOpen++;
        return sequenceOpen;
      }
      if (sizeOpen < 2) return nok(code);
      effects.exit('mathFlowFenceSequence');
      return factorySpace(effects, afterOpen, 'whitespace')(code);
    }

    function afterOpen(code: number | null): any {
      effects.exit('mathFlowFence');
      if (code === null || markdownLineEnding(code)) {
        firstLine = false;
        return self.interrupt ? ok(code) : lineEnd(code);
      }
      // `$$ $$`: empty, not math.
      if (code === 36) return nok(code);
      tex = true;
      effects.enter('mathFlowValue');
      return chunk(code);
    }

    function lineEnd(code: number | null): any {
      if (code === null) return after(code);
      return effects.attempt(nonLazyContinuation, lineStart, after)(code);
    }

    function lineStart(code: number | null): any {
      return effects.attempt(closingFence, after, contentStart)(code);
    }

    function contentStart(code: number | null): any {
      return (
        initialSize
          ? factorySpace(effects, beforeChunk, 'linePrefix', initialSize + 1)
          : beforeChunk
      )(code);
    }

    function beforeChunk(code: number | null): any {
      if (code === null) return after(code);
      if (tex) return effects.check(blankLine, after, chunkStart)(code);
      if (markdownLineEnding(code)) return lineEnd(code);
      return chunkStart(code);
    }

    function chunkStart(code: number | null): any {
      effects.enter('mathFlowValue');
      return chunk(code);
    }

    function chunk(code: number | null): any {
      if (code === null || markdownLineEnding(code)) {
        effects.exit('mathFlowValue');
        if (firstLine && self.interrupt) return ok(code);
        firstLine = false;
        return lineEnd(code);
      }
      if (code === 36) return effects.check(closer, close, dollars)(code);
      effects.consume(code);
      return code === 92 ? escaped : chunk;
    }

    /** `\$`, `\\`: the next character is content, not a closer. */
    function escaped(code: number | null): any {
      if (code === null || markdownLineEnding(code)) return chunk(code);
      effects.consume(code);
      return chunk;
    }

    function dollars(code: number | null): any {
      if (code === 36) {
        effects.consume(code);
        run++;
        return dollars;
      }
      const size = run;
      run = 0;
      if (tex && size >= 2) return nok(code);
      return chunk(code);
    }

    function close(code: number | null): any {
      effects.exit('mathFlowValue');
      effects.enter('mathFlowFence');
      effects.enter('mathFlowFenceSequence');
      return closeSequence(code);
    }

    function closeSequence(code: number | null): any {
      if (code === 36) {
        effects.consume(code);
        return closeSequence;
      }
      effects.exit('mathFlowFenceSequence');
      return factorySpace(effects, closeAfter, 'whitespace')(code);
    }

    function closeAfter(code: number | null): any {
      effects.exit('mathFlowFence');
      return after(code);
    }

    function after(code: number | null): any {
      effects.exit('mathFlow');
      return ok(code);
    }

    /** `$$` (at least the opening size), then only whitespace to the line end. */
    function tokenizeCloser(effects: any, ok: any, nok: any) {
      let size = 0;
      return start;

      function start(code: number | null): any {
        effects.enter('mathFlowFenceSequence');
        return sequence(code);
      }

      function sequence(code: number | null): any {
        if (code === 36) {
          effects.consume(code);
          size++;
          return sequence;
        }
        if (size < sizeOpen) return nok(code);
        effects.exit('mathFlowFenceSequence');
        return factorySpace(effects, end, 'whitespace')(code);
      }

      function end(code: number | null): any {
        return code === null || markdownLineEnding(code) ? ok(code) : nok(code);
      }
    }

    function tokenizeClosingFence(this: any, effects: any, ok: any, nok: any) {
      let size = 0;
      return factorySpace(
        effects,
        beforeSequenceClose,
        'linePrefix',
        this.parser.constructs.disable.null.includes('codeIndented') ? undefined : 4,
      );

      function beforeSequenceClose(code: number | null): any {
        effects.enter('mathFlowFence');
        effects.enter('mathFlowFenceSequence');
        return sequenceClose(code);
      }

      function sequenceClose(code: number | null): any {
        if (code === 36) {
          size++;
          effects.consume(code);
          return sequenceClose;
        }
        if (size < sizeOpen) return nok(code);
        effects.exit('mathFlowFenceSequence');
        return factorySpace(effects, afterSequenceClose, 'whitespace')(code);
      }

      function afterSequenceClose(code: number | null): any {
        if (code === null || markdownLineEnding(code)) {
          effects.exit('mathFlowFence');
          return ok(code);
        }
        return nok(code);
      }
    }
  }
}

function mathChat() {
  return { flow: { 36: mathFlowTex() }, text: { 36: mathTextPandoc() } };
}

/** Math as a micromark construct; register before GFM. */
export function remarkMathChat(this: {
  data: () => {
    micromarkExtensions?: unknown[];
    fromMarkdownExtensions?: unknown[];
    toMarkdownExtensions?: unknown[];
  };
}) {
  const data = this.data();
  const micromarkExtensions =
    data.micromarkExtensions || (data.micromarkExtensions = []);
  const fromMarkdownExtensions =
    data.fromMarkdownExtensions || (data.fromMarkdownExtensions = []);
  const toMarkdownExtensions =
    data.toMarkdownExtensions || (data.toMarkdownExtensions = []);
  micromarkExtensions.push(mathChat());
  fromMarkdownExtensions.push(mathFromMarkdown());
  toMarkdownExtensions.push(mathToMarkdown());
}

function restorePipeValue(n: Node): void {
  if (n.value && n.value.includes(PIPE)) n.value = n.value.replaceAll(PIPE, '|');
  if (n.children) for (const c of n.children) restorePipeValue(c);
}

/** Put `|` back after GFM tables have tokenized. */
export const remarkRestorePipes = () => (tree: { children?: Node[] }) => {
  if (tree.children) for (const n of tree.children) restorePipeValue(n);
};

const BR_ONLY = /^<br\s*\/?>$/i;
const BR_IN_TEXT = /<br\s*\/?>/gi;

function splitBr(value: string): Node[] {
  const parts = value.split(BR_IN_TEXT);
  if (parts.length === 1) return [{ type: 'text', value }];
  const out: Node[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (parts[i]) out.push({ type: 'text', value: parts[i] });
    if (i < parts.length - 1) out.push({ type: 'break' });
  }
  return out;
}

function brWalk(nodes: Node[]): Node[] {
  const out: Node[] = [];
  for (const n of nodes) {
    if (
      n.type === 'code' ||
      n.type === 'inlineCode' ||
      n.type === 'math' ||
      n.type === 'inlineMath'
    ) {
      out.push(n);
      continue;
    }
    if (n.type === 'html' && n.value && BR_ONLY.test(n.value.trim())) {
      out.push({ type: 'break' });
      continue;
    }
    if (n.type === 'text' && n.value && /<br\s*\/?>/i.test(n.value)) {
      out.push(...splitBr(n.value));
      continue;
    }
    if (n.children) n.children = brWalk(n.children);
    out.push(n);
  }
  return out;
}

/** `<br>` / `<br/>` in prose and GFM table cells become hard breaks. */
export const remarkHtmlBr = () => (tree: { children?: Node[] }) => {
  if (tree.children) tree.children = brWalk(tree.children);
};

/** `~` is strikethrough only as `~~`; `~text~` stays literal. */
export const GFM_STRIKE = { singleTilde: false } as const;

type Construct = {
  tokenize: (this: any, effects: any, ok: any, nok: any) => unknown;
};

const blank = (code: number | null) =>
  code === null || markdownLineEndingOrSpace(code) || unicodeWhitespace(code);

/** CommonMark flanking will not open a run that sits between a word and
 *  punctuation, nor close one between punctuation and a word
 *  (`end~~. Where~~.`, `word**"x"**`, `**Note:**text`). A `**` or `~~` run
 *  here opens when the next character is not whitespace and closes when the
 *  previous one is not. Single `*` and every `_` keep the CommonMark rule,
 *  so `5*(3+4)*2` and `__init__` stay literal. */
function relaxDoubleRun(construct: Construct): Construct {
  return {
    ...construct,
    tokenize(effects, ok, nok) {
      const before = this.previous;
      let run: any;
      const fx = { ...effects, exit: (type: string) => (run = effects.exit(type)) };
      const done = (code: number | null) => {
        if (run.end.offset - run.start.offset === 2) {
          if (!blank(code)) run._open = true;
          if (!blank(before)) run._close = true;
        }
        return ok(code);
      };
      return construct.tokenize.call(this, fx, done, nok);
    },
  };
}

/** Emphasis and strikethrough: CJK-friendly flanking (这是**“x”**的) plus
 *  `relaxDoubleRun`. Registered here so the production bundle cannot
 *  tree-shake the micromark extensions (the remark wrappers have
 *  `sideEffects: false`); register after GFM so these constructs win. */
export function remarkEmphasis(this: { data: () => { micromarkExtensions?: unknown[] } }) {
  const data = this.data();
  const cjk = cjkFriendlyExtension();
  const strike = gfmStrikethroughCjkFriendly(GFM_STRIKE);
  const text = (ext: unknown) => (ext as { text: Record<number, Construct> }).text;
  text(cjk)[42] = relaxDoubleRun(text(cjk)[42]);
  text(strike)[126] = relaxDoubleRun(text(strike)[126]);
  (data.micromarkExtensions ||= []).push(cjk, strike);
}
