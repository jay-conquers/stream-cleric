export {
  chooseHookAddress,
  classifyIp,
  classifyLiteral,
  ipVersion,
  isAmbiguousIp,
  isBlockedHookName,
  isSingleLabel,
  literalAllowed,
  normalizeHost,
} from "../../../src/shared/hook-host.ts";
export type { IpClass, ResolvedAddress } from "../../../src/shared/hook-host.ts";
export { resolveHookHost } from "../../../src/shared/hook-guard.ts";
