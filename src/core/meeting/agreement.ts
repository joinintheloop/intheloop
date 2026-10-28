/**
 * Cheap, explainable guards on what counts as the person agreeing. They exist because evals
 * caught the host citing "I'm honestly not sure about the plan yet" as an OK and filing "Yes,
 * that's exactly it." as feedback. They are heuristics, so records keep the quoted line for audit.
 */

const normalize = (t: string) => t.toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"');

/** Negative words that don't mean "no" in context. Removed before looking for hesitation. */
const POSITIVE_IDIOMS =
  /\b(no (changes|problem|worries|notes|complaints)( needed)?|not a problem|nothing to change)\b/g;

const HESITATION =
  /\b(not|no|nope|never|don't|do not|doesn't|can't|cannot|won't|isn't|aren't|wouldn't|shouldn't|unsure|maybe|perhaps|later|hmm|wait|hold on|let me think|think about it|sleep on it|check my calendar|get back to you)\b/;
const AGREEMENT =
  /\b(yes|yeah|yep|yup|sure|sounds (good|great|right)|works|exactly|perfect|great|ok|okay|agreed|deal|let's do it|that's (it|right|perfect)|go for it|fine|love it)\b/;

/**
 * True when the line agrees: some clause affirms, and no clause hesitates or negates.
 * "Yes, I can't attend then." and "That is not okay." are not agreement; "Yes, no changes
 * needed." is.
 */
export function readsAsAgreement(text: string): boolean {
  const clauses = normalize(text)
    .replace(POSITIVE_IDIOMS, ' fine ')
    .split(/[.;,!?]|\bbut\b|\bthough\b/)
    .map((c) => c.trim())
    .filter(Boolean);
  if (clauses.some((c) => HESITATION.test(c))) return false;
  return clauses.some((c) => AGREEMENT.test(c));
}

const AGREEMENT_PHRASES = [
  "that's exactly it",
  "that's perfect",
  "that's right",
  "that's it",
  'exactly right',
  'sounds good',
  'sounds great',
  'works for me',
  'love it',
  'yes',
  'yeah',
  'yep',
  'yup',
  'okay',
  'ok',
  'sure',
  'exactly',
  'perfect',
  'great',
  'agreed',
];

/** True when the text is nothing but agreement ("Yes, exactly.", "Yes, that's perfect!"). */
export function isBareAgreement(text: string): boolean {
  let rest = ` ${normalize(text).replace(/[^a-z' ]/g, ' ')} `;
  for (const p of AGREEMENT_PHRASES)
    rest = rest.replaceAll(` ${p} `, ' ').replaceAll(` ${p} `, ' ');
  return rest.trim() === '' && normalize(text).trim() !== '';
}
