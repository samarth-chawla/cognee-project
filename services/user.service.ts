import "server-only";

import { prisma } from "@/lib/db";
import type { OnboardingInput } from "@/lib/validations/onboarding";
import type { ProfileUpdateInput } from "@/lib/validations/profile";

export async function getFullProfile(userId: string) {
  return prisma.user.findUnique({
    where: { id: userId },
    include: {
      profile: true,
      resumes: {
        orderBy: { uploadedAt: "desc" },
        take: 1,
        omit: { interviewBrief: true },
      },
      jobDescriptions: {
        orderBy: { uploadedAt: "desc" },
        take: 1,
      },
      analytics: true,
    },
  });
}

export async function upsertProfile(userId: string, input: OnboardingInput) {
  const legacy = input.experience !== undefined && input.professionalExperienceMonths === undefined;
  const preferences = {
    experience: input.experience,
    professionalExperienceMonths: input.professionalExperienceMonths,
    preferredOrganizationProfile: input.preferredOrganizationProfile,
    githubUrl: input.githubUrl || null,
    linkedinUrl: input.linkedinUrl || null,
    targetRole: input.targetRole,
    preferredInterviewMode: input.preferredInterviewMode,
    preferredDifficulty: input.preferredDifficulty ?? (legacy ? "MEDIUM" : undefined),
    targetCompanies: input.targetCompanies ?? (legacy ? [] : undefined),
    interviewTypes: input.interviewTypes ?? (legacy ? [] : undefined),
  } as const;

  return prisma.userProfile.upsert({
    where: { userId },
    create: {
      userId,
      ...preferences,
      targetCompanies: preferences.targetCompanies ?? [],
      interviewTypes: preferences.interviewTypes ?? [],
    },
    update: preferences,
  });
}

export async function updateProfile(userId: string, input: ProfileUpdateInput) {
  return prisma.userProfile.upsert({
    where: { userId },
    create: { userId, ...input },
    update: input,
  });
}
