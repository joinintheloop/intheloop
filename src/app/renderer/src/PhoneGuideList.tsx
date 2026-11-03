/**
 * Settings › Your phone's checklist (ADR-066): the iPhone guide's five steps, each ticked when
 * it's done, each opening the illustrated guide on that step. Once all are done it folds to a line.
 */
import { GUIDE_STEPS } from '../../shared/tips';
import { CheckIcon } from './icons';
import { STEP_NAMES, useGuideProgress } from './PhoneGuide';
import { showPhoneGuide } from './Tips';

export function GuideList() {
  const { done } = useGuideProgress();
  if (!done) return null;
  const count = GUIDE_STEPS.filter((s) => done[s]).length;
  const next = GUIDE_STEPS.find((s) => !done[s]);
  if (count === GUIDE_STEPS.length) {
    return (
      <section className="set-section guide-all" aria-label="Set up your iPhone">
        <p className="set-note">
          <CheckIcon size={13} /> Your iPhone is all set up.{' '}
          <button type="button" className="link" onClick={() => showPhoneGuide('app')}>
            See the guide
          </button>
        </p>
      </section>
    );
  }
  return (
    <section className="set-section guide-list" aria-labelledby="guide-list-title">
      <div className="guide-list-head">
        <h3 id="guide-list-title">Set up your iPhone</h3>
        <span className="guide-list-count">
          {count} of {GUIDE_STEPS.length} done
        </span>
      </div>
      <ol>
        {GUIDE_STEPS.map((s, i) => (
          // The next step to do says "Show me how"; the rest say it on hover.
          <li key={s} className={done[s] ? 'done' : s === next ? 'next' : undefined}>
            <button type="button" className="guide-row" onClick={() => showPhoneGuide(s)}>
              <span className="guide-tick" aria-hidden="true">
                {done[s] ? <CheckIcon size={11} /> : i + 1}
              </span>
              <span className="guide-name">
                {STEP_NAMES[s]}
                {done[s] && <span className="sr-only">, done</span>}
              </span>
              <span className="guide-how" aria-hidden="true">
                {done[s] ? 'See how' : 'Show me how'}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
