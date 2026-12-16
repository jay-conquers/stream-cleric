/**
 * Decide when a Hype Train level is a new all-time high.
 * Progress can arrive before begin. A repeated progress at the same level alerts once.
 */

import { eventFromHypeRecord, type StreamEvent } from "./stream-event";

export interface HypeTrainState {
  id: string;
  /** Previous record from begin. Null until that event arrives. */
  previousHigh: number | null;
  peak: number;
  /** Highest level already announced as a new record. */
  announced: number;
}

function levelOf(event: StreamEvent): number {
  const level = Number(event.fields?.level);
  return Number.isInteger(level) && level > 0 ? level : event.count;
}

function previousOf(event: StreamEvent): number {
  const high = Number(event.fields?.all_time_high_level);
  return Number.isInteger(high) && high >= 0 ? high : 1;
}

function consider(train: HypeTrainState, now: number): StreamEvent | null {
  if (train.previousHigh == null) return null;
  if (train.peak <= train.previousHigh || train.peak <= train.announced) return null;
  train.announced = train.peak;
  return eventFromHypeRecord(train.id, train.peak, now);
}

function remember(trains: readonly HypeTrainState[], train: HypeTrainState): HypeTrainState[] {
  const next = trains.filter((item) => item.id !== train.id);
  next.push(train);
  return next.slice(-8);
}

/** channel.hype_train.begin. May also be the moment a reordered progress becomes a record. */
export function noteHypeBegin(
  trains: readonly HypeTrainState[],
  event: StreamEvent,
  now = Date.now(),
): { trains: HypeTrainState[]; record: StreamEvent | null } {
  const existing = trains.find((item) => item.id === event.sourceId);
  const train: HypeTrainState = existing
    ? { ...existing, previousHigh: previousOf(event), peak: Math.max(existing.peak, levelOf(event)) }
    : { id: event.sourceId, previousHigh: previousOf(event), peak: levelOf(event), announced: 0 };
  const record = consider(train, now);
  return { trains: remember(trains, train), record };
}

/** The renderer's read of the live train: its level, the all-time high it is chasing, and whether it has passed it. */
export interface HypeTrainView {
  id: string;
  level: number;
  allTimeHigh: number | null;
  record: boolean;
}

export function hypeTrainView(trains: readonly HypeTrainState[], currentId: string | null): HypeTrainView | null {
  const train = currentId ? trains.find((item) => item.id === currentId) : undefined;
  if (!train) return null;
  return {
    id: train.id,
    level: train.peak,
    allTimeHigh: train.previousHigh,
    record: train.previousHigh !== null && train.peak > train.previousHigh,
  };
}

/** channel.hype_train.end. The train is over; forget it so the indicator clears. */
export function noteHypeEnd(trains: readonly HypeTrainState[], id: string): HypeTrainState[] {
  return trains.filter((item) => item.id !== id);
}

/**
 * channel.hype_train.progress. Alerts only when the level passes the previous record.
 * A train joined mid-flight never saw a begin, so a progress payload's own
 * all-time high seeds `previousHigh` while it is still unknown; a begin's
 * value, once known, is not overwritten by progress.
 */
export function noteHypeProgress(
  trains: readonly HypeTrainState[],
  id: string,
  level: number,
  now = Date.now(),
  allTimeHighLevel: number | null = null,
): { trains: HypeTrainState[]; record: StreamEvent | null } {
  const existing = trains.find((item) => item.id === id);
  const seeded = existing && existing.previousHigh == null && allTimeHighLevel != null ? allTimeHighLevel : existing?.previousHigh;
  const train: HypeTrainState = existing
    ? { ...existing, previousHigh: seeded ?? null, peak: Math.max(existing.peak, level) }
    : { id, previousHigh: allTimeHighLevel, peak: level, announced: 0 };
  const record = consider(train, now);
  return { trains: remember(trains, train), record };
}
