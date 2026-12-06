import { z } from "zod";
import { allowsQuestionInSlot, hybridQuestionText, questionKey, readHybridVoicePlan } from "./hybrid-voice";
import { ASSESSMENT_CATEGORIES, matchesAssessmentSlot, ORGANIZATION_PROFILES } from "./strategy";
import { VOICE_SESSION_DURATION_MS } from "./voice-clock";

const difficulty = z.enum(["EASY", "MEDIUM", "HARD"]);
const slotSchema = z.object({
  sequence: z.number().int().positive(),
  category: z.enum(ASSESSMENT_CATEGORIES),
  intent: z.string().min(1).max(80),
  required: z.boolean(),
  difficulty: z.object({ min: difficulty, max: difficulty, preferred: difficulty }),
});

export const preparationSetupSchema = z.object({
  durationSeconds: z.literal(VOICE_SESSION_DURATION_MS / 1000),
  questionBudget: z.number().int().min(2).max(20),
  resumeTextFingerprint: z.string().regex(/^[a-f\d]{64}$/),
  strategy: z.object({
    organizationProfile: z.enum(ORGANIZATION_PROFILES),
    policyVersion: z.literal(1),
    role: z.string().min(1),
    roleFamily: z.string(),
    experience: z.object({
      band: z.enum(["FRESHER", "EARLY_CAREER", "INTERMEDIATE", "EXPERIENCED", "SENIOR"]).nullable(),
      guidance: z.string(),
    }),
    slots: z.array(slotSchema).min(2).max(20),
  }),
  // The lease belongs to one attempt and lets another process recover after expiry.
  generationClaim: z.object({ id: z.string(), expiresAt: z.number() }).optional(),
}).refine(({ strategy, questionBudget }) =>
  strategy.slots.length === questionBudget &&
  strategy.slots.every((slot, index) => slot.sequence === index + 1 &&
    matchesAssessmentSlot(slot, { ...slot, difficulty: slot.difficulty.preferred }) &&
    (strategy.organizationProfile !== "STARTUP" || slot.category !== "DSA")),
);

type PreparationSetup = z.infer<typeof preparationSetupSchema>;

export type PreparationEvidence = {
  id: string;
  excerpt: string;
  kind: "resume" | "job" | "assessed_practice" | "assessed_strength" | "assessed_observation";
  category?: string;
};

const batchSchema = z.object({
  questions: z.array(z.object({
    sequence: z.number().int().positive(),
    category: z.enum(ASSESSMENT_CATEGORIES),
    intent: z.string(),
    difficulty,
    skill: z.string().trim().min(1).max(80),
    text: hybridQuestionText,
    expectedDiscussion: z.string().trim().min(1).max(300).nullable(),
    referenceId: z.string().nullable(),
  }).strict()).min(2).max(20),
  conversationPrompt: z.unknown().optional(),
}).strict();

export function prepareHybridEnvelope(setup: PreparationSetup, evidence: PreparationEvidence[], data: unknown) {
  const parsed = batchSchema.safeParse(data);
  const slots = setup.strategy.slots;
  if (!parsed.success || parsed.data.questions.length !== slots.length) return null;

  const keys = new Set<string>();
  const questions = parsed.data.questions.map((question, index) => {
    const slot = slots[index];
    const key = questionKey(question.text);
    const applicable = evidence.filter(({ category }) => !category || category === slot.category);
    const source = applicable.find(({ id }) => id === question.referenceId);
    if (question.sequence !== slot.sequence || !matchesAssessmentSlot(slot, question) ||
        !allowsQuestionInSlot(question.text, slot.category) || keys.has(key) ||
        (question.referenceId !== null && !source)) return null;
    keys.add(key);
    return { question, evidence: [...new Set(source ? [source, ...applicable] : applicable)].slice(0, 4)
      .map(({ id, excerpt }) => ({ id, excerpt })) };
  });
  const opening = questions[0]?.question;
  if (!opening || questions.some((item) => item === null)) return null;

  const conversation = hybridQuestionText.safeParse(parsed.data.conversationPrompt);
  const conversationPrompt = conversation.success && !keys.has(questionKey(conversation.data)) &&
    allowsQuestionInSlot(conversation.data, "conversation") ? conversation.data : null;
  const envelope = {
    questions: [{
      sequence: slots[0].sequence,
      category: opening.category,
      difficulty: opening.difficulty,
      displayQuestion: opening.text,
      ttsTranscript: opening.text,
      skill: opening.skill,
      expectedDiscussion: opening.expectedDiscussion,
      origin: "opening",
      ...(opening.referenceId !== null && { referenceId: opening.referenceId }),
    }],
    voicePlan: {
      version: 1 as const,
      strategyVersion: String(setup.strategy.policyVersion),
      organizationProfile: setup.strategy.organizationProfile,
      experienceBand: setup.strategy.experience.band,
      durationSeconds: setup.durationSeconds,
      ...(conversationPrompt && { conversationPrompt }),
      slots: questions.slice(1).flatMap((item) => item ? [{
        category: item.question.category,
        difficulty: item.question.difficulty,
        skill: item.question.skill,
        expectedDiscussion: item.question.expectedDiscussion,
        evidence: item.evidence,
        backup: { text: item.question.text, referenceId: item.question.referenceId },
      }] : []),
    },
  };
  return readHybridVoicePlan(envelope) ? envelope : null;
}

const fallbackQuestions = {
  PRACTICAL_DEVELOPMENT: [
    "What would you test first after changing an existing feature?",
    "How would you isolate a bug that only occurs with a particular input?",
  ],
  FUNDAMENTALS: [
    "How would you decide which constraints to enforce when storing a record?",
    "Why could two operations reading and writing the same value produce an incorrect result?",
  ],
  DSA: [
    "Which data structure would you choose to check whether each incoming ID has already been seen?",
    "How would you reason about the memory cost of keeping a lookup table as the input grows?",
  ],
  SYSTEM_DESIGN: [
    "How would you keep a service responsive when one of its dependencies becomes slow?",
    "What trade-off would you consider before adding a cache in front of a data store?",
  ],
  OWNERSHIP: [
    "How would you decide what to deliver first when a project falls behind schedule?",
    "How would you communicate a change that affects another team's work?",
  ],
  SECURITY_RELIABILITY: [
    "How would you check that a user can access only the records they own?",
    "What signal would help you detect that a background task is failing?",
  ],
} satisfies Record<(typeof ASSESSMENT_CATEGORIES)[number], string[]>;

export function prepareFallbackEnvelope(setup: PreparationSetup) {
  // The curated questions cover early and intermediate depth. Other setups need a batch.
  const counts = new Map<string, number>();
  const questions = setup.strategy.slots.map(({ sequence, category, intent }) => {
    const index = counts.get(category) ?? 0;
    counts.set(category, index + 1);
    return {
      sequence, category, intent, difficulty: "EASY", skill: intent.replaceAll("-", " "),
      text: fallbackQuestions[category][index], expectedDiscussion: null, referenceId: null,
    };
  });
  return prepareHybridEnvelope(setup, [], { questions });
}
