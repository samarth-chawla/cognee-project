import type { Report } from "../../types/report";
import { normalizeInterviewType, UNRECORDED_INTERVIEW_TYPE } from "../utils/interview-type";

export const ORGANIZATIONS = [
  { key: "STARTUP", label: "Startup" },
  { key: "MID_SCALE", label: "Mid-scale" },
  { key: "MNC", label: "MNC" },
] as const;

export type OrganizationProfile = (typeof ORGANIZATIONS)[number]["key"];
export const ORGANIZATION_NOT_RECORDED = "unrecorded";
export const ALL_ORGANIZATIONS = "all";
export type OrganizationFilterValue = OrganizationProfile | typeof ORGANIZATION_NOT_RECORDED | typeof ALL_ORGANIZATIONS;

export type ReportOrganizationScope = {
  organizationProfile: OrganizationProfile;
  strategyVersion?: string;
  experienceBand?: string;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function parseOrganizationProfile(value: unknown): OrganizationProfile | undefined {
  return ORGANIZATIONS.find(({ key }) => key === value)?.key;
}

function compactText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().replace(/\s+/g, " ");
  return normalized && normalized.length <= 120 ? normalized : undefined;
}

/** Preparation stores the canonical organization. Older pilot rows carry it in their voice plan. */
export function readReportOrganizationScope(
  questions: unknown,
  preparation?: { organizationProfile: unknown; preparationPlan: unknown },
): ReportOrganizationScope | undefined {
  const plan = record(record(questions)?.voicePlan);
  const organizationProfile = parseOrganizationProfile(preparation?.organizationProfile) ?? parseOrganizationProfile(plan?.organizationProfile);
  const strategy = record(record(preparation?.preparationPlan)?.strategy);
  const policyVersion = strategy?.policyVersion;
  return organizationProfile ? {
    organizationProfile,
    strategyVersion: typeof policyVersion === "number" && Number.isSafeInteger(policyVersion) && policyVersion > 0
      ? String(policyVersion) : compactText(plan?.strategyVersion),
    experienceBand: compactText(record(strategy?.experience)?.band) ?? compactText(plan?.experienceBand),
  } : undefined;
}

export function organizationLabel(value: OrganizationProfile | undefined | null): string | undefined {
  return ORGANIZATIONS.find(({ key }) => key === value)?.label;
}

export function parseOrganizationFilter(value: unknown): OrganizationFilterValue {
  return value === ORGANIZATION_NOT_RECORDED ? value : parseOrganizationProfile(value) ?? ALL_ORGANIZATIONS;
}

export function matchesOrganization(value: OrganizationProfile | undefined | null, filter: OrganizationFilterValue = ALL_ORGANIZATIONS): boolean {
  return filter === ALL_ORGANIZATIONS || (value ?? ORGANIZATION_NOT_RECORDED) === filter;
}

export function organizationOptions(values: readonly (OrganizationProfile | undefined | null)[]) {
  if (!values.some(Boolean)) return [];
  return [...ORGANIZATIONS, { key: ORGANIZATION_NOT_RECORDED, label: "Organization not recorded" } as const]
    .flatMap(({ key, label }) => {
      const count = values.filter((value) => matchesOrganization(value, key)).length;
      return count ? [{ key, label, count }] : [];
    });
}

export type ResultCohort = { key: string; label: string; kind: "legacy" | "hybrid"; detail?: string; comparable: boolean };

/** Compare hybrid scores only across matching recorded scope and assessed skills. */
export function reportCohort(report: Report): ResultCohort | undefined {
  const { assessment, overallScore } = report.evaluation;
  const context = report.interviewContext;
  if (!assessment) {
    if (report.evaluation.assessmentVersion !== undefined) return undefined;
    const type = normalizeInterviewType(context?.interviewType) ?? UNRECORDED_INTERVIEW_TYPE;
    return { key: `legacy:${type.key}`, label: type.label, kind: "legacy", comparable: type.key !== UNRECORDED_INTERVIEW_TYPE.key };
  }

  const organization = organizationLabel(context?.organizationProfile);
  const role = compactText(context?.role);
  const strategy = compactText(context?.strategyVersion);
  const experience = compactText(context?.experienceBand);
  const difficulty = context?.difficulty?.toUpperCase();
  if (!organization || !role || !strategy || !experience || !difficulty || !["EASY", "MEDIUM", "HARD"].includes(difficulty) ||
    typeof overallScore !== "number" || !Number.isFinite(overallScore)) return undefined;

  const assessed = assessment.turns.filter((turn) => turn.status === "assessed");
  const skills = new Map(assessed.map(({ skill }) => [skill.trim().toLowerCase(), skill.trim()]));
  if (skills.size < 2) return undefined;
  const scope = [...new Set(assessed.map(({ category, skill }) => JSON.stringify([category.toLowerCase().trim(), skill.toLowerCase().trim()])))].sort();
  const skillLabels = [...skills.values()].sort((a, b) => a.localeCompare(b));
  const skillList = `${skillLabels.slice(0, 3).join(", ")}${skillLabels.length > 3 ? ` +${skillLabels.length - 3}` : ""}`;
  return {
    key: JSON.stringify(["hybrid", assessment.version, context?.organizationProfile, strategy, role.toLowerCase(), experience.toLowerCase(), difficulty, scope]),
    label: `${organization} · ${role}`,
    kind: "hybrid",
    comparable: true,
    detail: `${experience.replace(/[_-]+/g, " ")} · ${difficulty.toLowerCase()} difficulty · ${skillList}`,
  };
}

export function comparableScores(rows: readonly { score: number | null; cohort?: ResultCohort }[]) {
  const scored = rows.filter((row): row is typeof row & { score: number } => typeof row.score === "number" && Number.isFinite(row.score));
  const cohort = scored[0]?.cohort;
  if (!cohort?.comparable || scored.some((row) => row.cohort?.key !== cohort.key)) return null;
  return { cohort, scores: scored.map((row) => row.score) };
}
