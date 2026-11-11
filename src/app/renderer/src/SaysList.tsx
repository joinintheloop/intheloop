import { useEffect, useState } from 'react';
import type { InLoopApi, SaidLike } from '../../shared/ipc';
import { cleanError } from './Loading';

const api = (): InLoopApi => window.inloop;

/**
 * How Claude says things (ADR-111): the words the person corrected, each with Hear and Remove,
 * and a row to add one. Only the sound changes; the word stays written as it is. The same list
 * a meeting adds to when they say "it's pronounced…".
 */
export function SaysList() {
  const says = api().says;
  const [list, setList] = useState<SaidLike[] | null>(null);
  const [word, setWord] = useState('');
  const [like, setLike] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!says) return;
    let alive = true;
    says.list().then(
      (l) => alive && setList(l),
      () => alive && setList([]),
    );
    return () => {
      alive = false;
    };
  }, [says]);
  if (!says) return null;
  const run = async (what: () => Promise<SaidLike[] | undefined>) => {
    setBusy(true);
    setNote('');
    try {
      const l = await what();
      if (l) setList(l);
      return true;
    } catch (e) {
      setNote(cleanError(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const ready = Boolean(word.trim() && like.trim());
  const save = async () => {
    if (!ready) return;
    if (await run(() => says.set(word, like))) {
      setWord('');
      setLike('');
    }
  };
  const hear = (w: string, l?: string) =>
    run(async () => {
      await says.hear(w, l);
      return undefined;
    });
  return (
    <div className="mem-group says">
      <h4>How Claude says things</h4>
      <p className="set-note">
        If Claude says a name or word wrong, write how it sounds. Only the voice changes; it stays
        spelled the same. In a meeting, just say “it’s pronounced…”.
      </p>
      <ul className="mem-list">
        {(list ?? []).map((s) => (
          <li key={s.word} className="mem-row">
            <span className="mem-text">
              <b>{s.word}</b> sounds like “{s.like}”
            </span>
            <span className="mem-from" />
            <span className="mem-actions">
              <button
                type="button"
                className="link"
                disabled={busy}
                aria-label={`Hear ${s.word}`}
                onClick={() => void hear(s.word)}
              >
                Hear it
              </button>
              <button
                type="button"
                className="link"
                disabled={busy}
                aria-label={`Remove how ${s.word} is said`}
                onClick={() => void run(() => says.remove(s.word))}
              >
                Remove
              </button>
            </span>
          </li>
        ))}
        <li className="mem-row editing says-add">
          <span className="says-fields">
            <input
              value={word}
              maxLength={60}
              placeholder="Word or name"
              aria-label="Word or name, as it’s written"
              onChange={(e) => setWord(e.target.value)}
            />
            <input
              value={like}
              maxLength={80}
              placeholder="Sounds like (Julie-Ann)"
              aria-label="How it sounds"
              onChange={(e) => setLike(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void save();
              }}
            />
          </span>
          <span className="mem-actions">
            <button
              type="button"
              className="quiet small"
              disabled={busy || !ready}
              onClick={() => void hear(word, like)}
            >
              Hear it
            </button>
            <button
              type="button"
              className="join small"
              disabled={busy || !ready}
              onClick={() => void save()}
            >
              Save
            </button>
          </span>
        </li>
      </ul>
      {note && (
        <p className="set-note warn" role="alert">
          {note}
        </p>
      )}
    </div>
  );
}
