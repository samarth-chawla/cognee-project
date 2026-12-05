import { prepareHybridEnvelope, preparationSetupSchema } from "../prepared-interview";
import { planInterviewStrategy, type AssessmentCategory, type OrganizationProfile } from "../strategy";

export const preparedSetupFixture = preparationSetupSchema.parse({
  durationSeconds: 900,
  questionBudget: 2,
  resumeTextFingerprint: "a".repeat(64),
  strategy: planInterviewStrategy({
    organizationProfile: "STARTUP",
    role: "Backend Engineer",
    professionalExperienceMonths: 0,
    questionBudget: 2,
  }),
});

export const preparedBatchFixture = {
  questions: preparedSetupFixture.strategy.slots.map((slot, index) => ({
    sequence: slot.sequence,
    category: slot.category,
    intent: slot.intent,
    difficulty: "EASY",
    skill: index === 0 ? "Event delivery" : "Prioritization",
    text: index === 0
      ? "What led you to move the billing service from polling to webhooks?"
      : "How would you decide which rollout risk to address first?",
    expectedDiscussion: index === 0 ? "Describe the event delivery trade-off." : "Explain the prioritization criteria.",
    referenceId: index === 0 ? "resume-1" : null,
  })),
};

export function preparedReadyFixture() {
  return prepareHybridEnvelope(preparedSetupFixture, [
    { id: "resume-1", excerpt: "[project] Migrated billing from polling to webhooks.", kind: "resume" },
  ], preparedBatchFixture);
}

const technicalQuestions = {
  PRACTICAL_DEVELOPMENT: [
    "How would you verify that retrying an import does not create duplicate records?",
    "What would you inspect first if an API starts returning stale data after a deployment?",
  ],
  DSA: [
    "Which data structure would you use to track the ten busiest endpoints in a stream of requests?",
    "How would you explain the time complexity of finding a record by key in a balanced search tree?",
  ],
  FUNDAMENTALS: [
    "What could go wrong when two transactions each update a value based on the same earlier read?",
    "What determines whether a multicolumn database index can help a lookup on a single column?",
  ],
  SYSTEM_DESIGN: [
    "How would you keep a notification service responsive when its delivery provider slows down?",
    "How would you decide where to enforce a rate limit for a service with multiple replicas?",
  ],
  OWNERSHIP: [
    "How would you decide whether to pause a rollout after a small increase in failed requests?",
    "What would you communicate to a downstream team before changing an API contract?",
  ],
  SECURITY_RELIABILITY: [
    "What signal would you use to detect when a retry queue starts losing work?",
    "Where would you enforce tenant ownership in an API that returns stored documents?",
  ],
} satisfies Record<AssessmentCategory, string[]>;

export function technicalPreparedFixture(organizationProfile: Exclude<OrganizationProfile, "STARTUP">) {
  const strategy = planInterviewStrategy({
    organizationProfile, role: "Backend Engineer", professionalExperienceMonths: 36, questionBudget: 6,
  });
  const counts = new Map<AssessmentCategory, number>();
  const batch = { questions: strategy.slots.map(({ category, sequence, intent, difficulty }) => {
    const index = counts.get(category) ?? 0;
    counts.set(category, index + 1);
    return {
      category, sequence, intent, difficulty: difficulty.preferred,
      text: technicalQuestions[category][index], skill: intent.replaceAll("-", " "),
      expectedDiscussion: null, referenceId: null,
    };
  }) };
  return { strategy, batch };
}
