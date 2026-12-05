BEGIN;

CREATE TYPE "OrganizationProfile" AS ENUM ('STARTUP', 'MID_SCALE', 'MNC');

ALTER TABLE "UserProfile"
    ADD COLUMN "preferredOrganizationProfile" "OrganizationProfile",
    ADD COLUMN "professionalExperienceMonths" INTEGER;

ALTER TABLE "Resume" ADD COLUMN "interviewBrief" JSONB;

ALTER TABLE "Interview"
    ADD COLUMN "organizationProfile" "OrganizationProfile",
    ADD COLUMN "preparationVersion" INTEGER,
    ADD COLUMN "preparationPlan" JSONB;

COMMIT;
