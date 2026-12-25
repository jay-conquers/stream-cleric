/**
 * Public surface of the bot's saved config and its command engine.
 * The pieces live in config.ts and engine.ts; this file keeps the import path stable.
 */
export {
  BOT_SCOPES,
  COMMAND_CAP,
  DEFAULT_PORTAL_PORT,
  PORTAL_SCOPES,
  commandName,
  defaultAccounts,
  defaultBotFile,
  defaultFilters,
  defaultShoutout,
  normalizeBotFile,
  normalizeCommand,
  normalizeFilters,
  normalizeRegulars,
  normalizeShoutout,
  normalizeTimer,
  portalBase,
  timerMessagesFrom,
  validateBotServerUrl,
} from "./config.ts";
export type {
  BotAccountMode,
  BotAccounts,
  BotCommand,
  BotDecision,
  BotFile,
  BotFilters,
  BotTimer,
  ChannelFacts,
  ChatHook,
  ChatLine,
  FilterAction,
  FilterWord,
  HelixLookup,
  ModLogEntry,
  ModResult,
  ModTarget,
  PlatformTarget,
  Quote,
  ShoutoutSettings,
  ThanksSettings,
  TimerMode,
  TimerPhase,
  UserLevel,
} from "./config.ts";
export {
  BUILT_IN_ELIGIBILITY,
  BUILT_IN_GROUPS,
  activePhase,
  advanceTimer,
  builtInCanonical,
  builtInEligibility,
  countTimerLine,
  decideChat,
  dueTimers,
  elevationLeak,
  emptyMemory,
  levelAllows,
  moderates,
  timerIsDue,
  timerMessage,
  withRegularRole,
} from "./engine.ts";
export type { BuiltInEligibility, CommandReport, CommandReporter, DecideExtra, RuntimeMemory } from "./engine.ts";
export type { BotChangeArea, BotChangeEntry, BotChangeOp, BotChangeVia } from "./change-log.ts";
export { expandTemplate } from "./template.ts";
export { defaultThanks, THANK_KINDS, type ThankKind } from "./thanks.ts";
