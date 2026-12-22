import { friendlyError } from '../../shared/errors.js';
import type { FolderKind, FolderLook, FolderReadResult } from '../../shared/ipc.js';

/** The words the Start from a folder sheet works out (ADR-146). No React, so they're tested. */

const NAMES: Record<FolderKind, [one: string, many: string]> = {
  document: ['document', 'documents'],
  slides: ['slide deck', 'slide decks'],
  sheet: ['spreadsheet', 'spreadsheets'],
  page: ['web page', 'web pages'],
  code: ['code file', 'code files'],
  picture: ['picture', 'pictures'],
  other: ['other file', 'other files'],
};

const n = (count: number, one: string, many: string) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/** "38 files: 12 documents, 3 slide decks and 23 pictures. 4 are only in the cloud…" */
export function filesLine(l: FolderLook): string {
  if (l.denied) return '';
  if (!l.files)
    return l.more ? 'This folder is too slow to look through right now.' : 'This folder is empty.';
  const list = l.kinds.map((k) => n(k.n, ...NAMES[k.kind]));
  const kinds = list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0];
  const out = [
    `${l.more ? 'At least ' : ''}${n(l.files, 'file', 'files')}${kinds ? `: ${kinds}` : ''}.`,
  ];
  if (l.more) out.push('It’s a big folder, so Claude looks at part of it.');
  if (l.cloud)
    out.push(
      l.cloud === 1
        ? 'One is only in the cloud, so it’s left out. Download it in Finder first to include it.'
        : `${l.cloud.toLocaleString('en-US')} are only in the cloud, so they’re left out. Download them in Finder first to include them.`,
    );
  if (l.kept)
    out.push(
      l.kept === 1
        ? 'One named like a password or key is left alone.'
        : `${l.kept.toLocaleString('en-US')} named like passwords or keys are left alone.`,
    );
  return out.join(' ');
}

/** Why there's no draft, said plainly. */
export function noDraftLine(r: FolderReadResult): { title: string; line: string } {
  if (r.none === 'no-words')
    return {
      title: 'Claude found nothing it could read.',
      line: 'The files may be pictures, locked, or only in the cloud.',
    };
  if (r.none === 'unclear')
    return {
      title: 'Claude couldn’t tell what this is.',
      line: 'The files it read don’t say enough, so there’s no draft.',
    };
  const f = friendlyError(r.failed ?? '', 'Something went wrong asking Claude.');
  return { title: 'Claude couldn’t write a draft.', line: f.line };
}

/**
 * Making the loop, once, and only leading into it while the sheet is still up: whatever took the
 * sheet away meanwhile, the finished loop waits on Home and nobody is pulled into its meeting.
 */
export function makeOnce() {
  let making = false;
  let here = true;
  return {
    enter: () => {
      here = true;
    },
    leave: () => {
      here = false;
    },
    async run<T>(make: () => Promise<T>, then: (made: T) => void): Promise<void> {
      if (making) return;
      making = true;
      try {
        const made = await make();
        if (here) then(made);
      } finally {
        making = false;
      }
    },
  };
}
