import type { NextRequest } from "next/server";
import { currentUser } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db/prisma";

import { isDeepgramConfigured } from "@/lib/deepgram/client";
import { createDeepgramToken } from "@/services/deepgram.service";
import { success, failure, unauthorized } from "@/lib/utils/api";
import { markDeepgramStart } from "@/services/pipelineUsage.service";
import { hasHybridVoicePlan } from "@/lib/interview/hybrid-voice";

const AGENT_TOKEN_TTL_SECONDS = 300;

export async function GET(request: NextRequest) {
  try {
    const user = await currentUser();
    if (!user) {
      return unauthorized();
    }

    if (!isDeepgramConfigured()) {
      return failure("Deepgram is not configured", 501);
    }

    const { searchParams } = new URL(request.url);
    const interviewId = searchParams.get("interviewId");
    const clientId = searchParams.get("clientId");

    if (interviewId) {
      // Ownership: tokens are only minted against the caller's own interview,
      // so pipeline usage can't be recorded on someone else's interview.
      const dbUser = await prisma.user.findUnique({
        where: { clerkId: user.id },
        select: { id: true },
      });
      const interview = dbUser
        ? await prisma.interview.findFirst({
            where: { id: interviewId, userId: dbUser.id },
            select: { status: true, questions: true, voiceDeadlineAt: true },
          })
        : null;
      if (!interview) {
        return failure("Interview not found", 404);
      }
      if (interview.status !== "READY" && interview.status !== "ONGOING") {
        return failure("Interview is no longer open for voice", 409);
      }
      const questions = interview.questions;
      const hybrid = hasHybridVoicePlan(questions);
      const activeClientId = questions && typeof questions === "object" && "activeClientId" in questions
        ? questions.activeClientId : null;
      const clientMismatch = hybrid
        ? !clientId || activeClientId !== clientId
        : activeClientId && clientId && activeClientId !== clientId;
      if (clientMismatch) {
        return failure("Session taken over by another device", 403);
      }
      if (hybrid && interview.voiceDeadlineAt && interview.voiceDeadlineAt.getTime() <= Date.now()) {
        return failure("The 15-minute interview limit has been reached", 409);
      }
    }

    const token = await createDeepgramToken(AGENT_TOKEN_TTL_SECONDS);

    if (interviewId) {
      await markDeepgramStart(interviewId);
    }

    return success(token);
  } catch (reason) {
    const message =
      reason instanceof Error ? reason.message : "Failed to create Deepgram token";
    return failure(message, 500);
  }
}
