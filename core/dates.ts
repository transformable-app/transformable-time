import { Temporal } from '@js-temporal/polyfill';
import type { Settings } from './types.js';
export function localDate(instant: string, zone: string) {
  return Temporal.Instant.from(instant).toZonedDateTimeISO(zone).toPlainDate().toString();
}
export function windowStart(now: string, zone: string, months = 3) {
  return Temporal.Instant.from(now)
    .toZonedDateTimeISO(zone)
    .subtract({ months })
    .startOfDay()
    .toInstant()
    .toString();
}
export function dayStart(date: string, zone: string) {
  return Temporal.PlainDate.from(date)
    .toZonedDateTime({ timeZone: zone, plainTime: '00:00' })
    .toInstant()
    .toString();
}
export function latestOccurrence(now: string, settings: Settings) {
  if (!settings.schedule.enabled || !settings.schedule.weekdays.length) return null;
  const zoned = Temporal.Instant.from(now).toZonedDateTimeISO(settings.timezone);
  for (let d = 0; d < 8; d++) {
    const date = zoned.toPlainDate().subtract({ days: d });
    if (!settings.schedule.weekdays.includes(date.dayOfWeek)) continue;
    const due = date.toZonedDateTime({
      timeZone: settings.timezone,
      plainTime: Temporal.PlainTime.from({
        hour: settings.schedule.hour,
        minute: settings.schedule.minute,
      }),
    });
    if (Temporal.ZonedDateTime.compare(due, zoned) <= 0)
      return {
        key: `${settings.timezone}:${date}:${settings.schedule.hour}:${settings.schedule.minute}`,
        instant: due.toInstant().toString(),
      };
  }
  return null;
}
