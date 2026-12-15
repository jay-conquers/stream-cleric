/**
 * What Settings may know about the Rumble connection. The API URL itself is
 * a secret and never crosses to the renderer — only whether one is saved.
 * Live state travels separately, on ConnectionStatus.
 */
export interface RumbleDeskState {
  apiUrlSet: boolean;
}

export const EMPTY_RUMBLE_DESK: RumbleDeskState = { apiUrlSet: false };
