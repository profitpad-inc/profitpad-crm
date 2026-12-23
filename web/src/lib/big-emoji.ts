// How many emojis a text is, when it is one to three of them and nothing else:
// those are drawn big, without a bubble, as in Messages. Otherwise 0.
const EMOJI = /^(?:\p{Emoji_Presentation}|\p{Emoji}\uFE0F|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)/u;
// a run of emojis within words, for splitting a text at them
export const EMOJI_RUN = /((?:\p{Emoji_Presentation}|\p{Emoji}\uFE0F)[\p{Emoji_Presentation}\p{Emoji_Modifier}\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0F\u200D\u20E3\u{E0020}-\u{E007F}]*)/u;
let split: Intl.Segmenter | null | undefined;

export function bigEmoji(text: string): 0 | 1 | 2 | 3 {
  const t = text.replace(/ /g, '');
  // the longest emojis (a family, a flag of a region) are a dozen or so units
  if (!t || t.length > 60) return 0;
  split ??= typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  if (!split) return 0;
  let n = 0;
  for (const { segment } of split.segment(t)) {
    if (++n > 3 || !EMOJI.test(segment)) return 0;
  }
  return n as 1 | 2 | 3;
}
