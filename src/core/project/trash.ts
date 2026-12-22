import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** Moves a folder to the Trash. Throws, with nothing removed, when it can't. */
export type Trash = (path: string) => Promise<void>;

// Finder's own way to the Trash, so Put Back works, without asking to control Finder.
const SCRIPT = `
ObjC.import('Foundation');
function run(argv) {
  // Not Ref(): reading an NSError out of one crashes osascript, and the reason is lost.
  const problem = $();
  const ok = $.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError(
    $.NSURL.fileURLWithPath(argv[0]), null, problem);
  if (!ok) throw new Error(ObjC.unwrap(problem.localizedDescription));
}`;

/**
 * The Mac's Trash (ADR-145). There is no fallback to deleting for good: if the Trash can't take
 * it, it stays where it is.
 */
export const macTrash: Trash = async (path) => {
  // A test that forgot to pass its own would fill the real Trash of whoever runs it.
  if (process.env.VITEST) throw new Error('tests pass their own trash');
  if (process.platform !== 'darwin') throw new Error('Deleting a loop needs a Mac.');
  try {
    await promisify(execFile)('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT, path], {
      timeout: 60_000,
    });
  } catch (err) {
    // "execution error: Error: Error: <why> (-2700)": only the why is for a person.
    const said = String((err as { stderr?: string }).stderr ?? '');
    const why = /Error: (?!Error:)(.+?) \(-?\d+\)/.exec(said)?.[1];
    throw new Error(why ?? 'The Trash didn’t answer.');
  }
};
