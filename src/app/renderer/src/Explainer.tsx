import { EXPLAINER_DECK, EXPLAINER_HEADLINE } from '../../../core/meeting/explainer';
import { loopSvg } from '../../shared/loop-graphic';
import { Wordmark } from './brand';

// Static markup from our own code, drawn once.
const LOOP = { __html: loopSvg('stage-loop') };

/**
 * How In the Loop works (#35): the slide the host puts on stage when someone asks. The headline
 * on the left, the loop on the right; stacked when the stage is narrow.
 */
export function Explainer() {
  return (
    <section className="explainer" aria-label="How In the Loop works">
      <div className="ex-in">
        <div className="ex-copy">
          <div className="ex-brand">
            <Wordmark />
          </div>
          <h2 className="ex-headline">{EXPLAINER_HEADLINE}</h2>
          <p className="ex-deck">{EXPLAINER_DECK}</p>
        </div>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: built-in SVG, no outside input */}
        <div className="ex-loop" dangerouslySetInnerHTML={LOOP} />
      </div>
    </section>
  );
}
