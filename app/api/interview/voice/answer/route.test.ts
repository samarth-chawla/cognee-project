import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { hybridReadyFixture } from "../../../../../lib/interview/__fixtures__/hybrid-ready";

const { auth, accumulateDeepgramAudio, schedule } = vi.hoisted(() => ({ auth: vi.fn(), accumulateDeepgramAudio: vi.fn(), schedule: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (original) => ({ ...await original<typeof import("next/server")>(), after: schedule }));
vi.mock("@clerk/nextjs/server", () => ({ auth }));
vi.mock("@/lib/db/prisma", () => import("../../../../../lib/db/prisma"));
vi.mock("@/lib/db", () => import("../../../../../lib/db/prisma"));
vi.mock("@/lib/interview/hybrid-voice", () => import("../../../../../lib/interview/hybrid-voice"));
vi.mock("@/services/answer.service", () => import("../../../../../services/answer.service"));
vi.mock("@/services/hybridVoice.service", () => import("../../../../../services/hybridVoice.service"));
vi.mock("@/services/interviewClosure.service", () => import("../../../../../services/interviewClosure.service"));
vi.mock("@/services/reportJob.service", () => ({ processReportJobs: vi.fn() }));
vi.mock("@/services/voiceInterview.service", () => import("../../../../../services/voiceInterview.service"));
vi.mock("@/services/pipelineUsage.service", () => ({ accumulateDeepgramAudio, abortPipeline: vi.fn() }));
vi.mock("@/services/report.service", () => ({ getReport: vi.fn() }));

it.runIf(process.env.RUN_LOCAL_HYBRID_VOICE_TEST === "true")(
  "commits one hybrid successor per answer and survives retries, takeover, and expiry in Docker",
  async () => {
    process.loadEnvFile(".env.local");
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (url.hostname !== "127.0.0.1" || url.port !== "55432" || url.pathname !== "/clutchly_owner_b") {
      throw new Error("The local Owner B Docker database is required for this test");
    }

    vi.stubEnv("ENABLE_VOICE_SESSION_CLOCK", "true");
    vi.stubEnv("ENABLE_HYBRID_VOICE_PILOT", "true");
    const { prisma } = await import("../../../../../lib/db/prisma");
    const { POST: commitAnswer } = await import("./route");
    const { POST: takeover } = await import("../../[id]/takeover/route");
    const { GET: resume } = await import("../../[id]/route");
    const { POST: finish } = await import("../../end/route");
    const { POST: cancel } = await import("../../cancel/route");
    const key = randomUUID();
    const user = await prisma.user.create({ data: { clerkId: key, email: `${key}@example.test` } });

    try {
      const fixture = hybridReadyFixture();
      const interview = await prisma.interview.create({
        data: {
          userId: user.id, role: "Backend Engineer", status: "READY", questions: fixture,
          voiceStartedAt: new Date(), voiceDeadlineAt: new Date(Date.now() + 900_000),
        },
      });
      const url = `http://localhost/api/interview/${interview.id}`;
      const params = Promise.resolve({ id: interview.id });
      const answerRequest = (body: Record<string, unknown>) => new NextRequest("http://localhost/api/interview/voice/answer", {
        method: "POST",
        body: JSON.stringify({ interviewId: interview.id, ...body }),
      });
      const question = "How did you handle duplicate webhook deliveries arriving at the same time?";
      const first = {
        version: 1, clientId: "tab-a", sequence: 1, transcript: "Two deliveries sometimes arrived at once.",
        answerStatus: "answered", durationSec: 17, proposal: { afterSequence: 1, question, referenceId: null },
      };

      auth.mockResolvedValue({ userId: "different-user" });
      expect((await commitAnswer(answerRequest(first))).status).toBe(404);
      auth.mockResolvedValue({ userId: user.clerkId });
      expect((await commitAnswer(answerRequest({ sequence: 1, transcript: "Legacy payload" }))).status).toBe(409);
      expect((await commitAnswer(answerRequest({ ...first, sequence: 2 }))).status).toBe(409);
      expect((await commitAnswer(answerRequest({ ...first, answerStatus: "time_limit" }))).status).toBe(409);

      const concurrent = await Promise.all([commitAnswer(answerRequest(first)), commitAnswer(answerRequest(first))]);
      expect(concurrent.map((response) => response.status)).toEqual([200, 200]);
      const [firstResult, duplicate] = await Promise.all(concurrent.map((response) => response.json()));
      expect(firstResult).toEqual(duplicate);
      expect(firstResult.data.nextQuestion).toMatchObject({ sequence: 2, displayQuestion: question, ttsTranscript: question });
      expect(firstResult.data.nextQuestion).not.toHaveProperty("expectedDiscussion");
      expect(accumulateDeepgramAudio).toHaveBeenCalledTimes(1);

      const claim = await takeover(new Request(`${url}/takeover`, {
        method: "POST", body: JSON.stringify({ clientId: "tab-b" }),
      }), { params });
      expect(claim.status).toBe(200);
      const snapshot = await (await resume(new NextRequest(url), { params })).json();
      expect(snapshot.data).toMatchObject({ currentQuestionIndex: 1, hybridVoice: { totalQuestions: 4, nextSlot: { afterSequence: 2 } } });
      expect(snapshot.data.questions[1]).toMatchObject({ prompt: question, expectedPoints: [] });

      const second = { ...first, sequence: 2, transcript: "", answerStatus: "skipped", durationSec: 0 };
      expect((await commitAnswer(answerRequest(second))).status).toBe(403);
      const cancelFrom = (clientId: string) => cancel(new NextRequest(`${url}/cancel`, {
        method: "POST", body: JSON.stringify({ interviewId: interview.id, clientId }),
      }));
      expect((await cancelFrom("tab-a")).status).toBe(409);
      const fallback = await commitAnswer(answerRequest({ ...second, clientId: "tab-b" }));
      expect(fallback.status).toBe(200);
      expect((await fallback.json()).data.nextQuestion.displayQuestion).toBe(fixture.voicePlan.slots[1].backup.text);

      const deadline = new Date(Date.now() - 1000);
      await prisma.interview.update({ where: { id: interview.id }, data: { voiceDeadlineAt: deadline } });
      const late = await commitAnswer(answerRequest({ ...first, clientId: "tab-b", sequence: 3, durationSec: 0 }));
      expect(late.status).toBe(200);
      expect((await late.json()).data).toMatchObject({ done: true, nextQuestion: null });

      const persisted = await prisma.interview.findUniqueOrThrow({ where: { id: interview.id }, include: { answer: true } });
      expect(persisted.questions).toMatchObject({ activeClientId: "tab-b", questions: [
        { sequence: 1, origin: "opening" },
        { sequence: 2, origin: "adaptive", displayQuestion: question, basedOnAnswerSequence: 1 },
        { sequence: 3, origin: "backup", referenceId: "jd-delivery" },
      ] });
      expect(persisted.answer?.answers).toMatchObject({ answers: [
        { sequence: 1, status: "answered", transcript: first.transcript },
        { sequence: 2, status: "skipped", transcript: "" },
        { sequence: 3, status: "time_limit", transcript: "" },
      ] });
      expect(persisted).toMatchObject({ status: "COMPLETED", endedAt: deadline });
      expect(await prisma.reportGenerationJob.count({ where: { interviewId: interview.id } })).toBe(1);
      expect((await cancelFrom("tab-b")).status).toBe(200);
      const replay = await commitAnswer(answerRequest({ ...first, clientId: "tab-b", sequence: 3 }));
      expect(replay.status).toBe(200);
      expect((await replay.json()).data).toMatchObject({ done: true, nextQuestion: null });

      const legacy = await prisma.interview.create({
        data: { userId: user.id, role: "Backend Engineer", status: "READY", questions: fixture.questions },
      });
      const legacyParams = { params: Promise.resolve({ id: legacy.id }) };
      const legacyUrl = `http://localhost/api/interview/${legacy.id}`;
      const legacyClaim = await takeover(new Request(`${legacyUrl}/takeover`, {
        method: "POST", body: JSON.stringify({ clientId: "legacy-tab" }),
      }), legacyParams);
      expect(legacyClaim.status).toBe(200);
      const legacySnapshot = await (await resume(new NextRequest(legacyUrl), legacyParams)).json();
      expect(legacySnapshot.data).not.toHaveProperty("hybridVoice");
      expect(legacySnapshot.data.questions[0].prompt).toBe(fixture.questions[0].displayQuestion);
      const legacyAnswer = await commitAnswer(answerRequest({ interviewId: legacy.id, sequence: 1, transcript: "A legacy answer." }));
      expect(legacyAnswer.status).toBe(200);
      expect((await legacyAnswer.json()).data).toMatchObject({ done: true, totalQuestions: 1 });

      const openInterview = await prisma.interview.create({
        data: {
          userId: user.id, role: "Backend Engineer", status: "READY", questions: fixture,
          voiceStartedAt: new Date(), voiceDeadlineAt: new Date(Date.now() + 900_000),
        },
      });
      for (const sequence of [1, 2, 3, 4]) {
        const response = await commitAnswer(answerRequest({
          ...first, interviewId: openInterview.id, sequence, proposal: undefined, durationSec: 0,
        }));
        expect(response.status).toBe(200);
        if (sequence === 4) expect((await response.json()).data).toMatchObject({
          totalQuestions: 4, stage: "conversation", nextSlot: null,
          nextQuestion: { sequence: 5, displayQuestion: fixture.voicePlan.conversationPrompt },
        });
      }
      const openUrl = `http://localhost/api/interview/${openInterview.id}`;
      const openParams = { params: Promise.resolve({ id: openInterview.id }) };
      const openSnapshot = await (await resume(new NextRequest(openUrl), openParams)).json();
      expect(openSnapshot.data).toMatchObject({ currentQuestionIndex: 4, hybridVoice: { stage: "conversation", totalQuestions: 4 } });

      const openAnswer = await commitAnswer(answerRequest({ ...first, interviewId: openInterview.id, sequence: 5, durationSec: 0 }));
      expect((await openAnswer.json()).data).toMatchObject({ done: true, nextQuestion: null });
      const openRecord = await prisma.interview.findUniqueOrThrow({ where: { id: openInterview.id }, include: { answer: true } });
      expect(openRecord.questions).toMatchObject({ questions: expect.arrayContaining([
        expect.objectContaining({ sequence: 5, origin: "conversation", scored: false }),
      ]) });
      expect(openRecord.answer?.answers).toMatchObject({ answers: expect.arrayContaining([
        expect.objectContaining({ sequence: 5, transcript: first.transcript }),
      ]) });
      const requestEnd = (clientId: string) => finish(new NextRequest(`${openUrl}/end`, {
        method: "POST", body: JSON.stringify({ interviewId: openInterview.id, clientId }),
      }));
      expect((await requestEnd("former-tab")).status).toBe(409);
      const repeatedClose = await Promise.all([requestEnd("tab-a"), requestEnd("tab-a")]);
      expect(repeatedClose.map((response) => response.status)).toEqual([200, 200]);
      expect(await prisma.reportGenerationJob.count({ where: { interviewId: openInterview.id } })).toBe(1);

      const tooLate = await prisma.interview.create({
        data: {
          userId: user.id, role: "Backend Engineer", status: "READY", questions: fixture,
          voiceStartedAt: new Date(Date.now() - 920_000), voiceDeadlineAt: new Date(Date.now() - 20_000),
        },
      });
      const pastDeadline = await commitAnswer(answerRequest({ ...first, interviewId: tooLate.id, durationSec: 0 }));
      expect((await pastDeadline.json()).data).toMatchObject({ done: true, nextQuestion: null });
      const expiredRecord = await prisma.interview.findUniqueOrThrow({ where: { id: tooLate.id }, include: { answer: true } });
      expect(expiredRecord.startedAt).toBeNull();
      expect(expiredRecord.answer?.answers).toMatchObject({ answers: [{ sequence: 1, status: "time_limit", transcript: "" }] });
    } finally {
      vi.unstubAllEnvs();
      await prisma.user.delete({ where: { id: user.id } });
      await prisma.$disconnect();
    }
  },
);
