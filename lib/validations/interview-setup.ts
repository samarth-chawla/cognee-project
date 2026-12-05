import { Difficulty } from "@prisma/client";
import { z } from "zod";
import { ORGANIZATION_PROFILES } from "../interview/strategy";

export const organizationProfileSchema = z.enum(ORGANIZATION_PROFILES);

export const professionalExperienceMonthsSchema = z.number().int().min(0).max(2_147_483_647);

const legacyStartSchema = z.object({
  mode: z.never().optional(),
  organizationProfile: z.never().optional(),
  professionalExperienceMonths: z.never().optional(),
  company: z.string().min(1, "Company is required").optional(),
  companyType: z.string().optional(),
  customCompanyName: z.string().optional(),
  role: z.string().min(1, "Role is required").optional(),
  interviewType: z.string().min(1, "Interview type is required").optional(),
  difficulty: z.nativeEnum(Difficulty).optional(),
  jobDescription: z.string().optional(),
  forceNew: z.boolean().optional(),
}).superRefine((data, ctx) => {
  if (data.company === "Other") {
    if (!data.companyType?.trim()) {
      ctx.addIssue({ code: "custom", message: "companyType is required when company is 'Other'", path: ["companyType"] });
    }
    if (!data.customCompanyName?.trim()) {
      ctx.addIssue({ code: "custom", message: "customCompanyName is required when company is 'Other'", path: ["customCompanyName"] });
    }
  }
});

const comprehensiveStartSchema = z.object({
  mode: z.literal("comprehensive"),
  role: z.string().trim().min(1, "Role is required"),
  organizationProfile: organizationProfileSchema,
  professionalExperienceMonths: professionalExperienceMonthsSchema.optional(),
  jobDescription: z.string().optional(),
}).strict();

export const startInterviewSchema = z.union([legacyStartSchema, comprehensiveStartSchema]);

export type StartInterviewInput = z.infer<typeof startInterviewSchema>;
