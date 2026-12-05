import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";

const { auth, generateQuestions, preparePrompt } = vi.hoisted(() => ({ auth: vi.fn(), generateQuestions: vi.fn(), preparePrompt: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@clerk/nextjs/server", () => ({ auth }));
vi.mock("@/lib/db/prisma", () => import("../../../../lib/db/prisma"));
vi.mock("@/lib/db", () => import("../../../../lib/db/prisma"));
vi.mock("@/lib/utils/api", () => import("../../../../lib/utils/api"));
vi.mock("@/lib/utils/company", () => import("../../../../lib/utils/company"));
vi.mock("@/lib/utils/dedup", () => import("../../../../lib/utils/dedup"));
vi.mock("@/lib/config/limits", () => import("../../../../lib/config/limits"));
vi.mock("@/lib/errors/ActiveInterviewError", () => import("../../../../lib/errors/ActiveInterviewError"));
vi.mock("@/lib/interview/strategy", () => import("../../../../lib/interview/strategy"));
vi.mock("@/lib/interview/voice-clock", () => import("../../../../lib/interview/voice-clock"));
vi.mock("@/lib/interview/hybrid-voice", () => import("../../../../lib/interview/hybrid-voice"));
vi.mock("@/lib/validations/interview-setup", () => import("../../../../lib/validations/interview-setup"));
vi.mock("@/lib/ai/questionGenerator", () => ({ generateInterviewQuestions: generateQuestions }));
vi.mock("@/services/interview.service", () => import("../../../../services/interview.service"));
vi.mock("@/services/questionGenerator.service", () => import("../../../../services/questionGenerator.service"));
vi.mock("../../../../services/promptBuilder.service", () => ({ prepareInterviewPrompt: preparePrompt }));
vi.mock("@/services/pipelineUsage.service", () => ({ initPipelineUsage: vi.fn(), abortPipeline: vi.fn() }));

function request(path: string, body: unknown) {
  return new NextRequest(`http://localhost/api/interview/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

it.runIf(process.env.RUN_LOCAL_PREPARATION_TEST === "true")(
  "gates preparation, preserves legacy starts, and serializes start and cancellation on local PostgreSQL",
  async () => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (url.hostname !== "127.0.0.1" || url.port !== "55432" || url.pathname !== "/clutchly_owner_b") {
      throw new Error("The disposable local test database is required for this test");
    }

    const { POST: start } = await import("./route");
    const { POST: cancel } = await import("../cancel/route");
    const { POST: generate } = await import("../generate/route");
    const { GET: active } = await import("../active/route");
    const { GET: resume } = await import("../[id]/route");
    const { prisma } = await import("../../../../lib/db/prisma");
    const { upsertProfile } = await import("../../../../services/user.service");
    const { onboardingSchema } = await import("../../../../lib/validations/onboarding");

    const key = randomUUID();
    const user = await prisma.user.create({ data: { clerkId: key, email: `${key}@example.test` } });
    const legacy = { company: "Google", role: "Software Engineer", interviewType: "Technical", difficulty: "MEDIUM" };
    const comprehensive = { mode: "comprehensive", role: "Backend Engineer", organizationProfile: "STARTUP", jobDescription: "Build reliable services" };

    try {
      auth.mockResolvedValue({ userId: user.clerkId });
      await upsertProfile(user.id, onboardingSchema.parse({ targetRole: legacy.role, experience: "3-5 Years", targetCompanies: ["Google"] }));
      await upsertProfile(user.id, onboardingSchema.parse({ targetRole: legacy.role, professionalExperienceMonths: 0, preferredOrganizationProfile: "MNC" }));
      expect(await prisma.userProfile.findUniqueOrThrow({ where: { userId: user.id } })).toMatchObject({
        experience: "3-5 Years", targetCompanies: ["Google"], professionalExperienceMonths: 0, preferredOrganizationProfile: "MNC",
      });

      vi.stubEnv("COMPREHENSIVE_INTERVIEW_QUESTION_BUDGET", "8");
      vi.stubEnv("ENABLE_COMPREHENSIVE_INTERVIEW_SETUP", "false");
      expect((await start(request("start", comprehensive))).status).toBe(503);
      vi.stubEnv("ENABLE_COMPREHENSIVE_INTERVIEW_SETUP", "true");
      expect((await start(request("start", comprehensive))).status).toBe(404);
      expect((await start(request("start", { ...comprehensive, company: "Google" }))).status).toBe(422);
      expect(await prisma.interview.count({ where: { userId: user.id } })).toBe(0);

      await prisma.resume.create({ data: {
        userId: user.id, fileUrl: "/test/setup.pdf", originalFileName: "setup.pdf", storedFileName: `${key}.pdf`,
        fileSize: 42, mimeType: "application/pdf", pageCount: 1, rawText: "Built and tested a backend service.",
      } });

      const legacyReply = await start(request("start", legacy));
      expect(legacyReply.status).toBe(200);
      const { data: { interviewId: legacyId } } = await legacyReply.json();
      expect(await prisma.interview.findUniqueOrThrow({ where: { id: legacyId } })).toMatchObject({
        company: "Google", interviewType: "Technical", difficulty: "MEDIUM", organizationProfile: null, preparationVersion: null, preparationPlan: null,
      });

      const providerStarted = Promise.withResolvers<void>();
      const providerResult = Promise.withResolvers<{ displayQuestion: string }[]>();
      preparePrompt.mockResolvedValueOnce("Synthetic prompt");
      generateQuestions.mockImplementationOnce(() => {
        providerStarted.resolve();
        return providerResult.promise;
      });
      const legacyGeneration = generate(request("generate", { interviewId: legacyId }));
      await providerStarted.promise;
      expect((await cancel(request("cancel", { interviewId: legacyId }))).status).toBe(200);
      providerResult.resolve([{ displayQuestion: "How did you test that service?" }]);
      expect(await (await legacyGeneration).json()).toMatchObject({ data: { status: "CANCELLED", questions: [] } });
      expect(await prisma.interview.findUniqueOrThrow({ where: { id: legacyId } })).toMatchObject({ status: "CANCELLED", questions: null });

      const starts = await Promise.all([start(request("start", comprehensive)), start(request("start", comprehensive))]);
      expect(starts.map(({ status }) => status).sort()).toEqual([200, 409]);
      const { data: { interviewId } } = await starts.find((response) => response.ok)!.json();
      const saved = await prisma.interview.findUniqueOrThrow({ where: { id: interviewId }, include: { jobDescription: true } });
      expect(saved).toMatchObject({
        organizationProfile: "STARTUP", preparationVersion: 1, company: null, interviewType: null, difficulty: "EASY", questions: null,
        jobDescription: { company: "", rawText: comprehensive.jobDescription },
        preparationPlan: {
          professionalExperienceMonths: 0, durationSeconds: 900, questionBudget: 8,
          resumeTextFingerprint: expect.stringMatching(/^[a-f\d]{64}$/),
          strategy: { organizationProfile: "STARTUP", experience: { band: "FRESHER" } },
        },
      });
      expect(saved.preparationPlan).toHaveProperty("strategy.slots.length", 8);
      expect(saved.preparationPlan).not.toHaveProperty("strategy.normalizedWeights.DSA");
      expect(await (await active(new Request("http://localhost/api/interview/active"))).json()).toMatchObject({ data: { interviewId, status: "GENERATING", organizationProfile: "STARTUP" } });
      const snapshot = await (await resume(request(interviewId, {}), { params: Promise.resolve({ id: interviewId }) })).json();
      expect(snapshot.data).toMatchObject({ organizationProfile: "STARTUP", preparationVersion: 1, questions: [] });
      expect(snapshot.data).not.toHaveProperty("preparationPlan");

      const generation = await generate(request("generate", { interviewId }));
      expect(generation.status).toBe(409);
      expect(generateQuestions).toHaveBeenCalledOnce();
      expect((await cancel(request("cancel", { interviewId }))).status).toBe(200);
      expect(await prisma.interview.findUniqueOrThrow({ where: { id: interviewId } })).toMatchObject({ status: "CANCELLED", questions: null });
    } finally {
      vi.unstubAllEnvs();
      await prisma.user.delete({ where: { id: user.id } });
      await prisma.$disconnect();
    }
  },
  15_000,
);
