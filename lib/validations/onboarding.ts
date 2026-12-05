import { z } from "zod";
import { organizationProfileSchema, professionalExperienceMonthsSchema } from "./interview-setup";

export const onboardingSchema = z.object({
  experience: z.string().min(1, "Experience level is required").optional(),
  professionalExperienceMonths: professionalExperienceMonthsSchema.optional(),
  preferredOrganizationProfile: organizationProfileSchema.nullable().optional(),
  githubUrl: z.string().url("Invalid GitHub URL").optional().or(z.literal("")),
  linkedinUrl: z.string().url("Invalid LinkedIn URL").optional().or(z.literal("")),
  targetRole: z.string().min(1, "Target role is required"),
  preferredInterviewMode: z.enum(["VOICE", "TEXT", "HYBRID"]).default("VOICE"),
  preferredDifficulty: z.enum(["EASY", "MEDIUM", "HARD"]).optional(),
  targetCompanies: z.array(z.string()).optional(),
  interviewTypes: z.array(z.string()).optional(),
}).refine(({ experience, professionalExperienceMonths }) => experience !== undefined || professionalExperienceMonths !== undefined, {
  path: ["experience"],
  message: "Experience level is required",
});

export type OnboardingInput = z.infer<typeof onboardingSchema>;
