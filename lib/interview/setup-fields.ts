import type { OrganizationProfile } from "./strategy";
import type { StartInterviewInput } from "../validations/interview-setup";
import { ORGANIZATIONS, organizationLabel as reportOrganizationLabel, parseOrganizationProfile } from "./results-cohort";

const focus: Record<OrganizationProfile, string> = {
  STARTUP: "Practical engineering, ownership and delivery.",
  MID_SCALE: "Practical engineering, algorithms and reliability as systems grow.",
  MNC: "Algorithms, fundamentals and system design at scale.",
};
export const organizationOptions = ORGANIZATIONS.map(({ key, label }) => ({ value: key, label, description: focus[key] }));

export function organizationLabel(value: unknown): string | undefined {
  return reportOrganizationLabel(organizationSelection(value) || null);
}

export function organizationSelection(value: unknown): OrganizationProfile | "" {
  return parseOrganizationProfile(value) ?? "";
}

export function experienceMonthsInput(value: unknown): string {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? String(value) : "";
}

export function parseExperienceMonths(value: string): number | null {
  const text = value.trim();
  if (!/^\d+$/.test(text)) return null;
  const months = Number(text);
  return months <= 2_147_483_647 ? months : null;
}

export function experienceMonthsLabel(months: number): string {
  const years = Math.floor(months / 12);
  const remaining = months % 12;
  if (!years) return `${months} ${months === 1 ? "month" : "months"}`;
  const yearLabel = `${years} ${years === 1 ? "year" : "years"}`;
  return remaining ? `${yearLabel}, ${remaining} ${remaining === 1 ? "month" : "months"}` : yearLabel;
}

export function comprehensiveStartRequest(input: {
  role: string;
  organizationProfile: OrganizationProfile;
  experienceMonths: string;
  jobDescription: string;
}): Extract<StartInterviewInput, { mode: "comprehensive" }> {
  const months = parseExperienceMonths(input.experienceMonths);
  const jobDescription = input.jobDescription.trim();
  return {
    mode: "comprehensive",
    role: input.role.trim(),
    organizationProfile: input.organizationProfile,
    ...(months !== null && { professionalExperienceMonths: months }),
    ...(jobDescription && { jobDescription }),
  };
}
