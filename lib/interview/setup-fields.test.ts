import { describe, expect, it, vi } from "vitest";
import { startInterviewSchema } from "../validations/interview-setup";
import { interviewSetupDestination } from "./setup-destination";
import { comprehensiveStartRequest, organizationSelection } from "./setup-fields";
import { comprehensiveSetupAvailable } from "./setup-rollout";

describe("candidate interview setup", () => {
  it("submits a strict comprehensive request and preserves zero experience", () => {
    const input = { role: " Backend Engineer  ", organizationProfile: "MNC" as const, experienceMonths: "0", jobDescription: " " };
    expect(startInterviewSchema.parse(comprehensiveStartRequest(input))).toEqual({
      mode: "comprehensive", role: "Backend Engineer", organizationProfile: "MNC", professionalExperienceMonths: 0,
    });
    expect(comprehensiveStartRequest({ ...input, experienceMonths: "", jobDescription: " Build APIs " })).toEqual({
      mode: "comprehensive", role: "Backend Engineer", organizationProfile: "MNC", jobDescription: "Build APIs",
    });
    expect(organizationSelection(undefined)).toBe("");
  });

  it("routes prepared interviews through the mic check and resumes active voice", () => {
    const active = { interviewId: "a", status: "READY", preparationVersion: 1 };
    expect(interviewSetupDestination(active)).toBe("/interviews/check?interview=a");
    expect(interviewSetupDestination({ ...active, voiceStarted: true })).toBe("/interviews/a/live");
    expect(interviewSetupDestination({ ...active, status: "GENERATING" })).toBe("/interviews/new");
    expect(interviewSetupDestination({ interviewId: "b", status: "READY" })).toBe("/interviews/b/live");
  });

  it("exposes the comprehensive form only when the preparation and voice gates are open", () => {
    try {
      vi.stubEnv("ENABLE_COMPREHENSIVE_INTERVIEW_SETUP", "true");
      vi.stubEnv("COMPREHENSIVE_INTERVIEW_QUESTION_BUDGET", "6");
      vi.stubEnv("ENABLE_HYBRID_VOICE_PILOT", "true");
      vi.stubEnv("ENABLE_VOICE_SESSION_CLOCK", "false");
      expect(comprehensiveSetupAvailable()).toBe(false);
      vi.stubEnv("ENABLE_VOICE_SESSION_CLOCK", "true");
      expect(comprehensiveSetupAvailable()).toBe(true);
      vi.stubEnv("COMPREHENSIVE_INTERVIEW_QUESTION_BUDGET", "0");
      expect(comprehensiveSetupAvailable()).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
