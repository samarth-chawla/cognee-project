import { prisma } from "@/lib/db/prisma";
import { InterviewStatus, type Prisma } from "@prisma/client";
import { ActiveInterviewError } from "@/lib/errors/ActiveInterviewError";
import { getLimits, getUsageWindowBounds } from "@/lib/config/limits";
import { planInterviewStrategy } from "@/lib/interview/strategy";
import { resumeTextFingerprint } from "../lib/interview/resume-fingerprint";
import { configuredQuestionBudget } from "../lib/interview/setup-rollout";
import { VOICE_SESSION_DURATION_MS } from "@/lib/interview/voice-clock";
import type { StartInterviewInput } from "@/lib/validations/interview-setup";

function getComprehensiveQuestionBudget(): number {
  const count = configuredQuestionBudget();
  // The hybrid contract has one scored opening and 1–19 additional slots.
  if (count === null) {
    throw new Error("COMPREHENSIVE_SETUP_UNAVAILABLE");
  }
  return count;
}

export async function createInterviewSession(params: StartInterviewInput & { userId: string }) {
  const input = params.mode === "comprehensive" ? { ...params, questionBudget: getComprehensiveQuestionBudget() } : params;
  const { userId, role, jobDescription } = input;

  const userProfile = await prisma.userProfile.findUnique({
    where: { userId },
  });

  if (!userProfile) {
    throw new Error("PROFILE_NOT_FOUND");
  }

  const latestResume = await prisma.resume.findFirst({
    where: { userId },
    orderBy: { uploadedAt: "desc" },
  });

  if (!latestResume) {
    throw new Error("RESUME_NOT_FOUND");
  }

  return prisma.$transaction(async (tx) => {
    // ── STEP 1: Acquire a row-level lock on this user ─────────────────────
    // SELECT ... FOR UPDATE serialises concurrent transactions for the same
    // userId. Request B blocks here until Request A commits or rolls back.
    // After A commits (having created an interview), B re-reads and finds
    // an active interview → throws ActiveInterviewError. No duplicate rows.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;

    // ── STEP 2: Reject if an active interview already exists ──────────────
    const ACTIVE_STATUSES = [
      InterviewStatus.PENDING,
      InterviewStatus.GENERATING,
      InterviewStatus.READY,
      InterviewStatus.ONGOING,
    ] as const;

    const activeInterview = await tx.interview.findFirst({
      where: { userId, status: { in: [...ACTIVE_STATUSES] } },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, preparationVersion: true, voiceStartedAt: true },
    });

    if (activeInterview) {
      throw new ActiveInterviewError(activeInterview.id, activeInterview.status, activeInterview.preparationVersion, activeInterview.voiceStartedAt !== null);
    }

    // ── STEP 3: Check the usage limit ────────────────────────────────────
    // Window (day/week/month) + max count come from env-driven config.
    const { MAX_INTERVIEWS } = getLimits();
    const { start: windowStart, end: windowEnd } = getUsageWindowBounds();

    const count = await tx.interview.count({
      where: {
        userId,
        createdAt: { gte: windowStart, lte: windowEnd },
        status: { in: [InterviewStatus.READY, InterviewStatus.ONGOING, InterviewStatus.COMPLETED, InterviewStatus.CANCELLED] }
      }
    });

    // Carry forward interviews used under a same-email account deleted in THIS
    // window. Blocks "use quota → delete account → re-signup → fresh quota"
    // abuse. (A past window resets naturally, so only the current one counts.)
    const currentUser = await tx.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });

    let priorUsed = 0;
    if (currentUser?.email) {
      const priorAgg = await tx.accountDeletionLog.aggregate({
        where: {
          email: currentUser.email,
          deletedAt: { gte: windowStart, lte: windowEnd },
        },
        _sum: { usedCount: true },
      });
      priorUsed = priorAgg._sum.usedCount ?? 0;
    }

    if (count + priorUsed >= MAX_INTERVIEWS) {
      throw new Error("INTERVIEW_LIMIT_REACHED");
    }

    let jobDescriptionId: string | undefined;

    if (jobDescription) {
      let companyName = "";
      if (input.mode !== "comprehensive") {
        companyName = input.company === "Other" && input.customCompanyName?.trim()
          ? input.customCompanyName.trim()
          : input.company ?? "";
      }

      const createdJd = await tx.jobDescription.create({
        data: {
          userId,
          company: companyName,
          title: role ?? "",
          rawText: jobDescription,
          parsedSkills: [],
        },
      });
      jobDescriptionId = createdJd.id;
    }

    const baseInterview = { userId, resumeId: latestResume.id, jobDescriptionId, status: InterviewStatus.GENERATING };

    if (input.mode === "comprehensive") {
      const professionalExperienceMonths = input.professionalExperienceMonths ?? userProfile.professionalExperienceMonths;
      const strategy = planInterviewStrategy({
        organizationProfile: input.organizationProfile,
        role: input.role,
        questionBudget: input.questionBudget,
        professionalExperienceMonths,
        legacyExperience: userProfile.experience,
      });
      const preparationPlan = JSON.parse(JSON.stringify({
        durationSeconds: VOICE_SESSION_DURATION_MS / 1000,
        questionBudget: input.questionBudget,
        professionalExperienceMonths,
        resumeTextFingerprint: resumeTextFingerprint(latestResume.rawText),
        strategy,
      })) as Prisma.InputJsonObject;

      return tx.interview.create({
        data: {
          ...baseInterview,
          role: strategy.role,
          difficulty: strategy.experience.difficulty.preferred,
          organizationProfile: input.organizationProfile,
          preparationVersion: 1,
          preparationPlan,
        },
      });
    }

    const { company, companyType, customCompanyName, interviewType, difficulty } = input;
    if (!role || !interviewType || !difficulty || !company) {
      throw new Error("INTERVIEW_CONFIG_INCOMPLETE");
    }

    return tx.interview.create({
      data: {
        ...baseInterview,
        company,
        companyType: company === "Other" ? companyType?.trim() || null : null,
        customCompanyName:
          company === "Other" ? customCompanyName?.trim() || null : null,
        role,
        interviewType,
        difficulty,
      },
    });
  });
}

