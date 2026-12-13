import { createContext, useContext } from "react";
import type { AuthState, ConnectionStatus, Settings } from "../../shared/types";

/**
 * The desk-wide state every screen reads — the saved settings, the Twitch
 * auth state, and the live connection status. App provides it once so
 * screens stop receiving the same trio through long prop hand-offs; a
 * screen may still take them as props (tests render screens directly), and
 * props win when both are present.
 */
export interface DeskState {
  settings: Settings;
  auth: AuthState;
  status: ConnectionStatus;
}

const DeskContext = createContext<DeskState | null>(null);

export const DeskProvider = DeskContext.Provider;

export function useDesk(): DeskState | null {
  return useContext(DeskContext);
}
