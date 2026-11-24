/**
 * Open at login (B9): Settings › About's switch. Off until the person turns it on; macOS keeps
 * the setting (`SMAppService.mainApp` in `mac/Sources/InLoop/LoginItem.swift`).
 */

export interface LoginItemState {
  /** macOS opens the app when the person logs in. */
  on: boolean;
  /** Registered, but macOS wants it allowed in System Settings › General › Login Items first. */
  approval: boolean;
}

/** Whether the switch reads as on: a registration waiting for approval is what they asked for. */
export function loginItemChecked(s: LoginItemState | null): boolean {
  return !!s && (s.on || s.approval);
}

/** The line under the switch, said before it's clicked. */
export function loginItemNote(s: LoginItemState | null): string {
  if (s?.approval) {
    return 'macOS needs your OK first: turn on In the Loop in System Settings › General › Login Items.';
  }
  if (s?.on) {
    return 'In the Loop opens when you log in, so Claude keeps building after your Mac restarts.';
  }
  return 'Open In the Loop when you log in, so Claude keeps building after your Mac restarts.';
}
