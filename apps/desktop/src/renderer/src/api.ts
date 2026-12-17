import type { AdaptApi } from "../../shared/types";
export const api = (window as unknown as { adapt: AdaptApi }).adapt;
export const isMac = api.platform === "darwin";
