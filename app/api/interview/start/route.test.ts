import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { preparedBatchFixture, technicalPreparedFixture } from "../../../../lib/interview/__fixtures__/prepared-ready";
import { INTERVIEW_PREPARATION_TIMEOUT_MS, RESUME_BRIEF_TIMEOUT_MS } from "../../../../lib/ai/gemini-deadline";
import { readHybridVoicePlan } from "../../../../lib/interview/hybrid-voice";
import { prepareHybridAssessment } from "../../../../lib/interview/hybrid-assessment";
import { comprehensiveStartRequest } from "../../../../lib/interview/setup-fields";
import { interviewSetupDestination } from "../../../../lib/interview/setup-destination";

const { auth, generateQuestions, preparePrompt, summarizeResume, prepareBatch, recall } = vi.hoisted(() => ({
  auth: vi.fn(), generateQuestions: vi.fn(), preparePrompt: vi.fn(), summarizeResume: vi.fn(), prepareBatch: vi.fn(), recall: vi.fn(),
}));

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
vi.mock("@/services/voiceInterview.service", () => import("../../../../services/voiceInterview.service"));
vi.mock("@/services/answer.service", () => import("../../../../services/answer.service"));
vi.mock("@/services/interviewClosure.service", () => import("../../../../services/interviewClosure.service"));
vi.mock("../../../../services/promptBuilder.service", () => ({ prepareInterviewPrompt: preparePrompt }));
vi.mock("../../../../services/cognee.service", () => ({ recallCandidateMemory: recall }));
vi.mock("../../../../lib/ai/gemini", () => ({ geminiComplete: summarizeResume, geminiCompleteWithUsage: prepareBatch }));
vi.mock("@/services/pipelineUsage.service", () => ({
  initPipelineUsage: vi.fn(), abortPipeline: vi.fn(), markQuestionGenerationStart: vi.fn(),
  markQuestionGenerationSuccess: vi.fn(), markQuestionGenerationFailed: vi.fn(),
  accumulateDeepgramAudio: vi.fn(),
}));
vi.mock("../../../../services/pipelineUsage.service", () => ({
  initPipelineUsage: vi.fn(), markQuestionGenerationStart: vi.fn(),
  markQuestionGenerationSuccess: vi.fn(), markQuestionGenerationFailed: vi.fn(),
}));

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
      vi.stubEnv("ENABLE_HYBRID_VOICE_PILOT", "false");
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

it.runIf(process.env.RUN_LOCAL_PREPARATION_TEST === "true")(
  "prepares, repairs, reloads and conditionally publishes comprehensive interviews",
  async () => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (url.hostname !== "127.0.0.1" || url.port !== "55432" || url.pathname !== "/clutchly_owner_b") {
      throw new Error("The disposable local test database is required for this test");
    }
    const { POST: start } = await import("./route");
    const { POST: generate } = await import("../generate/route");
    const { POST: cancel } = await import("../cancel/route");
    const { POST: takeover } = await import("../[id]/takeover/route");
    const { GET: resume } = await import("../[id]/route");
    const { prisma } = await import("../../../../lib/db/prisma");
    const { Prisma } = await import("@prisma/client");

    const key = randomUUID();
    const user = await prisma.user.create({ data: { clerkId: key, email: `${key}@example.test` } });
    const source = "Migrated billing from polling to webhooks.";
    const modelResult = { text: JSON.stringify(preparedBatchFixture), model: "test", inputTokens: 20, outputTokens: 10, totalTokens: 30 };
    const startInterview = async () => {
      const reply = await start(request("start", { mode: "comprehensive", role: "Backend Engineer", organizationProfile: "STARTUP" }));
      expect(reply.status).toBe(200);
      return (await reply.json()).data.interviewId as string;
    };
    const generateInterview = (interviewId: string) => generate(request("generate", { interviewId }));
    const setProviderLatch = () => {
      const started = Promise.withResolvers<AbortSignal>();
      const output = Promise.withResolvers<typeof modelResult>();
      prepareBatch.mockImplementationOnce((_system, _prompt, { signal }: { signal: AbortSignal }) => {
        started.resolve(signal);
        return output.promise;
      });
      return { started, output };
    };

    try {
      auth.mockResolvedValue({ userId: user.clerkId });
      vi.stubEnv("COMPREHENSIVE_INTERVIEW_QUESTION_BUDGET", "2");
      vi.stubEnv("ENABLE_COMPREHENSIVE_INTERVIEW_SETUP", "true");
      vi.stubEnv("ENABLE_HYBRID_VOICE_PILOT", "true");
      vi.stubEnv("ENABLE_VOICE_SESSION_CLOCK", "true");
      await prisma.userProfile.create({ data: { userId: user.id, targetRole: "Backend Engineer", professionalExperienceMonths: 0 } });
      const uploaded = await prisma.resume.create({ data: {
        userId: user.id, fileUrl: "/test/readiness.pdf", originalFileName: "readiness.pdf", storedFileName: `${key}.pdf`,
        fileSize: 42, mimeType: "application/pdf", pageCount: 1, rawText: source,
      } });
      summarizeResume.mockResolvedValue(JSON.stringify({ entries: [{ kind: "project", summary: source, anchor: source }] }));
      recall.mockResolvedValue({ assessedFindings: [
        { role: "Backend Engineer", category: "Ownership", kind: "practice", skill: "Prioritization", feedback: "Explain the criteria for addressing rollout risks." },
        { role: "Frontend Engineer", category: "Ownership", kind: "practice", skill: "Unrelated history", feedback: "Different role." },
      ] });
      prepareBatch.mockResolvedValueOnce({ ...modelResult, text: "{}" }).mockResolvedValueOnce(modelResult);
      const first = await startInterview();
      const replies = await Promise.all([generateInterview(first), generateInterview(first)]);
      const data = (await replies[0].json()).data;
      expect(data).toMatchObject({ status: "READY", totalQuestions: 2, questions: [{ sequence: 1 }] });
      expect(data.currentQuestion).not.toHaveProperty("expectedDiscussion");
      expect(await replies[1].json()).toMatchObject({ data });
      expect(prepareBatch).toHaveBeenCalledTimes(2);
      expect(prepareBatch.mock.calls[0][1]).not.toContain("Unrelated history");
      expect(prepareBatch.mock.calls[0][1]).toContain("Prioritization");
      const row = await prisma.interview.findUniqueOrThrow({ where: { id: first } });
      expect(row.preparationPlan).not.toHaveProperty("generationClaim");
      expect(row.questions).toHaveProperty("voicePlan.slots.0.backup.text", preparedBatchFixture.questions[1].text);
      const reload = await resume(request(first, {}), { params: Promise.resolve({ id: first }) });
      expect(await reload.json()).toMatchObject({ data: { status: "READY", hybridVoice: { totalQuestions: 2 }, questions: [{ sequence: 1 }] } });
      expect(await (await generateInterview(first)).json()).toMatchObject({ data });
      expect(prepareBatch).toHaveBeenCalledTimes(2);
      await takeover(request("takeover", { clientId: "test-tab" }), { params: Promise.resolve({ id: first }) });
      expect((await cancel(request("cancel", { interviewId: first, clientId: "test-tab" }))).status).toBe(200);

      const second = await startInterview();
      const late = setProviderLatch();
      const pending = generateInterview(second);
      await Promise.race([late.started.promise, pending.then(() => { throw new Error("Generation did not reach the provider"); })]);
      expect((await cancel(request("cancel", { interviewId: second }))).status).toBe(200);
      late.output.resolve(modelResult);
      expect(await (await pending).json()).toMatchObject({ data: { status: "CANCELLED", questions: [] } });
      expect(summarizeResume).toHaveBeenCalledTimes(1);

      const third = await startInterview();
      const replacement = setProviderLatch();
      const oldPreparation = generateInterview(third);
      await Promise.race([replacement.started.promise, oldPreparation.then(() => { throw new Error("Generation did not reach the provider"); })]);
      await prisma.resume.update({
        where: { id: uploaded.id }, data: { rawText: "Replaced résumé describing a data migration.", interviewBrief: Prisma.DbNull },
      });
      replacement.output.resolve(modelResult);
      expect((await oldPreparation).status).toBe(409);
      expect(await prisma.interview.findUniqueOrThrow({ where: { id: third } })).toMatchObject({ status: "FAILED", questions: null });

      const fallback = await startInterview();
      const briefStarted = Promise.withResolvers<AbortSignal>();
      const briefOutput = Promise.withResolvers<string>();
      summarizeResume.mockImplementationOnce((_system, _prompt, { signal }: { signal: AbortSignal }) => {
        briefStarted.resolve(signal);
        return briefOutput.promise;
      });
      const hanging = setProviderLatch();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const fallbackRequest = generateInterview(fallback);
      const briefSignal = await Promise.race([briefStarted.promise, fallbackRequest.then(() => { throw new Error("Generation skipped the résumé provider"); })]);
      await vi.advanceTimersByTimeAsync(RESUME_BRIEF_TIMEOUT_MS);
      expect(briefSignal.aborted).toBe(true);
      const questionSignal = await Promise.race([hanging.started.promise, fallbackRequest.then(() => { throw new Error("Generation skipped the question provider"); })]);
      await vi.advanceTimersByTimeAsync(INTERVIEW_PREPARATION_TIMEOUT_MS);
      vi.useRealTimers();
      expect(questionSignal.aborted).toBe(true);
      const fallbackResponse = await (await fallbackRequest).json();
      expect(fallbackResponse).toMatchObject({ data: { status: "READY", totalQuestions: 2, currentQuestion: {
        prompt: "What would you test first after changing an existing feature?",
      } } });
      briefOutput.resolve(JSON.stringify({ entries: [{
        kind: "project", summary: "Finished data migration.", anchor: "Replaced résumé describing a data migration.",
      }] }));
      hanging.output.resolve(modelResult);
      expect(await prisma.resume.findUniqueOrThrow({ where: { id: uploaded.id } })).toMatchObject({ interviewBrief: null });
      expect(await (await generateInterview(fallback)).json()).toMatchObject(fallbackResponse);
      await takeover(request("takeover", { clientId: "test-tab" }), { params: Promise.resolve({ id: fallback }) });
      expect((await cancel(request("cancel", { interviewId: fallback, clientId: "test-tab" }))).status).toBe(200);

      await prisma.userProfile.update({ where: { userId: user.id }, data: { professionalExperienceMonths: 120 } });
      const retryable = await startInterview();
      const firstAttempt = setProviderLatch();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const timeoutRequest = generateInterview(retryable);
      const firstAttemptSignal = await Promise.race([firstAttempt.started.promise, timeoutRequest.then(() => { throw new Error("Generation skipped the question provider"); })]);
      await vi.advanceTimersByTimeAsync(INTERVIEW_PREPARATION_TIMEOUT_MS);
      vi.useRealTimers();
      expect(firstAttemptSignal.aborted).toBe(true);
      expect((await timeoutRequest).status).toBe(500);
      const failed = await prisma.interview.findUniqueOrThrow({ where: { id: retryable } });
      expect(failed).toMatchObject({ status: "FAILED", questions: null });
      expect(failed.preparationPlan).not.toHaveProperty("generationClaim");
      prepareBatch.mockResolvedValueOnce({
        ...modelResult,
        text: JSON.stringify({ questions: preparedBatchFixture.questions.map((question) => ({
          ...question, difficulty: "MEDIUM", referenceId: null,
        })) }),
      });
      const retried = await (await generateInterview(retryable)).json();
      expect(retried).toMatchObject({ data: { status: "READY", totalQuestions: 2, currentQuestion: { difficulty: "MEDIUM" } } });
      firstAttempt.output.resolve(modelResult);
      expect(await (await generateInterview(retryable)).json()).toMatchObject(retried);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      await prisma.user.delete({ where: { id: user.id } });
      await prisma.$disconnect();
    }
  },
  15_000,
);

it.runIf(process.env.RUN_LOCAL_PREPARATION_TEST === "true").each([
  ["MID_SCALE", ["PRACTICAL_DEVELOPMENT", "DSA"]],
  ["MNC", ["DSA", "FUNDAMENTALS", "SYSTEM_DESIGN"]],
] as const)("prepares and completes a %s interview after rollback of new starts", async (organizationProfile, requiredCategories) => {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (url.hostname !== "127.0.0.1" || url.port !== "55432" || url.pathname !== "/clutchly_owner_b") {
    throw new Error("The disposable local test database is required for this test");
  }
  const { POST: start } = await import("./route");
  const { POST: generate } = await import("../generate/route");
  const { GET: resume } = await import("../[id]/route");
  const { POST: takeover } = await import("../[id]/takeover/route");
  const { POST: voiceReady } = await import("../voice/ready/route");
  const { prisma } = await import("../../../../lib/db/prisma");
  const { commitHybridVoiceTurn } = await import("../../../../services/hybridVoice.service");
  const { strategy, batch } = technicalPreparedFixture(organizationProfile);
  const key = randomUUID();
  const user = await prisma.user.create({ data: { clerkId: key, email: `${key}@example.test` } });
  const source = "Built and tested an API for a data import.";

  try {
    auth.mockResolvedValue({ userId: user.clerkId });
    vi.stubEnv("ENABLE_COMPREHENSIVE_INTERVIEW_SETUP", "true");
    vi.stubEnv("COMPREHENSIVE_INTERVIEW_QUESTION_BUDGET", String(strategy.slots.length));
    vi.stubEnv("ENABLE_HYBRID_VOICE_PILOT", "true");
    vi.stubEnv("ENABLE_VOICE_SESSION_CLOCK", "true");
    await prisma.userProfile.create({ data: { userId: user.id, targetRole: strategy.role, professionalExperienceMonths: 36 } });
    await prisma.resume.create({ data: {
      userId: user.id, fileUrl: "/test/readiness.pdf", originalFileName: "readiness.pdf", storedFileName: `${key}.pdf`,
      fileSize: 42, mimeType: "application/pdf", pageCount: 1, rawText: source,
    } });
    summarizeResume.mockResolvedValue(JSON.stringify({ entries: [{ kind: "project", summary: source, anchor: source }] }));
    recall.mockResolvedValue({ assessedFindings: [] });
    prepareBatch.mockClear();
    const conversationPrompt = "What would you change if you built that import pipeline again?";
    prepareBatch.mockResolvedValueOnce({
      text: JSON.stringify({ ...batch, conversationPrompt }), model: "test", inputTokens: 20, outputTokens: 10, totalTokens: 30,
    });

    const payload = comprehensiveStartRequest({
      role: strategy.role, organizationProfile, experienceMonths: " 36 ", jobDescription: " ",
    });
    const startReply = await start(request("start", payload));
    expect(startReply.status).toBe(200);
    const { data: { interviewId } } = await startReply.json();
    vi.stubEnv("ENABLE_COMPREHENSIVE_INTERVIEW_SETUP", "false");
    expect((await start(request("start", payload))).status).toBe(503);
    const generateReply = await generate(request("generate", { interviewId }));
    expect(generateReply.status).toBe(200);
    const generated = await generateReply.json();
    expect(generated.data).toMatchObject({
      status: "READY", totalQuestions: strategy.slots.length, currentQuestion: { sequence: 1, prompt: batch.questions[0].text },
    });
    expect(generated.data.questions).toHaveLength(1);

    const stored = await prisma.interview.findUniqueOrThrow({ where: { id: interviewId } });
    const plan = readHybridVoicePlan(stored.questions);
    expect(stored.questions).toHaveProperty("voicePlan.organizationProfile", organizationProfile);
    expect(stored.questions).toHaveProperty("voicePlan.durationSeconds", 900);
    expect(plan?.questions).toHaveLength(1);
    expect(plan?.voicePlan.slots).toHaveLength(strategy.slots.length - 1);
    expect([plan?.questions[0].category, ...plan?.voicePlan.slots.map(({ category }) => category) ?? []])
      .toEqual(expect.arrayContaining([...requiredCategories]));
    expect(plan?.voicePlan.slots.map(({ backup }) => backup.text)).toEqual(batch.questions.slice(1).map(({ text }) => text));

    const reload = await resume(request(interviewId, {}), { params: Promise.resolve({ id: interviewId }) });
    expect(await reload.json()).toMatchObject({ data: {
      status: "READY", organizationProfile, hybridVoice: { totalQuestions: strategy.slots.length },
      questions: [{ sequence: 1, prompt: batch.questions[0].text }],
    } });
    expect(await (await generate(request("generate", { interviewId }))).json()).toMatchObject(generated);
    expect(prepareBatch).toHaveBeenCalledOnce();
    expect(interviewSetupDestination({ interviewId, status: stored.status, preparationVersion: stored.preparationVersion ?? undefined }))
      .toBe(`/interviews/check?interview=${interviewId}`);
    expect(stored.voiceStartedAt).toBeNull();
    const clientId = "setup-test-tab";
    const claim = await takeover(request("takeover", { clientId }), { params: Promise.resolve({ id: interviewId }) });
    expect(claim.status).toBe(200);
    const opened = await voiceReady(request("voice/ready", { interviewId, clientId }));
    expect(opened.status).toBe(200);
    const { data: clock } = await opened.json();
    expect(Date.parse(clock.deadlineAt) - Date.parse(clock.startedAt)).toBe(900_000);

    const answer = {
      interviewId, userId: user.id, clientId,
      answerStatus: "answered" as const,
      transcript: "I tested import retries by replaying the same upload and verifying the output.",
    };
    for (let sequence = 1; sequence < strategy.slots.length; sequence++) {
      const result = await commitHybridVoiceTurn({ ...answer, sequence });
      expect(result).toMatchObject({ status: "ok", saved: true, turn: {
        stage: "assessment", nextQuestion: { sequence: sequence + 1, displayQuestion: batch.questions[sequence].text },
      } });
    }
    const open = await commitHybridVoiceTurn({ ...answer, sequence: strategy.slots.length });
    expect(open).toMatchObject({ status: "ok", turn: {
      stage: "conversation", nextQuestion: { sequence: strategy.slots.length + 1, displayQuestion: conversationPrompt },
    } });
    const close = await commitHybridVoiceTurn({ ...answer, sequence: strategy.slots.length + 1 });
    expect(close).toMatchObject({ status: "ok", turn: { done: true, nextQuestion: null } });
    const completed = await prisma.interview.findUniqueOrThrow({
      where: { id: interviewId }, include: { answer: true, reportGenerationJob: true },
    });
    expect(completed).toMatchObject({ status: "COMPLETED", reportGenerationJob: { status: "PENDING" } });
    const completedPlan = readHybridVoicePlan(completed.questions);
    if (!completedPlan) throw new Error("Expected the committed voice plan");
    expect(completedPlan.questions.at(-1)).toMatchObject({ displayQuestion: conversationPrompt, scored: false });
    expect(prepareHybridAssessment(completedPlan, completed.answer?.answers).evidence.map(({ question }) => question))
      .toEqual(batch.questions.map(({ text }) => text));
  } finally {
    vi.unstubAllEnvs();
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.$disconnect();
  }
}, 15_000);
