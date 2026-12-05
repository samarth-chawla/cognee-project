import { z } from "zod";
import { HYBRID_CONVERSATION_MIN_MS, isVoiceSessionClockEnabled } from "./voice-clock";

export const hybridQuestionText = z.string().trim().min(12).max(280)
  .refine((text) => /^[^?\r\n<>]+\?$/.test(text), "Expected one plain-text question");
const evidenceId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,59}$/);

const slotSchema = z.object({
  category: z.string().trim().min(1).max(60),
  difficulty: z.enum(["EASY", "MEDIUM", "HARD"]),
  skill: z.string().trim().min(1).max(80),
  expectedDiscussion: z.string().trim().min(1).max(300).nullable(),
  evidence: z.array(z.object({ id: evidenceId, excerpt: z.string().trim().min(1).max(280) })).max(4),
  backup: z.object({ text: hybridQuestionText, referenceId: evidenceId.nullable() }),
});

const planSchema = z.object({
  voicePlan: z.object({
    version: z.literal(1),
    slots: z.array(slotSchema).min(1).max(19),
    conversationPrompt: hybridQuestionText.optional(),
  }),
  questions: z.array(z.object({
    sequence: z.number().int().positive(),
    displayQuestion: hybridQuestionText,
    ttsTranscript: z.string(),
    category: z.string().min(1),
    difficulty: z.enum(["EASY", "MEDIUM", "HARD"]),
    expectedDiscussion: z.string().nullable(),
    skill: z.string().trim().min(1).max(80).optional(),
    origin: z.string().optional(),
    scored: z.boolean().optional(),
  })).min(1).max(21),
});

const proposalSchema = z.object({
  afterSequence: z.number().int().positive(),
  question: hybridQuestionText,
  referenceId: z.union([evidenceId, z.null()]),
}).strict();

export type HybridVoicePlan = z.infer<typeof planSchema>;
export type HybridAnswerStatus = "answered" | "skipped" | "no_response" | "time_limit";
export type HybridVoiceStage = "assessment" | "conversation";
export type HybridSlotContext = {
  afterSequence: number;
  category: string;
  difficulty: string;
  skill: string;
  evidence: { id: string; excerpt: string }[];
};

export type HybridVoiceSnapshot = { version: 1; totalQuestions: number; stage: HybridVoiceStage; nextSlot: HybridSlotContext | null };

export function hasSubstantiveHybridAnswer(transcript: string): boolean {
  const text = transcript.normalize("NFKC").toLowerCase().replace(/[’']/g, "");
  const words = text.replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(/\s+/).filter(Boolean);
  const fillers = new Set(["um", "uh", "erm", "hmm", "mm", "ah", "well"]);
  const answer = words.filter((word) => !fillers.has(word)).join(" ");
  return Boolean(answer) && !/^(?:i (?:dont|do not) know|i am not sure|im not sure|not sure|no idea|i cant remember|i cannot remember|i dont remember|i have no idea)(?: (?:sorry|really|honestly))?$/.test(answer);
}

export function hasHybridVoicePlan(value: unknown): boolean {
  return typeof value === "object" && value !== null && "voicePlan" in value;
}

export function isHybridVoiceEnabled(): boolean {
  return process.env.ENABLE_HYBRID_VOICE_PILOT === "true" && isVoiceSessionClockEnabled();
}

export function questionKey(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function allowsQuestionInSlot(text: string, category: string) {
  if (category.toUpperCase() === "DSA") return true;
  const algorithm = /\b(?:binary search|depth[- ]first search|breadth[- ]first search|merge sort|quick ?sort|reverse a linked list|dynamic programming|two[- ]sum)\b/i;
  const dedicatedExercise = /\b(?:write|implement|code|design)\b[^?]{0,55}\b(?:algorithm|sorting function|linked list|binary tree)\b|\b(?:given|given only) (?:an?|the) (?:array|string|list|tree|graph)\b[^?]{0,90}\b(?:find|return|sort|reverse|count)\b/i;
  return !dedicatedExercise.test(text) && !(algorithm.test(text) && /\b(?:algorithm|implement|write|code|solve|complexity|explain)\b/i.test(text));
}

export function readHybridVoicePlan(value: unknown): HybridVoicePlan | null {
  const parsed = planSchema.safeParse(value);
  if (!parsed.success) return null;

  const plan = parsed.data;
  if (!plan.questions.every((question, index) => question.sequence === index + 1)) return null;

  const assessmentCount = plan.voicePlan.slots.length + 1;
  const conversation = plan.questions[assessmentCount];
  if (plan.questions.length > assessmentCount + 1) return null;
  if (plan.questions.slice(0, assessmentCount).some(({ origin, scored }) => origin === "conversation" || scored === false)) return null;
  if (conversation && (conversation.origin !== "conversation" || conversation.scored !== false || conversation.displayQuestion !== plan.voicePlan.conversationPrompt)) return null;

  const backupKeys = new Set([questionKey(plan.questions[0].displayQuestion)]);
  for (const slot of plan.voicePlan.slots) {
    const evidenceIds = new Set(slot.evidence.map(({ id }) => id));
    const key = questionKey(slot.backup.text);
    if (backupKeys.has(key) || evidenceIds.size !== slot.evidence.length || !allowsQuestionInSlot(slot.backup.text, slot.category)) return null;
    if (slot.backup.referenceId !== null && !evidenceIds.has(slot.backup.referenceId)) return null;
    backupKeys.add(key);
  }
  const openPrompt = plan.voicePlan.conversationPrompt;
  if (openPrompt && (backupKeys.has(questionKey(openPrompt)) || !allowsQuestionInSlot(openPrompt, "conversation"))) return null;
  return plan;
}

export function getHybridVoiceSnapshot(plan: HybridVoicePlan, currentSequence: number | undefined): HybridVoiceSnapshot {
  const slot = currentSequence ? plan.voicePlan.slots[currentSequence - 1] : undefined;
  return {
    version: 1,
    totalQuestions: plan.voicePlan.slots.length + 1,
    stage: currentSequence === plan.voicePlan.slots.length + 2 ? "conversation" : "assessment",
    nextSlot: slot && currentSequence ? {
      afterSequence: currentSequence,
      category: slot.category,
      difficulty: slot.difficulty,
      skill: slot.skill,
      evidence: slot.evidence,
    } : null,
  };
}

export function chooseHybridQuestion(input: {
  plan: HybridVoicePlan;
  sequence: number;
  proposal?: unknown;
  answerStatus: HybridAnswerStatus;
  transcript: string;
}) {
  const { plan, sequence, proposal, answerStatus, transcript } = input;
  const slot = plan.voicePlan.slots[sequence - 1];
  if (!slot) return null;

  const parsed = proposalSchema.safeParse(proposal);
  const candidate = parsed.success ? parsed.data : null;
  const key = candidate ? questionKey(candidate.question) : "";
  const useProposal = answerStatus === "answered" && hasSubstantiveHybridAnswer(transcript) && candidate !== null && candidate.afterSequence === sequence &&
    (candidate.referenceId === null || slot.evidence.some(({ id }) => id === candidate.referenceId)) &&
    allowsQuestionInSlot(candidate.question, slot.category) &&
    !plan.questions.some((question) => questionKey(question.displayQuestion) === key) &&
    !plan.voicePlan.slots.some(({ backup }) => questionKey(backup.text) === key) &&
    (!plan.voicePlan.conversationPrompt || questionKey(plan.voicePlan.conversationPrompt) !== key);
  const text = useProposal ? candidate.question : slot.backup.text;

  return {
    sequence: sequence + 1,
    category: slot.category,
    difficulty: slot.difficulty,
    displayQuestion: text,
    ttsTranscript: text,
    expectedDiscussion: slot.expectedDiscussion,
    skill: slot.skill,
    origin: useProposal ? "adaptive" : "backup",
    referenceId: useProposal ? candidate.referenceId : slot.backup.referenceId,
    basedOnAnswerSequence: useProposal && candidate.referenceId === null ? sequence : null,
  };
}

export function chooseHybridConversationQuestion(input: {
  plan: HybridVoicePlan;
  sequence: number;
  remainingMs: number;
  answers: readonly { sequence: number; status?: HybridAnswerStatus; transcript: string }[];
}) {
  const { plan, sequence, remainingMs, answers } = input;
  const text = plan.voicePlan.conversationPrompt;
  const assessedCount = plan.voicePlan.slots.length + 1;
  if (!text || sequence !== assessedCount || plan.questions.length !== assessedCount || remainingMs < HYBRID_CONVERSATION_MIN_MS) return null;
  const assessedAnswers = new Set(answers.filter(({ status, transcript }) =>
    status === "answered" && hasSubstantiveHybridAnswer(transcript),
  ).map((answer) => answer.sequence));
  if (!plan.questions.slice(0, assessedCount).every((question) => assessedAnswers.has(question.sequence))) return null;

  return {
    sequence: sequence + 1,
    category: "Open conversation",
    difficulty: "EASY" as const,
    displayQuestion: text,
    ttsTranscript: text,
    expectedDiscussion: null,
    origin: "conversation",
    scored: false as const,
  };
}
