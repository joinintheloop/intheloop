/**
 * The time a person agreed, on their own clock. People say "Tuesday at eight"; the host adds an
 * offset it guesses, often from the place the project is about, and the app then showed that
 * moment on the person's clock: "8 PM?", a no, and a booking loop. Every wrong-offset booking in
 * four lab runs was refused (31 of 31). So the date and time are kept and the offset is dropped.
 * Someone booking in another zone sees the time on the confirm card before it's booked.
 */
export function onTheirClock(when: string): string {
  const m = when.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return when;
  const [y, mo, d, h, mi, s] = m.slice(1).map((n) => Number(n ?? 0)) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const local = new Date(y, mo - 1, d, h, mi, s);
  const off = -local.getTimezoneOffset();
  const pad = (n: number) => String(Math.abs(Math.trunc(n))).padStart(2, '0');
  const zone = `${off < 0 ? '-' : '+'}${pad(off / 60)}:${pad(off % 60)}`;
  // From `local`, not the input: a time inside a daylight-saving gap has moved forward.
  const date = `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`;
  const time = `${pad(local.getHours())}:${pad(local.getMinutes())}:${pad(local.getSeconds())}`;
  return `${date}T${time}${zone}`;
}
