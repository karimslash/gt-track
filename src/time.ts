/** أدوات تحويل الوقت بين توقيت الجهاز (محلي) و UTC. */

const partsCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = partsCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    partsCache.set(timeZone, f);
  }
  return f;
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** يحوّل لحظة زمنية إلى مكونات التاريخ في منطقة زمنية معينة. */
export function toZonedParts(ms: number, timeZone: string): ZonedParts {
  const parts = formatter(timeZone).formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
  const hour = get('hour') % 24;
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour,
    minute: get('minute'),
    second: get('second'),
  };
}

/** فرق التوقيت (بالمللي ثانية) لمنطقة زمنية عند لحظة معينة. */
export function zoneOffsetMs(ms: number, timeZone: string): number {
  const p = toZonedParts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - ms;
}

/** يحوّل تاريخ/وقت محلي في منطقة زمنية إلى لحظة UTC. */
export function zonedTimeToUtc(p: ZonedParts, timeZone: string): number {
  const guess = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  let ms = guess - zoneOffsetMs(guess, timeZone);
  // تصحيح مرة ثانية حول تغيير التوقيت الصيفي
  ms = guess - zoneOffsetMs(ms, timeZone);
  return ms;
}

/** بداية اليوم (00:00) بتوقيت منطقة معينة، بالمللي ثانية UTC. */
export function startOfDay(ms: number, timeZone: string): number {
  const p = toZonedParts(ms, timeZone);
  return zonedTimeToUtc({ ...p, hour: 0, minute: 0, second: 0 }, timeZone);
}

/** بداية اليوم التالي. */
export function endOfDay(ms: number, timeZone: string): number {
  const p = toZonedParts(ms, timeZone);
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1, 12, 0, 0));
  return zonedTimeToUtc(
    {
      year: next.getUTCFullYear(),
      month: next.getUTCMonth() + 1,
      day: next.getUTCDate(),
      hour: 0,
      minute: 0,
      second: 0,
    },
    timeZone,
  );
}

/** تاريخ بصيغة YYYY-MM-DD في منطقة زمنية معينة. */
export function isoDate(ms: number, timeZone: string): string {
  const p = toZonedParts(ms, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}
