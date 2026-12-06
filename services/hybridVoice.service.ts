import "server-only";

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { readLockedInterviewAnswers, saveLockedInterviewAnswer } from "@/services/answer.service";
import { accumulateDeepgramAudio } from "@/services/pipelineUsage.service";
import { closeLockedInterview } from "@/services/interviewClosure.service";
import {
  chooseHybridConversationQuestion,
  chooseHybridQuestion,
  getHybridVoiceSnapshot,
  readHybridVoicePlan,
  type HybridAnswerStatus,
  type HybridSlotContext,
  type HybridVoicePlan,
  type HybridVoiceStage,
} from "../lib/interview/hybrid-voice";
import { HYBRID_ASSESSED_MIN_MS, HYBRID_CLOSING_MS } from "../lib/interview/voice-clock";
import { pendingVoiceQuestionIndex } from "../lib/interview/voice-progress";
import type { AdvanceTurnResult } from "./voiceInterview.service";

type HybridTurnInput = {
  interviewId: string;
  userId: string;
  clientId: string;
  sequence: number;
  transcript: string;
  durationSec?: number;
  answerStatus: HybridAnswerStatus;
  proposal?: unknown;
};

type HybridTurnResult =
  | { status: "ok"; saved: boolean; turn: HybridTurnSnapshot }
  | { status: "not_found" | "client_mismatch" | "conflict" };

type HybridTurnSnapshot = AdvanceTurnResult & { stage: HybridVoiceStage; nextSlot: HybridSlotContext | null };

function turnSnapshot(
  plan: HybridVoicePlan,
  index: number,
  question: HybridVoicePlan["questions"][number] | null,
): HybridTurnSnapshot {
  const { stage, nextSlot, totalQuestions } = getHybridVoiceSnapshot(plan, question?.sequence);
  return {
    done: question === null,
    index,
    totalQuestions,
    nextQuestion: question ? {
      sequence: question.sequence,
      category: question.category,
      difficulty: question.difficulty,
      displayQuestion: question.displayQuestion,
      ttsTranscript: question.displayQuestion,
    } : null,
    stage,
    nextSlot,
  };
}

/** Save the answer and its successor together, under the same lock used by takeover and voice-ready. */
export async function commitHybridVoiceTurn(input: HybridTurnInput): Promise<HybridTurnResult> {
  const result = await prisma.$transaction(async (tx): Promise<HybridTurnResult> => {
    const [interview] = await tx.$queryRaw<Array<{
      status: string;
      startedAt: Date | null;
      endedAt: Date | null;
      voiceDeadlineAt: Date | null;
      questions: Prisma.JsonObject | null;
      activeClientId: string | null;
    }>>`
      SELECT "status", "startedAt", "endedAt", "voiceDeadlineAt", "questions", "questions"->>'activeClientId' AS "activeClientId"
      FROM "Interview" WHERE "id" = ${input.interviewId} AND "userId" = ${input.userId}
      FOR UPDATE
    `;

    if (!interview) return { status: "not_found" };
    if (interview.status !== "READY" && interview.status !== "ONGOING" && interview.status !== "COMPLETED") return { status: "conflict" };
    if (interview.activeClientId !== input.clientId) return { status: "client_mismatch" };
    const plan = readHybridVoicePlan(interview.questions);
    const rawQuestions = interview.questions?.questions;
    if (!plan || !Array.isArray(rawQuestions) || !interview.voiceDeadlineAt) return { status: "conflict" };

    const answers = await readLockedInterviewAnswers(tx, input.interviewId);
    const pendingIndex = pendingVoiceQuestionIndex(plan.questions, answers.map(({ sequence }) => sequence));
    const pending = plan.questions[pendingIndex];

    if (answers.at(-1)?.sequence === input.sequence) {
      if (interview.status === "COMPLETED" && pending) return { status: "conflict" };
      return { status: "ok", saved: false, turn: turnSnapshot(plan, pendingIndex, pending ?? null) };
    }
    if (interview.status === "COMPLETED" || pending?.sequence !== input.sequence) return { status: "conflict" };

    const remainingMs = interview.voiceDeadlineAt.getTime() - Date.now();
    if (input.answerStatus === "time_limit" && remainingMs > HYBRID_CLOSING_MS) return { status: "conflict" };
    const answerStatus = remainingMs <= 0 ? "time_limit" : input.answerStatus;
    const transcript = answerStatus === "answered" ? input.transcript : "";
    const answer = { sequence: input.sequence, status: answerStatus, transcript };

    let nextQuestion;
    if (answerStatus !== "time_limit" && remainingMs >= HYBRID_ASSESSED_MIN_MS) {
      nextQuestion = chooseHybridQuestion({ ...input, plan, answerStatus, transcript }) ??
        chooseHybridConversationQuestion({ plan, sequence: input.sequence, remainingMs, answers: [...answers, answer] });
    }

    await saveLockedInterviewAnswer(tx, {
      ...input, transcript, duration: input.durationSec ?? 0,
    }, interview, answers, answerStatus);
    if (nextQuestion) {
      await tx.interview.update({
        where: { id: input.interviewId },
        data: { questions: { ...interview.questions, questions: [...rawQuestions, nextQuestion] } },
      });
    } else {
      await closeLockedInterview(tx, {
        id: input.interviewId, userId: input.userId, status: interview.status,
        endedAt: interview.endedAt, voiceDeadlineAt: interview.voiceDeadlineAt,
      });
    }

    return { status: "ok", saved: true, turn: turnSnapshot(plan, pendingIndex + 1, nextQuestion ?? null) };
  });

  if (result.status === "ok" && result.saved && input.durationSec) {
    await accumulateDeepgramAudio(input.interviewId, input.durationSec);
  }
  return result;
}
