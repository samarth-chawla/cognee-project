BEGIN;

-- Some databases received these objects before they were in the migration history.
DO $$
BEGIN
    IF to_regtype('"PipelineExecutionStatus"') IS NULL THEN
        CREATE TYPE "PipelineExecutionStatus" AS ENUM ('PROCESSING', 'SUCCESS', 'FAILED', 'CANCELLED', 'ABANDONED');
    END IF;

    IF to_regtype('"PipelineAbortReason"') IS NULL THEN
        CREATE TYPE "PipelineAbortReason" AS ENUM ('USER_CANCELLED', 'REPORT_FAILED', 'STALE_TIMEOUT', 'PIPELINE_ERROR', 'INTERVIEW_FAILED', 'SYSTEM_SHUTDOWN');
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = '"InterviewPipelineUsage"'::regclass
          AND attname = 'pipelineStatus'
          AND atttypid = '"PipelineStatus"'::regtype
          AND NOT attisdropped
    ) THEN
        ALTER TABLE "InterviewPipelineUsage" ALTER COLUMN "pipelineStatus" DROP DEFAULT;
        ALTER TABLE "InterviewPipelineUsage" ALTER COLUMN "pipelineStatus" TYPE "PipelineExecutionStatus"
            USING (CASE "pipelineStatus"::text
                WHEN 'PENDING' THEN 'PROCESSING'
                WHEN 'SKIPPED' THEN 'CANCELLED'
                ELSE "pipelineStatus"::text
            END)::"PipelineExecutionStatus";
        ALTER TABLE "InterviewPipelineUsage" ALTER COLUMN "pipelineStatus" SET DEFAULT 'PROCESSING';
    END IF;

    -- Clean up the unused columns on fresh installs. Keep old telemetry if rows exist.
    IF NOT EXISTS (SELECT 1 FROM "InterviewPipelineUsage") THEN
        ALTER TABLE "InterviewPipelineUsage"
            DROP COLUMN IF EXISTS "resumeParsingAttemptCount",
            DROP COLUMN IF EXISTS "resumeParsingCompletedAt",
            DROP COLUMN IF EXISTS "resumeParsingDurationMs",
            DROP COLUMN IF EXISTS "resumeParsingFailureReason",
            DROP COLUMN IF EXISTS "resumeParsingLastError",
            DROP COLUMN IF EXISTS "resumeParsingProvider",
            DROP COLUMN IF EXISTS "resumeParsingRetryCount",
            DROP COLUMN IF EXISTS "resumeParsingStartedAt",
            DROP COLUMN IF EXISTS "resumeParsingStatus";
    END IF;
END $$;

ALTER TABLE "InterviewPipelineUsage"
    ADD COLUMN IF NOT EXISTS "deepgramCostEstimateUsd" DECIMAL(12,8) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "deepgramCostReconciledAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "pipelineAbortReason" "PipelineAbortReason",
    ADD COLUMN IF NOT EXISTS "pipelineCompletedBy" TEXT;

CREATE TABLE IF NOT EXISTS "DeepgramSession" (
    "id" TEXT NOT NULL,
    "interviewId" TEXT NOT NULL,
    "pipelineUsageId" TEXT,
    "userId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "connectionNumber" INTEGER NOT NULL DEFAULT 1,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "captureSource" TEXT NOT NULL DEFAULT 'client_welcome',
    "reconciledCostUsd" DECIMAL(12,8),
    "reconciledAt" TIMESTAMP(3),
    "unrecoverable" BOOLEAN NOT NULL DEFAULT false,
    "unrecoverableAt" TIMESTAMP(3),
    CONSTRAINT "DeepgramSession_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DeepgramSession_interviewId_fkey" FOREIGN KEY ("interviewId") REFERENCES "Interview"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DeepgramSession_pipelineUsageId_fkey" FOREIGN KEY ("pipelineUsageId") REFERENCES "InterviewPipelineUsage"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "DeepgramSession_requestId_key" ON "DeepgramSession"("requestId");
CREATE INDEX IF NOT EXISTS "DeepgramSession_interviewId_idx" ON "DeepgramSession"("interviewId");
CREATE INDEX IF NOT EXISTS "DeepgramSession_requestId_idx" ON "DeepgramSession"("requestId");
CREATE INDEX IF NOT EXISTS "DeepgramSession_reconciledAt_idx" ON "DeepgramSession"("reconciledAt");
CREATE INDEX IF NOT EXISTS "DeepgramSession_unrecoverable_idx" ON "DeepgramSession"("unrecoverable");

COMMIT;
