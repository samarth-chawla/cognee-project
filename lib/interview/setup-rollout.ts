import { isHybridVoiceEnabled } from "./hybrid-voice";

export function configuredQuestionBudget(): number | null {
  const count = Number(process.env.COMPREHENSIVE_INTERVIEW_QUESTION_BUDGET);
  return process.env.ENABLE_COMPREHENSIVE_INTERVIEW_SETUP === "true" && Number.isInteger(count) && count >= 2 && count <= 20
    ? count
    : null;
}

export function comprehensiveSetupAvailable(): boolean {
  return configuredQuestionBudget() !== null && isHybridVoiceEnabled();
}
