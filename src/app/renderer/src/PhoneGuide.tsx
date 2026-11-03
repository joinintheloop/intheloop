/**
 * Set up In the Loop on your iPhone (ADR-066): five steps, each with a drawn phone, opened from any
 * "Show me how" and listed in Settings › Your phone. A step ticks itself off when the app sees it
 * happen (paired, a first share-sheet save, a first meeting on the phone); the two it can't see
 * (having the app, the share sheet's order) can be ticked by hand. Where you were is remembered.
 * The references: Apple's Tips, Things' onboarding cards, Pinterest's and Raindrop's share-sheet
 * guides.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import {
  appLink,
  GUIDE_STEPS,
  type GuideStep,
  type GuideStore,
  guideDone,
  guideStart,
  type PhoneFacts,
  readGuide,
  writeGuide,
} from '../../shared/tips';
import { OpenO } from './brand';
import { CheckIcon } from './icons';
import { PhoneArt } from './PhoneArt';
import { Sheet, SheetActions } from './Sheet';
import { useGuideRequests, usePhoneFacts } from './Tips';

/** The share-sheet steps, as Apple's own guide words them (iOS 18 and 26); ADR-066 cites it. */
export const SHARE_SHEET_STEPS = [
  'On your iPhone, tap Share in Safari or Photos.',
  'Swipe the row of apps to the end and tap More.',
  'Tap Edit, then the green + beside In the Loop.',
  'Drag it to the top of Favorites, then tap Done.',
];

/** Each step's one name, in the guide and in Settings' list. */
export const STEP_NAMES: Record<GuideStep, string> = {
  app: 'Get the app',
  pair: 'Pair with this Mac',
  sheet: 'Put it in your share sheet',
  try: 'Share a photo',
  meet: 'Take a meeting on your phone',
};

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// One copy for every view of the guide (the sheet and Settings' list), kept in localStorage.
const listeners = new Set<() => void>();
let cached: GuideStore | null = null;
const current = (): GuideStore => {
  if (!cached) {
    const s = storage();
    cached = s ? readGuide(s) : { ticked: [] };
  }
  return cached;
};
const changeGuide = (f: (g: GuideStore) => GuideStore) => {
  const next = f(current());
  if (next === cached) return;
  cached = next;
  const s = storage();
  if (s) writeGuide(s, next);
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** The guide's remembered place and hand ticks. */
function useGuideStore(): [GuideStore, (f: (g: GuideStore) => GuideStore) => void] {
  return [useSyncExternalStore(subscribe, current, current), changeGuide];
}

/** Which steps are done, as Settings › Your phone lists them. */
export function useGuideProgress(): {
  facts: PhoneFacts | null;
  done: Record<GuideStep, boolean> | null;
} {
  const facts = usePhoneFacts();
  const [g] = useGuideStore();
  return { facts, done: facts ? guideDone(facts, g) : null };
}

function StepBody({
  step,
  facts,
  done,
  onPair,
  onTick,
}: {
  step: GuideStep;
  facts: PhoneFacts;
  done: boolean;
  onPair?: (() => void) | undefined;
  onTick: () => void;
}) {
  const link = appLink();
  switch (step) {
    case 'app':
      return (
        <>
          <p className="pg-line">
            {link
              ? 'It makes your phone a remote for this Mac: save ideas from anywhere, answer Claude, and take meetings on the go.'
              : 'If you have In the Loop on your iPhone, open it. It makes your phone a remote for this Mac: save ideas from anywhere, answer Claude, and take meetings on the go.'}
          </p>
          <div className="pg-do">
            {link && (
              <a className="join small pg-get" href={link.href} target="_blank" rel="noreferrer">
                {link.where === 'TestFlight' ? 'Get it on TestFlight' : 'Get it on the App Store'}
              </a>
            )}
            {!done && (
              <button type="button" className="quiet small" onClick={onTick}>
                I have it
              </button>
            )}
          </div>
        </>
      );
    case 'pair':
      return (
        <>
          <p className="pg-line">
            {facts.paired
              ? 'Paired. Your phone reaches this Mac on your Wi-Fi, and away from home too if you turn on Connect in Settings › Your phone.'
              : 'On this Mac, open Settings › Your phone and click Pair a phone. On your iPhone, tap Pair with your Mac and point the camera at the code.'}
          </p>
          {!facts.paired && onPair && (
            <div className="pg-do">
              <button type="button" className="join small" onClick={onPair}>
                Show the code
              </button>
            </div>
          )}
        </>
      );
    case 'sheet':
      return (
        <>
          <p className="pg-line">
            Then anything you find in Safari, Photos or any app is two taps from a moodboard.
          </p>
          <ol className="pg-substeps">
            {SHARE_SHEET_STEPS.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          {!done && (
            <div className="pg-do">
              <button type="button" className="quiet small" onClick={onTick}>
                I’ve done this
              </button>
            </div>
          )}
        </>
      );
    case 'try':
      return (
        <p className="pg-line">
          {facts.shared
            ? 'Your first save came in. Claude sorted it onto a moodboard, and looks at it before it makes anything.'
            : 'Open a photo or a page you like, tap Share, then In the Loop. Pick a loop, or let Claude sort it. It shows up on your moodboards here, and Claude looks at it before it makes anything.'}
        </p>
      );
    case 'meet':
      return (
        <p className="pg-line">
          {facts.phoneMet
            ? 'Done. Any meeting can be on your phone: tap Meet now when one is ready.'
            : 'When a meeting is ready, tap Meet now on your iPhone. Claude talks with you like a call, and it keeps going when you lock the phone. Your Mac does the work.'}
        </p>
      );
  }
}

/**
 * The guide, as a sheet: the drawn phone on a pine field at the left, the five steps at the right
 * with the open one's words and what to do, Back and Next at the foot.
 */
export function PhoneGuide({
  step: asked,
  onClose,
  onPair,
}: {
  step?: GuideStep | undefined;
  onClose: () => void;
  /** Shows the pairing code (Settings › Your phone); none where Settings can't open. */
  onPair?: (() => void) | undefined;
}) {
  const facts = usePhoneFacts();
  const [g, setG] = useGuideStore();
  const [step, setStep] = useState<GuideStep | null>(null);
  // Where it opens is decided once, when the phone's state has loaded.
  useEffect(() => {
    if (facts && !step) setStep(guideStart(facts, g, asked));
  }, [facts, step, g, asked]);
  useEffect(() => {
    if (step) setG((x) => (x.at === step ? x : { ...x, at: step }));
  }, [step, setG]);

  const at = step ?? 'app';
  const i = GUIDE_STEPS.indexOf(at);
  const done = facts ? guideDone(facts, g) : null;
  const count = done ? GUIDE_STEPS.filter((s) => done[s]).length : 0;
  const tick = (s: GuideStep) =>
    setG((x) => (x.ticked.includes(s) ? x : { ...x, ticked: [...x.ticked, s] }));

  return (
    <Sheet
      title="Set up your iPhone"
      className="phone-guide"
      eyebrow={
        <>
          <OpenO size={16} tone="mono" /> In the Loop on your iPhone
        </>
      }
      onClose={onClose}
    >
      <div className="pg">
        <div className="pg-stage" aria-hidden="true">
          <div className="pg-art" key={at}>
            <PhoneArt step={at} />
          </div>
          <p className="pg-count">
            {count} of {GUIDE_STEPS.length} done
          </p>
        </div>
        <ol className="pg-steps" aria-label="Steps">
          {GUIDE_STEPS.map((s, n) => {
            const open = s === at;
            const ok = done?.[s];
            return (
              <li key={s} className={`pg-step${open ? ' open' : ''}${ok ? ' done' : ''}`}>
                <button
                  type="button"
                  className="pg-step-head"
                  aria-expanded={open}
                  aria-current={open ? 'step' : undefined}
                  onClick={() => setStep(s)}
                >
                  <span className="pg-num" aria-hidden="true">
                    {ok ? <CheckIcon size={12} /> : n + 1}
                  </span>
                  <span className="pg-step-title">{STEP_NAMES[s]}</span>
                  {ok && <span className="sr-only">, done</span>}
                </button>
                {open && facts && (
                  <div className="pg-step-body">
                    <StepBody
                      step={s}
                      facts={facts}
                      done={Boolean(ok)}
                      onPair={onPair}
                      onTick={() => tick(s)}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
      <SheetActions>
        {i > 0 && (
          <button type="button" className="quiet" onClick={() => setStep(GUIDE_STEPS[i - 1]!)}>
            Back
          </button>
        )}
        {i < GUIDE_STEPS.length - 1 ? (
          <button type="button" className="join" onClick={() => setStep(GUIDE_STEPS[i + 1]!)}>
            Next
          </button>
        ) : (
          <button type="button" className="join" onClick={onClose}>
            Done
          </button>
        )}
      </SheetActions>
    </Sheet>
  );
}

/**
 * The guide for the whole window: any "Show me how" opens it (`showPhoneGuide`). Pairing goes to
 * Settings › Your phone when the screen allows it.
 */
export function PhoneGuideHost({ onPair }: { onPair?: (() => void) | undefined }) {
  const [open, setOpen] = useState<{ step?: GuideStep | undefined } | null>(null);
  const request = useCallback((step: GuideStep | undefined) => setOpen({ step }), []);
  useGuideRequests(request);
  const close = useCallback(() => setOpen(null), []);
  if (!open) return null;
  return (
    <PhoneGuide
      step={open.step}
      onClose={close}
      onPair={
        onPair &&
        (() => {
          setOpen(null);
          onPair();
        })
      }
    />
  );
}
