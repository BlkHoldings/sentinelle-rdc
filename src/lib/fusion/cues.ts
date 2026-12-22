/* Cue-phrase matching on whole words.

   Cues used to be tested with `text.includes(cue)`. On real press copy
   that is badly wrong: "viol" fires on "violence" and "violation", "nie"
   (a denial) on "dernier", "leo" (Swahili "today") on "leopards". So a
   cue must match whole words.

   Each word may carry a common French/English inflection, so one cue
   still covers "engin explosif" and "engins explosifs". Prefix a cue with
   `=` to match it exactly, where an inflected form means something else
   ("viol" / "viole le cessez-le-feu"). */

const cache = new Map<string, { head: string; re: RegExp }>();

function compile(cue: string): { head: string; re: RegExp } {
  let hit = cache.get(cue);
  if (!hit) {
    const exact = cue[0] === '=';
    const words = (exact ? cue.slice(1) : cue).split(' ');
    const re = new RegExp(`(?:^| )${words.map((w) => (exact || w.length < 4 ? w : `${w}(?:e|s|es|x|nt)?`)).join(' ')}(?= |$)`);
    hit = { head: words[0], re };
    cache.set(cue, hit);
  }
  return hit;
}

/** `folded` must already have been through foldKey(). */
export function hasCue(folded: string, cue: string): boolean {
  const { head, re } = compile(cue);
  // Most cues are absent; a substring test rules them out cheaply.
  return folded.includes(head) && re.test(folded);
}

export const findCue = (folded: string, cues: string[]): string | undefined =>
  cues.find((c) => hasCue(folded, c))?.replace(/^=/, '');
