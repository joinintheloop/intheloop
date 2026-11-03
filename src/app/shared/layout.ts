/**
 * The meeting's layout, as pure functions the window and the tests share. The work takes the
 * window; the people are small tiles in one corner of the stage, FaceTime's picture in picture:
 * your self-view (which can be hidden), and Claude's tile beside it when Claude presents from a
 * tile rather than on the stage as the orb (`meeting.presenter`, decided per moment by `orbView`). Drag them to any corner. Both choices are remembered on this Mac.
 * (People big, the second view of #25b, was removed by the owner's call, 2026-10-30.)
 */

export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type Side = 'left' | 'right';

export interface MeetingLayout {
  /** False: your own tile is hidden ("Hide self-view"). */
  selfView: boolean;
  /** The corner of the stage the tiles sit in. */
  corner: Corner;
}

export const SELF_VIEW_KEY = 'inloop.selfView';
export const CORNER_KEY = 'inloop.tileCorner';
/** Before corners: the floating tiles' side, along the top. Read once, as the corner's default. */
export const TILE_SIDE_KEY = 'inloop.tileSide';
/** The removed view choice; a saved "people" becomes "work" (the only view left). */
export const VIEW_KEY = 'inloop.meetingView';

const CORNERS: readonly Corner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

/**
 * Bottom right by default: clear of the work bar's controls along the top, and of the top right
 * corner where the orb parks when it isn't pointing at anything.
 */
export const DEFAULT_LAYOUT: MeetingLayout = { selfView: true, corner: 'bottom-right' };

/** Reads the remembered layout; anything missing, unknown or unreadable falls back to the default. */
export function readLayout(store: Pick<Storage, 'getItem'>): MeetingLayout {
  try {
    const saved = store.getItem(CORNER_KEY);
    const oldSide = store.getItem(TILE_SIDE_KEY);
    const corner = CORNERS.includes(saved as Corner)
      ? (saved as Corner)
      : oldSide === 'left' || oldSide === 'right'
        ? (`top-${oldSide}` as Corner)
        : DEFAULT_LAYOUT.corner;
    return { selfView: store.getItem(SELF_VIEW_KEY) !== 'hidden', corner };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function saveLayout(store: Pick<Storage, 'setItem'>, layout: MeetingLayout): void {
  try {
    store.setItem(SELF_VIEW_KEY, layout.selfView ? 'shown' : 'hidden');
    store.setItem(CORNER_KEY, layout.corner);
  } catch {
    // Not remembered; this meeting still uses it.
  }
}

/** People big is gone: a Mac that remembered it is moved to work big, once. */
export function migrateLayout(store: Pick<Storage, 'getItem' | 'setItem'>): void {
  try {
    if (store.getItem(VIEW_KEY) === 'people') store.setItem(VIEW_KEY, 'work');
  } catch {
    // Nothing to move.
  }
}

export const sideOf = (c: Corner): Side => (c.endsWith('left') ? 'left' : 'right');

/** A drag shorter than this is a click on the tile, not a move. */
export const DRAG_SLOP = 6;

/**
 * Where the tiles land when a drag ends: the corner of the stage the pointer finished nearest, as
 * FaceTime's picture in picture snaps. A short drag leaves them where they were. The stage's box
 * is in the same coordinates as the pointer.
 */
export function snapCorner(
  from: Corner,
  drag: { startX: number; startY: number; x: number; y: number },
  stage: { left: number; top: number; width: number; height: number },
): Corner {
  const moved = Math.hypot(drag.x - drag.startX, drag.y - drag.startY);
  if (moved < DRAG_SLOP || stage.width <= 0 || stage.height <= 0) return from;
  const v = drag.y < stage.top + stage.height / 2 ? 'top' : 'bottom';
  const h = drag.x < stage.left + stage.width / 2 ? 'left' : 'right';
  return `${v}-${h}`;
}
