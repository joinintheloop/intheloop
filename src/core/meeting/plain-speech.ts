/**
 * Claude's words as they're said and captioned: plain sentences, with no markdown marks. The host
 * is told to speak in plain sentences (prompts/host.md), but a reply written for reading (a list,
 * a bold term) still reaches the voice and the captions now and then; the voice reads the marks
 * out or skips oddly, and the caption shows "**". This is the one place they come off, for
 * everything the meeting shows or says as Claude speaking: the window's chat and captions, the
 * phone's, and the speech itself.
 *
 * What it does, line by line:
 * - headings (`## Hours`), quotes (`> `) and list markers (`- `, `* `, `• `, `1. `, `2) `) at the
 *   start of a line go; the line's words stay, and stay on their own line, so a list still splits
 *   into one sentence per item;
 * - bold and italics (`**x**`, `__x__`, `*x*`, `_x_`), strikethrough and code ticks go, keeping
 *   the words;
 * - a link keeps its words (`[the menu](https://…)` → "the menu"); an image is dropped;
 * - a rule (`---`) and a table's divider row are dropped; a table row's cells become a sentence.
 *
 * Words that only look like markdown stay: snake_case names, 2*3, a lone asterisk.
 */
export function plainSpeech(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let fence = false;
  for (const raw of lines) {
    let line = raw;
    // A fenced code block's fence lines go; what's inside is said as written.
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (!fence) {
      // A rule, or a table's divider row: nothing to say.
      if (
        /^\s*([-*_])(\s*\1){2,}\s*$/.test(line) ||
        /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)
      ) {
        continue;
      }
      line = line
        // Headings and quotes.
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/\s+#+\s*$/, '')
        .replace(/^\s*(>\s?)+/, '')
        // List markers and task boxes.
        .replace(/^\s*(?:[-*+•‣◦]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/, '');
      // A table row: its cells, as a sentence.
      if (/^\s*\|.*\|\s*$/.test(line)) {
        line = line
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((c) => c.trim())
          .filter(Boolean)
          .join(', ');
      }
      line = inline(line);
    }
    out.push(line.replace(/[ \t]+/g, ' ').trim());
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function inline(s: string): string {
  return (
    s
      // Images go; links keep their words. Bare autolinks lose their brackets.
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, '$1')
      .replace(/<((?:https?:\/\/|mailto:)[^>\s]+)>/g, '$1')
      // Code ticks keep the code.
      .replace(/`{1,3}([^`]+)`{1,3}/g, '$1')
      // Bold, then italics, then strikethrough. An emphasis mark must hug its words, so "2 * 3"
      // and snake_case stay as they are.
      .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
      .replace(/(^|[^\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])/g, '$1$2')
      .replace(/(^|[^\w_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\w_])/g, '$1$2')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1')
      // Stray pairs of marks left by a half-formed bold.
      .replace(/\*\*+/g, '')
  );
}
