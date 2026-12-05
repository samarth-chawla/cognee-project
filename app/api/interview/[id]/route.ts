import { type NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db/prisma";
import { InterviewStatus } from "@prisma/client";
import { isVoiceSessionClockEnabled, voiceClockSnapshot } from "../../../../lib/interview/voice-clock";
import { getHybridVoiceSnapshot, hasHybridVoicePlan, isHybridVoiceEnabled, readHybridVoicePlan } from "../../../../lib/interview/hybrid-voice";
import {
  pendingVoiceQuestionIndex,
  readStoredAnswerSequences,
  readStoredVoiceQuestions,
  type StoredVoiceQuestion,
} from "../../../../lib/interview/voice-progress";

/** Statuses that can never be resumed — return INTERVIEW_NOT_RESUMABLE. */
const NON_RESUMABLE: InterviewStatus[] = [
  InterviewStatus.COMPLETED,
  InterviewStatus.FAILED,
  InterviewStatus.CANCELLED,
];

function toUiQuestion(interviewId: string, q: StoredVoiceQuestion, hybrid: boolean) {
  return {
    id: `${interviewId}-${q.sequence}`,
    sequence: q.sequence,
    type: q.category.toLowerCase(),
    prompt: q.displayQuestion,
    ttsTranscript: hybrid ? q.displayQuestion : q.ttsTranscript || q.displayQuestion,
    expectedPoints: !hybrid && q.expectedDiscussion ? [q.expectedDiscussion] : [],
    difficulty: q.difficulty.toLowerCase() || "medium",
  };
}

/**
 * GET /api/interview/[id]
 *
 * Loads an existing interview for resumption. Returns all fields the frontend
 * needs in a single response — no second fetch required.
 *
 * Rejects:
 *  - Interviews not owned by the authenticated user  → 404
 *  - Terminal statuses (COMPLETED, FAILED, CANCELLED) → 409 INTERVIEW_NOT_RESUMABLE
 *
 * The frontend uses `currentQuestionIndex` to advance the store to the first
 * unanswered question before mounting VoiceInterview (which reconnects Deepgram).
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { userId: clerkId } = await auth();
    if (!clerkId) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 },
      );
    }

    const user = await prisma.user.findUnique({
      where: { clerkId },
      select: { id: true },
    });
    if (!user) {
      return NextResponse.json(
        { success: false, error: "User not found" },
        { status: 404 },
      );
    }

    const { id: interviewId } = await params;

    const interview = await prisma.interview.findFirst({
      where: {
        id: interviewId,
        userId: user.id, // ownership enforced — never resume someone else's interview
      },
      include: { answer: true },
    });

    if (!interview) {
      return NextResponse.json(
        { success: false, error: "Interview not found" },
        { status: 404 },
      );
    }

    // ── Server-side resumability check ────────────────────────────────────
    // Rejects stale/completed interviews regardless of what the frontend says.
    if (NON_RESUMABLE.includes(interview.status)) {
      return NextResponse.json(
        {
          success: false,
          code: "INTERVIEW_NOT_RESUMABLE",
          status: interview.status,
        },
        { status: 409 },
      );
    }

    // ── Build UI-ready question list ──────────────────────────────────────
    const hybrid = hasHybridVoicePlan(interview.questions);
    const storedQuestions = readStoredVoiceQuestions(interview.questions);
    const uiQuestions = storedQuestions.map((q) =>
      toUiQuestion(interview.id, q, hybrid),
    );

    const currentQuestionIndex = pendingVoiceQuestionIndex(
      storedQuestions,
      readStoredAnswerSequences(interview.answer?.answers),
    );

    let hybridVoice;
    if (hybrid) {
      const plan = isHybridVoiceEnabled() ? readHybridVoicePlan(interview.questions) : null;
      if (!plan) {
        return NextResponse.json({ success: false, error: "Hybrid voice is unavailable" }, { status: 409 });
      }
      hybridVoice = getHybridVoiceSnapshot(plan, storedQuestions[currentQuestionIndex]?.sequence);
    }

    return NextResponse.json({
      success: true,
      data: {
        interviewId: interview.id,
        status: interview.status,
        role: interview.role,
        company: interview.customCompanyName ?? interview.company ?? "",
        difficulty: interview.difficulty,
        interviewType: interview.interviewType,
        ...(interview.preparationVersion != null && {
          organizationProfile: interview.organizationProfile,
          preparationVersion: interview.preparationVersion,
        }),
        createdAt: interview.createdAt.toISOString(),
        startedAt: interview.startedAt?.toISOString() ?? null,
        ...(isVoiceSessionClockEnabled() && { voiceClock: voiceClockSnapshot(interview, new Date()) }),
        ...(hybridVoice && { hybridVoice }),
        questions: uiQuestions,
        currentQuestionIndex,
      },
    });
  } catch (error) {
    console.error("[INTERVIEW_RESUME_ERROR]", error);
    return NextResponse.json(
      { success: false, error: "Failed to load interview" },
      { status: 500 },
    );
  }
}
