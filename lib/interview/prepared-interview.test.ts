import { describe, expect, it } from "vitest";
import { preparedBatchFixture, preparedReadyFixture, preparedSetupFixture } from "./__fixtures__/prepared-ready";
import { chooseHybridConversationQuestion, chooseHybridQuestion, readHybridVoicePlan } from "./hybrid-voice";
import { prepareFallbackEnvelope, prepareHybridEnvelope } from "./prepared-interview";

describe("prepared interview handoff", () => {
  it("hands the opening and backup to the existing voice runtime", () => {
    const fixture = preparedReadyFixture();
    const plan = readHybridVoicePlan(fixture);
    expect(fixture?.voicePlan).toMatchObject({ organizationProfile: "STARTUP", durationSeconds: 900, strategyVersion: "1" });
    expect(plan?.questions).toHaveLength(1);
    expect(plan?.voicePlan.slots).toHaveLength(1);
    expect(plan?.questions[0].ttsTranscript).toBe(plan?.questions[0].displayQuestion);
    if (!plan) throw new Error("Expected a valid plan");
    const turn = chooseHybridQuestion({ plan, sequence: 1, answerStatus: "skipped", transcript: "" });
    expect(turn).toMatchObject({ sequence: 2, category: "OWNERSHIP", origin: "backup", difficulty: "EASY" });
  });

  it.each([
    { category: "DSA" },
    { sequence: 3 },
    { difficulty: "HARD" },
    { referenceId: "unknown" },
    { text: "Can you solve this using dynamic programming and explain its time complexity?" },
    { text: "Given an array of integers, return the two positions whose values sum to a target?" },
    { text: "What did you change? Why did you choose it?" },
    { text: preparedBatchFixture.questions[0].text.toUpperCase() },
  ])("rejects a backup that violates the setup contract (%j)", (change) => {
    const [opening, backup] = preparedBatchFixture.questions;
    const result = prepareHybridEnvelope(preparedSetupFixture, [], {
      questions: [{ ...opening, referenceId: null }, { ...backup, ...change }],
    });
    expect(result).toBeNull();
  });

  it("uses the same exclusion when evaluating a live proposal", () => {
    const plan = readHybridVoicePlan(preparedReadyFixture());
    if (!plan) throw new Error("Expected a valid plan");
    const turn = chooseHybridQuestion({
      plan, sequence: 1, answerStatus: "answered", transcript: "I tested concurrent submissions before rollout.",
      proposal: { afterSequence: 1, question: "Given an array of integers, return indices for a matching pair?", referenceId: null },
    });
    expect(turn?.origin).toBe("backup");
  });

  it("provides validated curated questions at supported depth", () => {
    expect(readHybridVoicePlan(prepareFallbackEnvelope(preparedSetupFixture))).not.toBeNull();
  });

  it("prepares an optional unscored conversation for an engaged candidate with time left", () => {
    const conversationPrompt = "What would you change if you led that migration again?";
    const questions = preparedBatchFixture.questions.map((question) => ({ ...question, referenceId: null }));
    const plan = readHybridVoicePlan(prepareHybridEnvelope(preparedSetupFixture, [], { questions, conversationPrompt }));
    expect(plan?.voicePlan.conversationPrompt).toBe(conversationPrompt);
    if (!plan) throw new Error("Expected a valid plan");
    const first = { sequence: 1, status: "answered" as const, transcript: "I designed and tested delivery retries." };
    const backup = chooseHybridQuestion({ plan, sequence: 1, answerStatus: "answered", transcript: first.transcript });
    if (!backup) throw new Error("Expected a backup");
    plan.questions.push(backup);
    const answers = [first, { ...first, sequence: 2 }];
    const input = { plan, sequence: 2, remainingMs: 120_000, answers };
    expect(chooseHybridConversationQuestion(input)).toMatchObject({ sequence: 3, displayQuestion: conversationPrompt, scored: false });
    expect(chooseHybridConversationQuestion({ ...input, remainingMs: 30_000 })).toBeNull();
    expect(chooseHybridConversationQuestion({ ...input, answers: [first, { ...answers[1], status: "skipped" }] })).toBeNull();
  });

  it.each([
    preparedBatchFixture.questions[0].text.toUpperCase(),
    "Given an array of integers, return the two positions whose values sum to a target?",
    ["What would you change in a later rollout?"],
  ])("drops an invalid optional conversation without discarding prepared assessment", (conversationPrompt) => {
    const questions = preparedBatchFixture.questions.map((question) => ({ ...question, referenceId: null }));
    const plan = readHybridVoicePlan(prepareHybridEnvelope(preparedSetupFixture, [], { questions, conversationPrompt }));
    expect(plan).not.toBeNull();
    expect(plan?.voicePlan.conversationPrompt).toBeUndefined();
  });
});
