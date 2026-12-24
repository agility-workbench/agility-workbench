/**
 * The date display pattern of `formatterOptions.format`, split once for everything that reads it:
 * the formatter, the parser that reads the text back, the date editor and the Excel export.
 *
 * Date tokens are read in either case, so `mm` is the MONTH. Minutes are therefore only recognised
 * in a time: an hour token, `:` or `.`, then `mm` — optionally the same separator and `ss`, and an
 * AM/PM marker (`HH:mm`, `HH:mm:ss`, `h:mm A`, `HH.mm`). Outside a time, `h`, `s` and `a` stay
 * literal text, as they always were.
 */
export type DateToken =
  | "YYYY" | "YY" | "MMMM" | "MMM" | "MM" | "M" | "DD" | "D"
  | "HH" | "H" | "hh" | "h" | "minute" | "second" | "A" | "a";

export type DatePatternPart = { token: DateToken } | { text: string };

export interface DatePattern {
  parts: readonly DatePatternPart[];
  hasDate: boolean;
  hasTime: boolean;
}

const TIME = /(HH|H|hh|h)([:.])mm(?:(\2)ss)?(?:(\s?)([Aa])(?![A-Za-z]))?/;
const DATE = /YYYY|yyyy|YY|yy|MMMM|mmmm|MMM|mmm|MM|mm|M|m|DD|dd|D|d/g;

const cache = new Map<string, DatePattern>();

export function parseDatePattern(format: string): DatePattern {
  let pattern = cache.get(format);
  if (!pattern) cache.set(format, (pattern = split(format)));
  return pattern;
}

function split(format: string): DatePattern {
  const parts: DatePatternPart[] = [];
  const text = (value: string | undefined) => {
    if (value) parts.push({ text: value });
  };
  const date = (chunk: string) => {
    let last = 0;
    for (const m of chunk.matchAll(DATE)) {
      text(chunk.slice(last, m.index));
      parts.push({ token: m[0].toUpperCase() as DateToken });
      last = m.index! + m[0].length;
    }
    text(chunk.slice(last));
  };

  const time = TIME.exec(format);
  if (!time) {
    date(format);
  } else {
    const [all, hour, separator, seconds, gap, marker] = time;
    date(format.slice(0, time.index));
    parts.push({ token: hour as DateToken }, { text: separator }, { token: "minute" });
    if (seconds) parts.push({ text: seconds }, { token: "second" });
    if (marker) {
      text(gap);
      parts.push({ token: marker as DateToken });
    }
    date(format.slice(time.index + all.length));
  }
  return {
    parts,
    hasTime: time != null,
    hasDate: parts.some(p => "token" in p && /^[YMD]/.test(p.token)),
  };
}
