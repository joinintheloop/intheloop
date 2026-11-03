/**
 * The page a new project starts with (templates/project/site/index.html) isn't work Claude made:
 * it holds the site's place until the first build. It's recognised by its marker,
 * `<meta name="inloop-placeholder" content="1">`, and, for projects made before the marker, by
 * being the old placeholder word for word. Either way it's left off the Work shelf, the phone's
 * work list and the stage's menu, so a new loop says "nothing made yet" instead of showing it.
 */

/** The marker the template's page carries. Claude's builds replace the whole page. */
export const PLACEHOLDER_META = /<meta\s+name=["']inloop-placeholder["'][^>]*>/i;

/** The placeholder every project had before the marker (until 2026-11), whitespace aside. */
const OLD_PLACEHOLDER = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>New project</title>
    <style>
      body { font-family: system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; color: #444; }
    </style>
  </head>
  <body>
    <p>Nothing here yet. We'll build it together.</p>
  </body>
</html>`;

const squash = (s: string) => s.replace(/\s+/g, '').toLowerCase();
const OLD = squash(OLD_PLACEHOLDER);

/** True for the template's placeholder page, marked or the old one exactly. */
export function isPlaceholder(html: string): boolean {
  if (html.length > 20_000) return false;
  return PLACEHOLDER_META.test(html) || squash(html) === OLD;
}
