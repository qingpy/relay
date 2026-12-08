/**
 * Chat markdown, same pipeline as Markdown.tsx. Run: npx tsx src/lib/markdown.test.ts
 */
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import {
  GFM_STRIKE,
  protectCodePipes,
  remarkEmphasis,
  remarkHtmlBr,
  remarkMathChat,
  remarkRestorePipes,
} from './markdown';

let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a !== b) {
    failed++;
    console.error(`FAIL ${name}\n  got  ${a}\n  want ${b}`);
  }
}

type N = {
  type: string;
  value?: string;
  url?: string;
  children?: N[];
};

function parse(md: string): N {
  const processor = unified()
    .use(remarkParse)
    .use(remarkMathChat)
    .use(remarkGfm, GFM_STRIKE)
    .use(remarkEmphasis)
    .use(remarkBreaks);
  const tree = processor.runSync(
    processor.parse(protectCodePipes(md)),
  ) as N;
  (remarkRestorePipes() as (t: N) => void)(tree);
  (remarkHtmlBr() as (t: N) => void)(tree);
  return tree;
}

function walk(node: N, acc: N[] = []): N[] {
  acc.push(node);
  if (node.children) for (const c of node.children) walk(c, acc);
  return acc;
}

function maths(md: string) {
  return walk(parse(md))
    .filter((n) => n.type === 'inlineMath' || n.type === 'math')
    .map((n) => ({
      display: n.type === 'math',
      tex: (n.value ?? '').trim(),
    }));
}

function visible(md: string): string {
  const out: string[] = [];
  for (const n of walk(parse(md))) {
    if (n.type === 'text' && n.value) out.push(n.value);
    else if (n.type === 'inlineMath') out.push(`$${n.value}$`);
    else if (n.type === 'math') out.push(`$$${(n.value ?? '').trim()}$$`);
  }
  return out.join('');
}

/** Inline HTML-ish view of strong / emphasis / delete spans. */
function spans(md: string): string {
  const tag: Record<string, string> = { strong: 'b', emphasis: 'i', delete: 'del' };
  const show = (n: N): string => {
    if (n.type === 'text') return n.value ?? '';
    const inner = (n.children ?? []).map(show).join('');
    const t = tag[n.type];
    return t ? `<${t}>${inner}</${t}>` : inner;
  };
  return show(parse(md));
}

const currencyEscaped = `* **Single amounts:** The subscription fee is \\$12 per month.
* **Decimal values:** A standard coffee costs \\$4.75.
* **Multiple amounts in one line:** A ticket costs \\$25, a snack is \\$8, and parking is \\$10.
* **Large formatted numbers:** Total revenue was reported at \\$1,250,000.50.`;

eq('escaped currency: no math', maths(currencyEscaped), []);
eq(
  'escaped currency: renders as dollars',
  visible(currencyEscaped),
  'Single amounts: The subscription fee is $12 per month.Decimal values: A standard coffee costs $4.75.Multiple amounts in one line: A ticket costs $25, a snack is $8, and parking is $10.Large formatted numbers: Total revenue was reported at $1,250,000.50.',
);

eq('single \\$12 is not math', maths('The subscription fee is \\$12 per month.'), []);
eq('decimal \\$4.75 is not math', maths('A standard coffee costs \\$4.75.'), []);
eq(
  'multi \\$ on one line is not math',
  maths('A ticket costs \\$25, a snack is \\$8, and parking is \\$10.'),
  [],
);
eq('unescaped $5 and $3 is currency', maths('A coffee is $5 and tea is $3.'), []);
eq(
  'unescaped $25, $8, $10 is currency',
  maths('A ticket costs $25, a snack is $8, and parking is $10.'),
  [],
);
eq('bare $12 is currency', maths('The fee is $12 per month.'), []);
eq(
  'range \\$10-\\$20 is currency',
  maths('A range of \\$10-\\$20 should remain text.'),
  [],
);
eq('escaped \\$x = y\\$ is currency', maths('Escaped dollar: \\$x = y\\$'), []);

eq('inline math', maths('Einstein said $E=mc^2$.'), [
  { display: false, tex: 'E=mc^2' },
]);
eq('digit-leading math $2^n$', maths('Complexity $2^n$ grows fast.'), [
  { display: false, tex: '2^n' },
]);
eq('\\\\$ currency next to $x$ math', maths('Use \\$ for currency and $x$ for math.'), [
  { display: false, tex: 'x' },
]);
eq('display aligned', maths('$$\\begin{aligned}\na &= 1 \\\\\nb &= 2\n\\end{aligned}$$'), [
  { display: true, tex: '\\begin{aligned}\na &= 1 \\\\\nb &= 2\n\\end{aligned}' },
]);
eq(
  'display $$ text…text $$ across lines keeps its first line',
  maths('$$L = \\begin{bmatrix}\na & b\n\\end{bmatrix}}_{x}$$\n\nAfter'),
  [{ display: true, tex: 'L = \\begin{bmatrix}\na & b\n\\end{bmatrix}}_{x}' }],
);
eq(
  'display closer ends the block; prose after it is not math',
  visible('$$\\underbrace{a\n& b}_{c}$$\n\n### Then $x$'),
  '$$\\underbrace{a\n& b}_{c}$$Then $x$',
);
eq('$$x$$ alone on a line is display', maths('Text\n\n$$x^2$$\n\nMore'), [
  { display: true, tex: 'x^2' },
]);
eq('$$x$$ inside a line stays inline', maths('Inline $$x^2$$ here.'), [
  { display: false, tex: 'x^2' },
]);
eq(
  'display math in a list item stays in the item',
  walk(parse('* **Form:**\n  $$q = a\n  + b$$\n  At $s$:\n  $$q = 1$$\n* Next')).filter(
    (n) => n.type === 'listItem',
  ).length,
  2,
);
eq(
  'list-item display math',
  maths('* **Form:**\n  $$q = a\n  + b$$\n  $$q = 1$$'),
  [
    { display: true, tex: 'q = a\n+ b' },
    { display: true, tex: 'q = 1' },
  ],
);
eq('fence opener with inline closer', maths('$$\n\\begin{x}\na\n\\end{x}$$\nAfter'), [
  { display: true, tex: '\\begin{x}\na\n\\end{x}' },
]);
eq('text after a multi-line closer: the span is inline math', maths('$$a\nb$$ where $b$ is 1'), [
  { display: false, tex: 'a\nb' },
  { display: false, tex: 'b' },
]);
eq('mid-line $$ span across lines is math', maths('So $$a\nb$$ holds.'), [
  { display: false, tex: 'a\nb' },
]);
eq('inline $ cannot span lines', maths('A $a\nb$ c'), []);
eq('indented code keeps $$', maths('Text\n\n    $$x$$\n'), []);
eq('$$ in a fence opener line stays literal content', maths('$$\na $$ b\n$$'), [
  { display: true, tex: 'a $$ b' },
]);
eq('unclosed $$a ends at a blank line', visible('$$a\nb\n\nAfter $x$'), '$$a\nb$$After $x$');
eq('$$x$$ line interrupts a paragraph', maths('Where:\n$$x^2$$'), [
  { display: true, tex: 'x^2' },
]);
eq('escaped \\$$ does not close', maths('$$a \\$$\nb$$'), [
  { display: true, tex: 'a \\$$\nb' },
]);
eq('blockquote display math', maths('> $$a\n> b$$'), [{ display: true, tex: 'a\nb' }]);
eq('streaming $$a with no closer is display', maths('$$\\underbrace{a'), [
  { display: true, tex: '\\underbrace{a' },
]);
eq('\\( is escaped paren, not math', maths('Inline \\(x^2\\) here.'), []);
eq('\\[ is escaped bracket, not math', maths('See \\[y^2\\].'), []);
eq(
  'escaped parens in URL are not math',
  maths('[Escaped](https://example.com/path/\\(escaped\\))'),
  [],
);
eq(
  'escaped parens in URL stay in the href',
  walk(parse('[Escaped](https://example.com/path/\\(escaped\\))')).some(
    (n) => n.type === 'link' && n.url === 'https://example.com/path/(escaped)',
  ),
  true,
);
eq('double-backtick code keeps $', maths('`` $x$ ``'), []);
eq(
  '4-backtick fence keeps inner $ and nested ```',
  maths('````md\n$x$\n```\n$y$\n```\n````'),
  [],
);
eq('single-backtick code keeps $', maths('`$x$`'), []);
eq('tilde fence keeps $', maths('~~~~\n$x$\n```\n$y$\n```\n~~~~'), []);
eq(
  'table cell $\\vert$ is math',
  maths('| Left | Right |\n| --- | --- |\n| n | $\\vert x \\vert \\le 1$ |'),
  [{ display: false, tex: '\\vert x \\vert \\le 1' }],
);
{
  const nodes = walk(
    parse('| a | `` `a | b` `` | c |\n| --- | --- | --- |\n| 1 | `` `x | y` `` | 3 |'),
  );
  const codes = nodes.filter((n) => n.type === 'inlineCode').map((n) => n.value);
  const cells = nodes.filter((n) => n.type === 'tableCell').length;
  eq('table pipe inside double-backtick code', codes, ['`a | b`', '`x | y`']);
  eq('table with code-pipes has 6 cells', cells, 6);
}
eq('blockquote math', maths('> $E=mc^2$'), [{ display: false, tex: 'E=mc^2' }]);
eq('list math', maths('- $E=mc^2$'), [{ display: false, tex: 'E=mc^2' }]);
eq('heading math', maths('# $E=mc^2$'), [{ display: false, tex: 'E=mc^2' }]);
eq('unclosed $$ is remainder math', maths('$$\nno closer'), [
  { display: true, tex: 'no closer' },
]);
eq('opener $ then space is not math', maths('foo$ $bar'), []);
eq(
  'two prices on two lines are not one math span',
  maths('The fee is $12 per month.\nA coffee costs $4.75.'),
  [],
);
eq(
  'rendered inline math',
  visible('Einstein said $E=mc^2$.'),
  'Einstein said $E=mc^2$.',
);
eq(
  'rendered mix',
  visible('Use \\$ for currency and $x$ for math.'),
  'Use $ for currency and $x$ for math.',
);
eq(
  'HTML block $ does not leak a token',
  walk(parse('<div>\n$x$\n</div>')).every(
    (n) => !String(n.value ?? '').includes('RLM'),
  ),
  true,
);
eq(
  'image dest with \\( is not math',
  maths('![x](https://example.com/\\(y\\))'),
  [],
);
eq(
  'link title with \\( stays a title',
  walk(parse('[L](https://example.com (Title with \\(escaped\\) parens))')).some(
    (n) => n.type === 'link' && !String(n.url ?? '').includes('RLM'),
  ),
  true,
);

eq('~~ between word and punctuation', spans('end~~. Where~~.'), 'end<del>. Where</del>.');
eq('~~ after space', spans('a ~~. Where~~. b'), 'a <del>. Where</del>. b');
eq('~~ around quotes, intraword', spans('x~~"q"~~y'), 'x<del>"q"</del>y');
eq('~~ around parens', spans('word~~(a)~~word'), 'word<del>(a)</del>word');
eq('~~ CJK punctuation', spans('中文~~。删除~~。'), '中文<del>。删除</del>。');
eq('single ~ stays literal', spans('~a~ and ~b~'), '~a~ and ~b~');
eq('~~ with spaces inside stays literal', spans('a ~~ b ~~ c'), 'a ~~ b ~~ c');
eq('** between word and punctuation', spans('end**. Where**.'), 'end<b>. Where</b>.');
eq('** after colon then word', spans('**Note:**text and **more**'), '<b>Note:</b>text and <b>more</b>');
eq('** around quotes', spans('word**"x"**word'), 'word<b>"x"</b>word');
eq('** with inner _', spans('**_Logos_**'), '<b><i>Logos</i></b>');
eq('** in table cells stay per cell', spans('| a | b |\n| - | - |\n| **x.** | **y** |'), 'ab<b>x.</b><b>y</b>');
eq('escaped \\** stays literal', spans('a\\**. b**.'), 'a**. b**.');
eq('** in inline code stays literal', spans('`a**. b**.`'), '');
eq('single * keeps CommonMark rule', spans('5*(3+4)*2'), '5*(3+4)*2');
eq('__ keeps CommonMark rule', spans('a__"b"__c'), 'a__"b"__c');
eq('emphasis inside strike', spans('x~~*a*.~~y'), 'x<del><i>a</i>.</del>y');

if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log('ok');
