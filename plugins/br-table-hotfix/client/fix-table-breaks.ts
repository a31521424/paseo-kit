/**
 * Paseo 0.18.1 rewrites every `<br>` to a Markdown hard break ("  \n") before it parses a
 * message. Inside a GFM table row that newline ends the row, so the rest of the cell becomes a
 * new row (getpaseo/paseo#8782). This rewrites `<br>` inside table rows to U+2028 LINE
 * SEPARATOR instead: Markdown does not treat it as a line ending, so the row stays whole, and
 * the browser still draws it as a line break inside the cell.
 *
 * Only table rows are touched. `<br>` in code spans, fenced code, escaped as `\<br>`, and
 * outside tables is left alone.
 */

export const LINE_SEPARATOR = " ";

const BR_TAG = /^<br\s*\/?>/i;
const DELIMITER_ROW = /^ {0,3}\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

export function hasBreakTag(text: string): boolean {
  return /<br\b/i.test(text);
}

export function fixTableBreaks(text: string): string {
  if (!hasBreakTag(text)) return text;
  const lines = text.split("\n");
  let fence: string | null = null;
  let inTable = false;
  let changed = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (fence !== null) {
      const close = FENCE.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length && line.trim() === close[1]) {
        fence = null;
      }
      continue;
    }
    const open = FENCE.exec(line);
    if (open) {
      fence = open[1];
      inTable = false;
      continue;
    }

    if (line.trim() === "") {
      inTable = false;
      continue;
    }
    if (!inTable && line.includes("|") && i + 1 < lines.length && isDelimiterRow(lines[i + 1])) {
      inTable = true;
    }
    if (!inTable) continue;

    const fixed = replaceBreaksOutsideCode(line);
    if (fixed !== line) {
      lines[i] = fixed;
      changed = true;
    }
  }

  return changed ? lines.join("\n") : text;
}

function isDelimiterRow(line: string): boolean {
  return line.includes("-") && (line.includes("|") || /^ {0,3}:?-+:?\s*$/.test(line)) && DELIMITER_ROW.test(line);
}

function replaceBreaksOutsideCode(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "\\" && i + 1 < line.length) {
      out += line.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (line[i + run] === "`") run++;
      const close = findBacktickRun(line, i + run, run);
      if (close === -1) {
        out += line.slice(i, i + run);
        i += run;
      } else {
        out += line.slice(i, close + run);
        i = close + run;
      }
      continue;
    }
    if (ch === "<") {
      const tag = BR_TAG.exec(line.slice(i));
      if (tag) {
        out += LINE_SEPARATOR;
        i += tag[0].length;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function findBacktickRun(line: string, from: number, length: number): number {
  for (let i = from; i < line.length; i++) {
    if (line[i] !== "`") continue;
    let run = 1;
    while (line[i + run] === "`") run++;
    if (run === length) return i;
    i += run - 1;
  }
  return -1;
}
