import { useEffect, useState } from 'react';
import type { MicNotice as Notice } from '../../shared/meeting-ui';
import { OpenO } from './brand';
import { media } from './media';

/** How long after joining a "Claude can't hear you" counts as the meeting starting that way. */
const START_MS = 4000;

/**
 * The notice is for a meeting that starts unheard: shown when Claude can't hear you in the first
 * moments, kept until that's fixed, you type, or you close it. Muting yourself later shows
 * nothing new (you did it; the mic button and your tile say so).
 */
export function useStartNotice(
  notice: Notice | null,
  after: boolean,
  typed: boolean,
): Notice | null {
  const [phase, setPhase] = useState<'start' | 'shown' | 'done'>('start');
  useEffect(() => {
    if (phase !== 'start') return;
    const t = setTimeout(() => setPhase((p) => (p === 'start' ? 'done' : p)), START_MS);
    return () => {
      clearTimeout(t);
    };
  }, [phase]);
  useEffect(() => {
    if (phase === 'start' && notice && !after) setPhase('shown');
    else if (phase === 'shown' && (!notice || after || typed)) setPhase('done');
  }, [phase, notice, after, typed]);
  return phase === 'shown' ? notice : null;
}

/**
 * Above the mic button, pointing at it: Claude saying why it can't hear you, and the one fix.
 * Not a tip (ADR-092): it shows whatever the tips switch says, because the meeting can't work.
 */
export function MicNotice({
  notice,
  onUnmute,
  onTurnOn,
  onClose,
}: {
  notice: Notice;
  onUnmute: () => void;
  onTurnOn: () => void;
  onClose: () => void;
}) {
  const act = () => {
    const does = notice.action?.does;
    if (does === 'unmute') onUnmute();
    else if (does === 'turn-on') onTurnOn();
    else if (does === 'settings') void media.openSettings('microphone');
  };
  return (
    <div className={`mic-notice ${notice.kind}`} role="alert" data-no-drag>
      {/* Claude says it (ADR-092): its mark, not a crossed-out mic. */}
      <span className="mic-notice-icon" aria-hidden="true">
        <OpenO size={22} />
      </span>
      <span className="mic-notice-text">
        <b>{notice.title}</b>
        <span>{notice.detail}</span>
      </span>
      {notice.action && (
        <button type="button" className="mic-notice-fix" onClick={act}>
          {notice.action.label}
          {notice.action.key && <kbd>{notice.action.key}</kbd>}
        </button>
      )}
      <button type="button" className="mic-notice-close" aria-label="Close" onClick={onClose}>
        ×
      </button>
    </div>
  );
}
