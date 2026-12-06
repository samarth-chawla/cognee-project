import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { createInterviewSession } from "@/services/interview.service";
import { success, failure, errorResponse, unauthorized, handleZodError } from "@/lib/utils/api";
import { prisma } from "@/lib/db/prisma";
import { getWindowLabel } from "@/lib/config/limits";
import { ActiveInterviewError } from "@/lib/errors/ActiveInterviewError";
import { startInterviewSchema } from "@/lib/validations/interview-setup";

export async function POST(request: NextRequest) {
  try {
    const { userId: clerkId } = await auth();

    if (!clerkId) {
      return unauthorized();
    }

    const user = await prisma.user.findUnique({
      where: { clerkId },
      select: { id: true },
    });

    if (!user) {
      return failure("User not found", 404);
    }

    const body = await request.json();
    
    const parsed = startInterviewSchema.safeParse(body);
    if (!parsed.success) {
      return handleZodError(parsed.error);
    }

    const interview = await createInterviewSession({
      ...parsed.data,
      userId: user.id,
    });

    return success({
      interviewId: interview.id,
      status: interview.status,
      ...(interview.preparationVersion != null && {
        organizationProfile: interview.organizationProfile,
        preparationVersion: interview.preparationVersion,
      }),
    });

  } catch (error) {
    // ── Business-logic errors (expected control flow) ─────────────────────
    if (error instanceof ActiveInterviewError) {
      return NextResponse.json(
        {
          success: false,
          code: error.code,              // "ACTIVE_INTERVIEW_EXISTS"
          interviewId: error.interviewId,
          status: error.status,          // "PENDING"|"GENERATING"|"READY"|"ONGOING"
          ...(error.preparationVersion !== null && { preparationVersion: error.preparationVersion, voiceStarted: error.voiceStarted }),
        },
        { status: 409 },
      );
    }
    const message = error instanceof Error ? error.message : "";
    if (message === "COMPREHENSIVE_SETUP_UNAVAILABLE") {
      return failure("Comprehensive interview setup is not available", 503);
    }
    if (message === "INTERVIEW_LIMIT_REACHED") {
      return new Response(JSON.stringify({
        success: false,
        code: "INTERVIEW_LIMIT_REACHED",
        message: `You have reached the interview limit for this ${getWindowLabel()}.`,
        remaining: 0
      }), {
        status: 429,
        headers: { "Content-Type": "application/json" }
      });
    }
    if (message === "PROFILE_NOT_FOUND") {
      return failure("Profile not found", 404);
    }
    if (message === "RESUME_NOT_FOUND") {
      return failure("Parsed resume not found", 404);
    }
    if (message === "INTERVIEW_CONFIG_INCOMPLETE") {
      return failure("Interview configuration is incomplete", 400);
    }
    return errorResponse(error, "Failed to create interview session");
  }
}
