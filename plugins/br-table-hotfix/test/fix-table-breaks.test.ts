import assert from "node:assert/strict";
import { test } from "node:test";
import { fixTableBreaks, LINE_SEPARATOR as LS } from "../client/fix-table-breaks.ts";

test("rewrites <br> variants inside table rows", () => {
  const src = "| A | B |\n|---|---|\n| 1 | a<br>b<br/>c<BR />d |\n";
  assert.equal(fixTableBreaks(src), `| A | B |\n|---|---|\n| 1 | a${LS}b${LS}c${LS}d |\n`);
});

test("leaves text without tables or <br> untouched", () => {
  assert.equal(fixTableBreaks("one<br>two"), "one<br>two");
  const table = "| A |\n|---|\n| x |";
  assert.equal(fixTableBreaks(table), table);
});

test("leaves <br> in prose around a table alone", () => {
  const src = "before<br>x\n\n| A |\n|---|\n| a<br>b |\n\nafter<br>y";
  assert.equal(fixTableBreaks(src), `before<br>x\n\n| A |\n|---|\n| a${LS}b |\n\nafter<br>y`);
});

test("skips code spans, escapes and fenced code", () => {
  const src = "| A | B |\n|:-|-:|\n| `a<br>b` | \\<br> c<br>d |\n\n```md\n| A |\n|---|\n| a<br>b |\n```";
  assert.equal(
    fixTableBreaks(src),
    `| A | B |\n|:-|-:|\n| \`a<br>b\` | \\<br> c${LS}d |\n\n\`\`\`md\n| A |\n|---|\n| a<br>b |\n\`\`\``,
  );
});

test("handles the header row and tables without outer pipes", () => {
  const src = "A<br>1 | B\n--- | ---\nx<br>y | z";
  assert.equal(fixTableBreaks(src), `A${LS}1 | B\n--- | ---\nx${LS}y | z`);
});
