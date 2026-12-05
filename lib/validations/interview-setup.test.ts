import { describe, expect, it } from "vitest";
import { startInterviewSchema } from "./interview-setup";
import { onboardingSchema } from "./onboarding";
import { profileUpdateSchema } from "./profile";

const legacy = { company: "Google", role: "Software Engineer", interviewType: "Technical", difficulty: "MEDIUM" };
const modern = { mode: "comprehensive", organizationProfile: "MNC", role: "Software Engineer" };

describe("interview setup contracts", () => {
  it("accepts the existing start request and keeps its custom company validation", () => {
    expect(startInterviewSchema.parse(legacy)).toEqual(legacy);
    expect(startInterviewSchema.safeParse({ ...legacy, company: "Other" }).success).toBe(false);
  });

  it("requires a role and explicit organization on comprehensive requests and accepts zero months", () => {
    expect(startInterviewSchema.parse({ ...modern, role: " Software Engineer ", professionalExperienceMonths: 0 }))
      .toMatchObject({ role: "Software Engineer", organizationProfile: "MNC", professionalExperienceMonths: 0 });
    expect(startInterviewSchema.safeParse({ ...modern, organizationProfile: undefined }).success).toBe(false);
    expect(startInterviewSchema.safeParse({ ...modern, role: "  " }).success).toBe(false);
  });

  it.each([
    { ...legacy, organizationProfile: "STARTUP" },
    { ...legacy, professionalExperienceMonths: 12 },
    { ...modern, company: "Other" },
    { ...modern, difficulty: "MEDIUM" },
    { ...modern, interviewType: "Technical" },
  ])("rejects a mixed request", (payload) => {
    expect(startInterviewSchema.safeParse(payload).success).toBe(false);
  });

  it("supports legacy onboarding and confirmed experience beginning at zero", () => {
    expect(onboardingSchema.safeParse({ targetRole: "Designer", experience: "0-2 Years" }).success).toBe(true);
    expect(onboardingSchema.safeParse({ targetRole: "Designer", professionalExperienceMonths: 0 }).success).toBe(true);
    expect(onboardingSchema.safeParse({ targetRole: "Designer" }).success).toBe(false);
    expect(profileUpdateSchema.safeParse({ professionalExperienceMonths: -1 }).success).toBe(false);
    expect(profileUpdateSchema.parse({ preferredOrganizationProfile: null, professionalExperienceMonths: null }))
      .toEqual({ preferredOrganizationProfile: null, professionalExperienceMonths: null });
  });
});
