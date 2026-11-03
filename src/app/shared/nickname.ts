/**
 * A phone's nickname on this Mac (Settings › Your phone › Rename), checked the same way in the
 * window, as it's typed, and in the service, where it's kept (src/phone/pairing.ts).
 */

/** The longest nickname, in characters (code points): it has to fit a row and the Approve card. */
export const NICKNAME_MAX = 30;

/**
 * Control characters, and the bidirectional overrides and isolates that could make a name read
 * as something else.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are what it refuses
const UNSHOWABLE = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/;

/** What's wrong with a nickname as typed, in words for the person; '' when it's fine. */
export function nicknameProblem(raw: string): string {
  const name = raw.trim();
  if (!name) return 'Give it a name, or keep the one it has.';
  if ([...name].length > NICKNAME_MAX) return `Keep it to ${NICKNAME_MAX} characters or fewer.`;
  if (UNSHOWABLE.test(name)) return 'That name has characters it can’t show.';
  return '';
}

/** A nickname made safe to keep and show: trimmed, 1 to 30 characters. Throws when it isn't one. */
export function cleanNickname(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('A name is text.');
  const problem = nicknameProblem(raw);
  if (problem) throw new Error(problem);
  return raw.trim();
}
