import { useEffect, useRef, useState } from 'react';
import { friendlyError } from '../../shared/errors';
import type { WorkItem } from '../../shared/ipc';
import { MenuButton } from './MenuButton';

/**
 * Work leaves the app (ADR-150): a copy of the open piece that opens anywhere, sent through the
 * Mac's own share menu or saved where the person says. Nothing is uploaded. Shown only where the
 * shell can do it.
 */
export function SendCopy({ project, item }: { project: string; item: WorkItem | undefined }) {
  const root = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad?: boolean; keep?: boolean }>();
  const send = window.inloop.sendCopy;
  const path = item?.path;
  // What was said was about the piece that was open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: cleared when the piece changes
  useEffect(() => {
    setSaid(undefined);
  }, [path]);
  // Good news leaves by itself, so it doesn't sit over the page; a problem, or advice, stays.
  const passing = said && !said.bad && !said.keep;
  useEffect(() => {
    if (!passing) return;
    const t = setTimeout(() => setSaid(undefined), 6000);
    return () => clearTimeout(t);
  }, [passing]);
  if (!send || !item) return null;

  const go = async (how: 'share' | 'save') => {
    if (busy) return;
    setBusy(true);
    setSaid(undefined);
    const b = root.current?.getBoundingClientRect();
    const at = b && { x: b.x, y: b.y, width: b.width, height: b.height };
    try {
      const r = await send(project, item.path, how, at);
      const lines = [
        'saved' in r ? `Saved ${r.saved.split('/').pop()}.` : '',
        r.partial ? 'Some of this page loads as it runs, so check the copy first.' : '',
      ].filter(Boolean);
      if (!('cancelled' in r) && lines.length) setSaid({ text: lines.join(' '), keep: r.partial });
    } catch (e) {
      setSaid({ text: friendlyError(e, "Couldn't make a copy. Try again.").line, bad: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="wb-send" ref={root}>
      <MenuButton
        label="Send a copy"
        value={'' as '' | 'share' | 'save'}
        placeholder={busy ? 'Making a copy…' : 'Send a copy'}
        disabled={busy}
        options={[
          { value: 'share', label: 'Send…', hint: 'AirDrop, Mail, Messages' },
          { value: 'save', label: 'Save…', hint: fileKind(item.kind) },
        ]}
        onChange={(how) => how && void go(how)}
      />
      {said && (
        <p className={`wb-said${said.bad ? ' bad' : ''}`} role={said.bad ? 'alert' : 'status'}>
          {said.text}
        </p>
      )}
    </div>
  );
}

/** What they'll get, in a few words. */
function fileKind(kind: WorkItem['kind']): string {
  if (kind === 'sheet') return 'For Numbers or Excel';
  if (kind === 'image') return 'The picture';
  if (kind === 'pdf') return 'The PDF';
  return 'Opens in any browser';
}
