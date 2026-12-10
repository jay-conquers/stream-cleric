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

/** channel.hype_train.progress. Alerts only when the level passes the previous record. */
export function noteHypeProgress(
  trains: readonly HypeTrainState[],
  id: string,
  level: number,
  now = Date.now(),
): { trains: HypeTrainState[]; record: StreamEvent | null } {
  const existing = trains.find((item) => item.id === id);
  const train: HypeTrainState = existing
    ? { ...existing, peak: Math.max(existing.peak, level) }
    : { id, previousHigh: null, peak: level, announced: 0 };
  const record = consider(train, now);
  return { trains: remember(trains, train), record };
}
