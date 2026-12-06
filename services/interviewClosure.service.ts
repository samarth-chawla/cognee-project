import "server-only";

import { InterviewStatus, type Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { hasHybridVoicePlan } from "../lib/interview/hybrid-voice";

/** The caller holds the Interview row lock. Completion and the report job commit together. */
export async function closeLockedInterview(
  tx: Prisma.TransactionClient,
  interview: { id: string; userId: string; status: string; endedAt: Date | null; voiceDeadlineAt?: Date | null },
): Promise<string | null> {
  if (interview.status !== InterviewStatus.COMPLETED || !interview.endedAt) {
    const now = new Date();
    const completedAt = interview.voiceDeadlineAt && interview.voiceDeadlineAt < now ? interview.voiceDeadlineAt : now;
    await tx.interview.update({
      where: { id: interview.id },
      data: { status: InterviewStatus.COMPLETED, endedAt: interview.endedAt ?? completedAt },
    });
  }

  const report = await tx.report.findUnique({ where: { interviewId: interview.id }, select: { id: true } });
  if (report) return report.id;

  await tx.reportGenerationJob.createMany({
    data: [{ interviewId: interview.id, userId: interview.userId }],
    skipDuplicates: true,
  });
  return null;
}

type CloseResult =
  | { status: "closed"; reportId: string | null }
  | { status: "not_found" | "not_ready" | "client_mismatch" };

export async function closeInterviewAndQueueReport(input: {
  interviewId: string;
  userId: string;
  clientId?: string;
}): Promise<CloseResult> {
  return prisma.$transaction(async (tx): Promise<CloseResult> => {
    const [interview] = await tx.$queryRaw<Array<{
      id: string;
      userId: string;
      status: string;
      endedAt: Date | null;
      voiceDeadlineAt: Date | null;
      questions: Prisma.JsonValue;
      activeClientId: string | null;
    }>>`
      SELECT "id", "userId", "status", "endedAt", "voiceDeadlineAt", "questions", "questions"->>'activeClientId' AS "activeClientId"
      FROM "Interview" WHERE "id" = ${input.interviewId} AND "userId" = ${input.userId}
      FOR UPDATE
    `;
    if (!interview) return { status: "not_found" };
    const hybrid = hasHybridVoicePlan(interview.questions);
    if (hybrid && (!input.clientId || input.clientId !== interview.activeClientId)) {
      return { status: "client_mismatch" };
    }
    if (interview.status !== "READY" && interview.status !== "ONGOING" && interview.status !== "COMPLETED") {
      return { status: "not_ready" };
    }
    return {
      status: "closed",
      reportId: await closeLockedInterview(tx, { ...interview, voiceDeadlineAt: hybrid ? interview.voiceDeadlineAt : null }),
    };
  });
}
