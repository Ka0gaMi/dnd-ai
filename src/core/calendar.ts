// In-world time: a plain 12-month, 30-day calendar with a season derived from the month and the
// day's weather rolled from the season table. Real-world dates stay on the event rows.
import type { Db } from '../db/connection.js';
import { getCampaign, logEvent, type RollRecord } from './campaign.js';
import { rechargeDailyItems, rollDailyRechargeDice, type RestRollSource } from './character.js';
import { hashSeed, rollTable } from './tables.js';
import { onDayChange } from './world-hooks.js';

export type Season = 'winter' | 'spring' | 'summer' | 'autumn';
export type TimeOfDay = 'night' | 'dawn' | 'morning' | 'midday' | 'afternoon' | 'dusk' | 'evening';
export type Hemisphere = 'north' | 'south';

export interface Calendar {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  month_names: string[];
  season: Season;
  era_name: string | null;
  season_override: Season | null;
  hemisphere: Hemisphere;
  weather_override?: { text: string; year: number; month: number; day: number } | null;
  set?: boolean; // written only by setCalendar
}

export interface NowState {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  month_name: string;
  date_text: string;
  time_of_day: TimeOfDay;
  season: Season;
  weather: string;
}

export const DAYS_PER_MONTH = 30;
export const MONTHS_PER_YEAR = 12;

/** Fantasy-neutral month names, tied to no published setting. */
export const MONTH_NAMES = [
  'Deepfrost',
  'Thawmoon',
  'Seedtide',
  'Bloomrise',
  'Greenhold',
  'Highsun',
  'Sunwane',
  'Goldfield',
  'Harvestmoon',
  'Leaffall',
  'Mistwane',
  'Longnight',
];

export const DEFAULT_CALENDAR: Calendar = {
  year: 1,
  month: 1,
  day: 1,
  hour: 8,
  minute: 0,
  month_names: MONTH_NAMES,
  season: 'winter',
  era_name: null,
  season_override: null,
  hemisphere: 'north',
};

const OPPOSITE_SEASON: Record<Season, Season> = {
  winter: 'summer',
  summer: 'winter',
  spring: 'autumn',
  autumn: 'spring',
};

/** Northern hemisphere by default; a southern one flips the month->season mapping. */
export function seasonOf(month: number, hemisphere: Hemisphere = 'north'): Season {
  const north: Season = month === 12 || month <= 2 ? 'winter' : month <= 5 ? 'spring' : month <= 8 ? 'summer' : 'autumn';
  return hemisphere === 'south' ? OPPOSITE_SEASON[north] : north;
}

/** A calendar's season is its override if one is set, else derived from the month and hemisphere. */
export function resolveSeason(cal: Pick<Calendar, 'month' | 'season_override' | 'hemisphere'>): Season {
  return cal.season_override ?? seasonOf(cal.month, cal.hemisphere);
}

export function timeOfDay(hour: number): TimeOfDay {
  if (hour < 5) return 'night';
  if (hour < 7) return 'dawn';
  if (hour < 11) return 'morning';
  if (hour < 13) return 'midday';
  if (hour < 17) return 'afternoon';
  if (hour < 19) return 'dusk';
  if (hour < 22) return 'evening';
  return 'night';
}

/** The DM's override holds for the day it was set on, else the same day always rolls the same weather. */
export function weatherFor(campaignId: number, cal: Calendar): string {
  const o = cal.weather_override;
  if (o && o.year === cal.year && o.month === cal.month && o.day === cal.day) return o.text;
  return rollTable('weather', {
    key: cal.season,
    seed: hashSeed('weather', campaignId, cal.year, cal.month, cal.day),
  }).result;
}

function monthName(cal: Calendar): string {
  return cal.month_names[cal.month - 1] ?? `month ${cal.month}`;
}

const pad = (n: number): string => String(n).padStart(2, '0');

export function dateText(cal: Calendar): string {
  const era = cal.era_name ? ` (${cal.era_name})` : '';
  return `${cal.day} ${monthName(cal)}, year ${cal.year}${era}, ${pad(cal.hour)}:${pad(cal.minute)}`;
}

export function getCalendar(db: Db, campaignId: number): Calendar {
  const campaign = getCampaign(db, campaignId);
  let stored: Partial<Calendar> = {};
  if (campaign.calendar_json) {
    try {
      stored = JSON.parse(campaign.calendar_json) as Partial<Calendar>;
    } catch {
      stored = {};
    }
  }
  const cal = { ...DEFAULT_CALENDAR, ...stored };
  return { ...cal, season: resolveSeason(cal) };
}

/** True once the DM has run set_calendar; older campaigns are recognised by the time event it logged. */
export function isCalendarSet(db: Db, campaignId: number): boolean {
  if (getCalendar(db, campaignId).set === true) return true;
  const row = db
    .prepare("SELECT 1 FROM event WHERE campaign_id = ? AND kind = 'time' AND text LIKE 'The calendar is set to %' LIMIT 1")
    .get(campaignId);
  return row !== undefined;
}

function stateOf(campaignId: number, cal: Calendar): NowState {
  return {
    year: cal.year,
    month: cal.month,
    day: cal.day,
    hour: cal.hour,
    minute: cal.minute,
    month_name: monthName(cal),
    date_text: dateText(cal),
    time_of_day: timeOfDay(cal.hour),
    season: cal.season,
    weather: weatherFor(campaignId, cal),
  };
}

export function nowState(db: Db, campaignId: number): NowState {
  return stateOf(campaignId, getCalendar(db, campaignId));
}

/** Projects a time delta onto the current calendar without writing to the database. */
export function projectTime(
  db: Db,
  campaignId: number,
  delta: { minutes?: number; hours?: number; days?: number } = {},
): { before: NowState; after: NowState; cal: Calendar; moved: boolean } {
  const current = getCalendar(db, campaignId);
  const before = stateOf(campaignId, current);
  const cal = addTime(current, delta);
  const moved = (delta.minutes ?? 0) + (delta.hours ?? 0) + (delta.days ?? 0) !== 0;
  return { before, after: stateOf(campaignId, cal), cal, moved };
}

/** Feeds pre-rolled recharge totals into rechargeDailyItems without calling the player source again. */
function queueRollSource(totals: number[]): RestRollSource {
  let index = 0;
  return () => ({ total: totals[index++]! }) as RollRecord;
}

/** Adds the minutes, hours and days, rolling over into months and years. */
function addTime(cal: Calendar, delta: { minutes?: number; hours?: number; days?: number }): Calendar {
  const minutes =
    cal.minute + (delta.minutes ?? 0) + (delta.hours ?? 0) * 60 + (delta.days ?? 0) * 24 * 60 + cal.hour * 60;
  const days = cal.day - 1 + Math.floor(minutes / (24 * 60));
  const months = cal.month - 1 + Math.floor(days / DAYS_PER_MONTH);
  const month = (months % MONTHS_PER_YEAR) + 1;
  return {
    ...cal,
    year: cal.year + Math.floor(months / MONTHS_PER_YEAR),
    month,
    day: (days % DAYS_PER_MONTH) + 1,
    hour: Math.floor(minutes / 60) % 24,
    minute: minutes % 60,
    season: resolveSeason({ month, season_override: cal.season_override, hemisphere: cal.hemisphere }),
  };
}

export interface TimeChange extends NowState {
  changed: { date: boolean; time_of_day: boolean; season: boolean; weather: boolean };
  recharged?: string[];
}

/**
 * Moves the campaign clock, stores the calendar, rolls the new day's weather and logs a time event.
 * A delta of nothing is a read: it changes and logs nothing.
 */
export function advanceTime(
  db: Db,
  campaignId: number,
  delta: { minutes?: number; hours?: number; days?: number } = {},
  rollSource?: RestRollSource,
): TimeChange {
  const { before, after, cal, moved } = projectTime(db, campaignId, delta);
  const changed = {
    date: after.day !== before.day || after.month !== before.month || after.year !== before.year,
    time_of_day: after.time_of_day !== before.time_of_day,
    season: after.season !== before.season,
    weather: after.weather !== before.weather,
  };
  let recharged: string[] = [];
  if (moved) {
    const preRolled = rollSource ? rollDailyRechargeDice(db, campaignId, before, after, rollSource) : undefined;
    db.transaction(() => {
      db.prepare('UPDATE campaign SET calendar_json = ? WHERE id = ?').run(JSON.stringify(cal), campaignId);
      logEvent(db, {
        campaign_id: campaignId,
        kind: 'time',
        text: `Time passes: it is now ${after.time_of_day} on ${after.date_text} (${after.season}, ${after.weather}).`,
        payload: { calendar: cal, weather: after.weather, changed },
      });
      // A wand that recharges at dawn fills up the moment the clock passes it.
      recharged = rechargeDailyItems(db, campaignId, before, after, preRolled ? queueRollSource(preRolled) : undefined);
      if (changed.date) onDayChange(db, campaignId);
    })();
  }
  return { ...after, changed, ...(recharged.length ? { recharged } : {}) };
}

/** Sets today's weather to the DM's text; it lapses when the in-world day changes. */
export function setWeather(db: Db, campaignId: number, text: string): NowState {
  const weather = text.trim();
  if (!weather) throw new Error('weather must not be empty. Pass a short description such as "a driving thunderstorm".');
  const cal = getCalendar(db, campaignId);
  cal.weather_override = { text: weather, year: cal.year, month: cal.month, day: cal.day };
  db.prepare('UPDATE campaign SET calendar_json = ? WHERE id = ?').run(JSON.stringify(cal), campaignId);
  const after = nowState(db, campaignId);
  logEvent(db, {
    campaign_id: campaignId,
    kind: 'time',
    text: `The weather turns: ${weather}.`,
    payload: { calendar: cal, weather },
  });
  return after;
}

export interface SetCalendarInput {
  year?: number;
  month?: number;
  day?: number;
  hour?: number;
  minute?: number;
  month_names?: string[];
  era_name?: string;
  season_override?: Season | null;
  hemisphere?: Hemisphere;
}

export interface CalendarSet extends NowState {
  era_name: string | null;
  recharged?: string[];
}

/**
 * Sets the campaign clock to an exact date, keeping any field the caller omits. Recomputes the
 * season (an override wins until cleared), rolls the new date's weather and logs a time event.
 */
export function setCalendar(
  db: Db,
  campaignId: number,
  input: SetCalendarInput,
  rollSource?: RestRollSource,
): CalendarSet {
  const hadCalendar = Boolean(getCampaign(db, campaignId).calendar_json);
  const before = getCalendar(db, campaignId);
  const beforeNow = hadCalendar ? stateOf(campaignId, before) : null;
  const month = input.month ?? before.month;
  if (!Number.isInteger(month) || month < 1 || month > MONTHS_PER_YEAR) {
    throw new Error(`month must be between 1 and ${MONTHS_PER_YEAR}.`);
  }
  const day = input.day ?? before.day;
  if (!Number.isInteger(day) || day < 1 || day > DAYS_PER_MONTH) {
    throw new Error(`day must be between 1 and ${DAYS_PER_MONTH}.`);
  }
  const hour = input.hour ?? before.hour;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new Error('hour must be between 0 and 23.');
  }
  const cal: Calendar = {
    year: input.year ?? before.year,
    month,
    day,
    hour,
    minute: input.minute ?? before.minute,
    month_names: input.month_names ?? before.month_names,
    season: 'winter',
    era_name: input.era_name ?? before.era_name,
    season_override: input.season_override !== undefined ? input.season_override : before.season_override,
    hemisphere: input.hemisphere ?? before.hemisphere,
    set: true,
  };
  cal.season = resolveSeason(cal);
  const after = stateOf(campaignId, cal);
  const preRolled =
    beforeNow && rollSource ? rollDailyRechargeDice(db, campaignId, beforeNow, after, rollSource) : undefined;
  let recharged: string[] = [];
  db.transaction(() => {
    db.prepare('UPDATE campaign SET calendar_json = ? WHERE id = ?').run(JSON.stringify(cal), campaignId);
    logEvent(db, {
      campaign_id: campaignId,
      kind: 'time',
      text: `The calendar is set to ${cal.day} ${monthName(cal)}, ${cal.year} (${after.season}, ${after.time_of_day}).`,
      payload: { calendar: cal },
    });
    // Moving an initialized clock forward across dawn or dusk recharges daily items just like advanceTime.
    if (beforeNow) {
      recharged = rechargeDailyItems(
        db,
        campaignId,
        beforeNow,
        after,
        preRolled ? queueRollSource(preRolled) : undefined,
      );
    }
  })();
  return { ...after, era_name: cal.era_name, ...(recharged.length ? { recharged } : {}) };
}
