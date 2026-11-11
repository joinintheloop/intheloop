/**
 * A shared folder as the window shows it (ADR-110). Types only, no Node imports: the renderer
 * reads this file.
 */
export interface SharedFolderView {
  path: string;
  /** The folder's own name. */
  name: string;
  /** Where it is, with the home folder as `~`. */
  where: string;
  at: string;
  via: 'picker' | 'meeting' | 'past-work';
  /** Moved, renamed or on a drive that isn't plugged in: Claude can't read it now. */
  missing: boolean;
}
