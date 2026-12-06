import { ROUTES, routeTo } from "../utils/constants";

export type ActiveSetup = {
  interviewId: string;
  status: string;
  preparationVersion?: number;
  voiceStarted?: boolean;
};

export function interviewSetupDestination(active: ActiveSetup) {
  if (active.preparationVersion != null) {
    if (active.status === "GENERATING") return ROUTES.newInterview;
    if (active.status === "READY" && !active.voiceStarted) return routeTo.interviewCheck(active.interviewId);
  }
  return routeTo.liveInterview(active.interviewId);
}
