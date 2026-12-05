import { describe, expect, it } from "vitest";

import type { Report } from "@/types";
import { normalizeInterviewType, UNRECORDED_INTERVIEW_TYPE } from "../../../../lib/utils/interview-type";
import { ALL_ORGANIZATIONS, matchesOrganization, organizationOptions, readReportOrganizationScope } from "../../../../lib/interview/results-cohort";
import { DEFAULT_VIEW, effectiveView, filterRows, parseView, summarize, toRows, viewQuery } from "../../reports/_components/reports-list";
import {
  categoryAverages,
  groupByType,
  groupHybridCohorts,
  groupReportsQuery,
  scoreStats,
  toAnalyticsRows,
  weekStart,
  weeklyCounts,
  type AnalyticsRow,
} from "./analytics-data";

const labels = {
  level: (value: string | null | undefined) => (value ? ({ EASY: "Junior", MEDIUM: "Mid-Level", HARD: "Senior+" } as Record<string, string>)[value] ?? value : null),
  company: (company: string | null | undefined, custom: string | null | undefined) => custom || (company && company !== "Other" ? company : null),
};

function report(id: string, overrides: { type?: string | null; difficulty?: string | null; endedAt?: string | null; overall?: number; technical?: number } = {}): Report {
  return {
    id: `r-${id}`,
    interviewId: id,
    userId: "u",
    createdAt: "2026-10-01T12:00:00.000Z",
    interviewContext: {
      role: "Frontend Engineer",
      company: "Other",
      companyType: null,
      customCompanyName: null,
      interviewType: overrides.type === undefined ? "Technical" : overrides.type,
      difficulty: overrides.difficulty === undefined ? "MEDIUM" : overrides.difficulty,
      startedAt: null,
      endedAt: overrides.endedAt === undefined ? "2026-10-02T10:00:00.000Z" : overrides.endedAt,
    },
    evaluation: {
      id: `r-${id}`,
      interviewId: id,
      overallScore: overrides.overall ?? 70,
      technicalScore: overrides.technical ?? 80,
      communicationScore: 60,
      confidenceScore: 50,
      behavioralScore: 40,
      problemSolvingScore: 30,
      strengths: [],
      weaknesses: [],
      missingTopics: [],
      recommendations: [],
      questionFeedback: [],
      createdAt: "2026-10-01T12:00:00.000Z",
    },
  };
}

const row = (date: string, overall: number | null, extra: Partial<AnalyticsRow> = {}): AnalyticsRow => ({
  interviewId: date,
  date,
  type: { key: "technical", label: "Technical" },
  level: "Mid-Level",
  title: "Frontend Engineer",
  overall,
  categories: { technicalScore: 80, communicationScore: 60, confidenceScore: null, behavioralScore: 40, problemSolvingScore: 30 },
  ...extra,
});

describe("toAnalyticsRows", () => {
  it("keeps only real values and labels", () => {
    const [first] = toAnalyticsRows([report("a", { type: "System Design", difficulty: "HARD", endedAt: null, overall: Number.NaN })], labels);
    expect(first).toMatchObject({ interviewId: "a", type: { key: "system_design", label: "System design" }, level: "Senior+", title: "Frontend Engineer", overall: null, date: "2026-10-01T12:00:00.000Z" });
    expect(first.categories.technicalScore).toBe(80);
  });
});

describe("Analytics links to Reports", () => {
  it("selects exactly the finished reports in each known, historical, and unrecorded group", () => {
    const types = ["System Design", "system_design", " system-design ", "SYSTEM DESIGN", "system design", "Coding Round", "coding_round", "all", "missing", "", null, "  "];
    const reports = types.map((type, index) => report(`t${index}`, { type }));
    reports.push({ ...report("no-context"), interviewContext: undefined });
    const groups = groupByType(toAnalyticsRows(reports, labels));
    const pending = { interviewId: "pending", role: "Engineer", company: null, createdAt: "2026-10-03T00:00:00Z" };
    const reportRows = toRows(reports, pending, labels);

    expect(groups.map((group) => [group.type.label, group.rows.length])).toEqual([
      ["System design", 5],
      ["Coding Round", 2],
      ["all", 1],
      ["missing", 1],
      ["Type not recorded", 4],
    ]);
    expect(groups.reduce((sum, group) => sum + group.rows.length, 0)).toBe(reports.length);
    for (const group of groups) {
      const query = groupReportsQuery(group, ALL_ORGANIZATIONS);
      const view = effectiveView(parseView(new URLSearchParams(query)), reportRows);
      expect(view.type).toBe(group.type.key);
      expect(filterRows(reportRows, view).map((match) => match.interviewId).sort()).toEqual(
        group.rows.map((match) => match.interviewId).sort(),
      );
    }
  });
});

describe("comparable hybrid reports", () => {
  function hybrid(id: string, scope: Partial<NonNullable<Report["interviewContext"]>> = {}, skills = ["HTTP", "Caching"]): Report {
    const item = report(id);
    return {
      ...item,
      interviewContext: { ...item.interviewContext!, organizationProfile: "STARTUP", experienceBand: "intermediate", strategyVersion: "v1", ...scope },
      evaluation: { ...item.evaluation, assessment: { version: 2, turns: skills.map((skill, index) => ({
        skill, sequence: index + 1, category: "Development", question: "What did you change?", status: "assessed", score: 70, feedback: "Explained the change.",
      })) } },
    };
  }

  it("groups only matching scope and links Reports to exactly those interviews", () => {
    const reports = [hybrid("first"), hybrid("second", {}, [" caching ", "HTTP"]), hybrid("organization", { organizationProfile: "MNC" }),
      hybrid("strategy", { strategyVersion: "v2" }), hybrid("difficulty", { difficulty: "HARD" }), hybrid("role", { role: "Backend Engineer" }),
      hybrid("experience", { experienceBand: "early-career" }), hybrid("other-skills", {}, ["HTTP", "React"]),
      hybrid("missing-organization", { organizationProfile: undefined }), report("legacy")];
    const rows = toAnalyticsRows(reports, labels);
    const groups = groupHybridCohorts(rows);
    expect(groups).toHaveLength(7);
    expect(groups[0].rows.map((item) => item.interviewId)).toEqual(["first", "second"]);
    expect(scoreStats(groups[0].rows)?.average).toBe(70);
    const query = groupReportsQuery(groups[0], ALL_ORGANIZATIONS);
    expect(query).toBe("?org=STARTUP&cohort=first");
    const reportRows = toRows(reports, null, labels);
    const view = effectiveView(parseView(new URLSearchParams(query)), reportRows);
    const exact = filterRows(reportRows, view);
    expect(exact.map((item) => item.interviewId)).toEqual(["first", "second"]);
    expect(summarize(exact)?.average).toBe(70);
    expect(summarize(reportRows)).toBeNull();
    expect(filterRows(reportRows, parseView(new URLSearchParams(viewQuery({ ...DEFAULT_VIEW, type: "technical" })))).map((item) => item.interviewId)).toContain("legacy");
    const legacyLink = groupReportsQuery(groupByType(rows)[0], ALL_ORGANIZATIONS);
    expect(filterRows(reportRows, parseView(new URLSearchParams(legacyLink))).map((item) => item.interviewId)).toEqual(["legacy"]);
  });

  it("accepts explicit organizations and leaves company-only interviews unrecorded", () => {
    expect(readReportOrganizationScope({ companyType: "STARTUP", company: "Example", voicePlan: {} })).toBeUndefined();
    expect(readReportOrganizationScope({ voicePlan: { organizationProfile: "MID_SCALE", experienceBand: " intermediate " } })).toMatchObject({ organizationProfile: "MID_SCALE", experienceBand: "intermediate" });
    expect(readReportOrganizationScope({ voicePlan: { organizationProfile: "MID_SCALE" } }, {
      organizationProfile: "MNC",
      preparationPlan: { strategy: { policyVersion: 1, experience: { band: "FRESHER" } } },
    })).toEqual({ organizationProfile: "MNC", strategyVersion: "1", experienceBand: "FRESHER" });
    expect(organizationOptions(["STARTUP", "STARTUP", "MNC", undefined])).toEqual([
      { key: "STARTUP", label: "Startup", count: 2 }, { key: "MNC", label: "MNC", count: 1 }, { key: "unrecorded", label: "Organization not recorded", count: 1 },
    ]);
    expect(matchesOrganization(undefined, "unrecorded")).toBe(true);
    expect(matchesOrganization(undefined, "STARTUP")).toBe(false);
  });

  it("keeps an unsupported assessment version out of legacy score groups", () => {
    const item = report("future");
    const rows = toAnalyticsRows([{ ...item, evaluation: { ...item.evaluation, assessmentVersion: 3 } }], labels);
    expect(rows).toHaveLength(1);
    expect(groupByType(rows)).toEqual([]);
    expect(groupHybridCohorts(rows)).toEqual([]);
  });
});

describe("groupByType", () => {
  it("never mixes types, orders by size, and lists each group oldest first", () => {
    const groups = groupByType([
      row("2026-10-05", 70),
      row("2026-10-03", 60, { type: normalizeInterviewType("Behavioral")! }),
      row("2026-10-01", 50),
      row("2026-10-04", 65, { type: UNRECORDED_INTERVIEW_TYPE }),
    ]);
    expect(groups.map((g) => [g.type.label, g.rows.length])).toEqual([
      ["Technical", 2],
      ["Behavioral", 1],
      ["Type not recorded", 1],
    ]);
    expect(groups[0].rows.map((r) => r.date)).toEqual(["2026-10-01", "2026-10-05"]);
    expect(groups[0]).toMatchObject({ first: "2026-10-01", last: "2026-10-05" });
  });

  it("records the levels in a group so mixed levels can be pointed out", () => {
    const [group] = groupByType([row("2026-10-01", 50), row("2026-10-02", 60, { level: "Senior+" }), row("2026-10-03", 70, { level: null })]);
    expect(group.levels).toEqual(["Mid-Level", "Senior+"]);
  });
});

describe("scoreStats", () => {
  it("needs two scored interviews before giving an average, best or change", () => {
    expect(scoreStats([row("2026-10-01", 64)])).toEqual({ count: 1, unscored: 0, latest: 64, average: null, best: null, change: null });
  });

  it("uses scored interviews only, in date order", () => {
    expect(scoreStats([row("2026-10-03", 80), row("2026-10-01", 60), row("2026-10-02", null), row("2026-10-04", 70)])).toEqual({
      count: 3,
      unscored: 1,
      latest: 70,
      average: 70,
      best: 80,
      change: 10,
    });
  });

  it("is null when nothing is scored", () => {
    expect(scoreStats([row("2026-10-01", null)])).toBeNull();
  });
});

describe("categoryAverages", () => {
  it("averages each category over the interviews that have it, with its own sample size", () => {
    const averages = categoryAverages([row("a", 1), row("b", 1, { categories: { technicalScore: 60, communicationScore: 70, confidenceScore: 90, behavioralScore: 40, problemSolvingScore: 30 } })]);
    expect(averages).toEqual([
      { key: "technicalScore", label: "Technical", average: 70, count: 2 },
      { key: "communicationScore", label: "Communication", average: 65, count: 2 },
      { key: "confidenceScore", label: "Confidence", average: 90, count: 1 },
      { key: "behavioralScore", label: "Behavioral", average: 40, count: 2 },
      { key: "problemSolvingScore", label: "Problem solving", average: 30, count: 2 },
    ]);
  });
});

describe("weekly activity", () => {
  it("starts weeks on Monday in local time", () => {
    const start = weekStart(new Date(2026, 9, 18, 15)); // Sunday 18 Oct 2026
    expect([start.getFullYear(), start.getMonth(), start.getDate(), start.getHours()]).toEqual([2026, 9, 12, 0]);
    expect(weekStart(new Date(2026, 9, 19, 0, 30)).getDate()).toBe(19); // Monday stays Monday
  });

  it("keeps every week starting on a Monday at local midnight, across daylight-saving changes", () => {
    const weeks = weeklyCounts([], new Date(2026, 10, 18, 12), 12); // spans late March and late October / early November changes
    for (const [index, week] of weeks.entries()) {
      expect([week.start.getDay(), week.start.getHours(), week.start.getMinutes()]).toEqual([1, 0, 0]);
      if (index > 0) {
        const previous = weeks[index - 1].start;
        const next = new Date(previous.getFullYear(), previous.getMonth(), previous.getDate() + 7);
        expect(week.start.getTime()).toBe(next.getTime());
      }
    }
  });

  it("counts finished interviews per calendar week, oldest first, ending this week", () => {
    const today = new Date(2026, 9, 21, 9); // Wednesday 21 Oct
    const iso = (d: number, h = 10) => new Date(2026, 9, d, h).toISOString();
    const weeks = weeklyCounts([iso(19), iso(21), iso(12), iso(1), iso(25, 23), "not a date"], today, 4);
    expect(weeks.map((w) => [w.start.getDate(), w.count])).toEqual([
      [28, 1], // week of 28 Sep (1 Oct)
      [5, 0],
      [12, 1],
      [19, 3], // 19, 21 and Sunday 25 Oct
    ]);
  });
});
