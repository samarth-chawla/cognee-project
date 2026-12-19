import { beforeEach, describe, expect, it, vi } from "vitest";
import { evaluateInterview } from "./interviewEvaluation.service";
import { hybridReadyFixture } from "../lib/interview/__fixtures__/hybrid-ready";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  geminiComplete: vi.fn(),
  buildEvaluationPrompt: vi.fn(),
  recallHistoricalMemory: vi.fn(),
  markReportGenerationStart: vi.fn(),
  markReportGenerationSuccess: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({ prisma: { interview: { findFirst: mocks.findFirst } } }));
vi.mock("@/lib/ai", () => ({ parseJSON: JSON.parse }));
vi.mock("@/lib/ai/gemini", () => ({ geminiCompleteWithUsage: mocks.geminiComplete }));
vi.mock("@/lib/ai/prompts", () => ({
  buildEvaluationPrompt: mocks.buildEvaluationPrompt,
  evaluationSystemPrompt: "Evaluation system prompt",
}));
vi.mock("@/lib/ai/evaluationPromptBuilder", () => ({ buildHistoricalContextBlock: () => "" }));
vi.mock("@/services/cognee.service", () => ({
  EMPTY_HISTORICAL_CONTEXT: { count: 0 },
  recallHistoricalMemory: mocks.recallHistoricalMemory,
}));
vi.mock("@/lib/utils/company", () => ({
  resolveCompanyName: () => null,
  replaceCompanyPlaceholder: (text: string) => text,
}));
vi.mock("@/lib/cognee/logger", () => ({
  startTimer: () => 0,
  elapsed: () => 0,
  debug: vi.fn(),
  logEvaluationStart: vi.fn(),
  logEvaluationComplete: vi.fn(),
}));
vi.mock("@/lib/utils", () => ({ uid: () => "eval-fixture" }));
vi.mock("@/services/pipelineUsage.service", () => ({
  markReportGenerationStart: mocks.markReportGenerationStart,
  markReportGenerationSuccess: mocks.markReportGenerationSuccess,
  markReportGenerationFailed: vi.fn(),
  classifyFailureReason: vi.fn(),
}));
vi.mock("@/lib/ai/pricing", () => ({ sanitizeError: vi.fn() }));

const questions = [
  { sequence: 1, category: "Backend", difficulty: "MEDIUM", displayQuestion: "How did you handle duplicate events?", ttsTranscript: "Explain your approach to duplicate events.", expectedDiscussion: null },
  { sequence: 2, category: "Testing", difficulty: "MEDIUM", displayQuestion: "How did you test concurrent requests?", ttsTranscript: "Walk through your concurrency test.", expectedDiscussion: null },
  { sequence: 3, category: "Reliability", difficulty: "MEDIUM", displayQuestion: "How did you monitor failures?", ttsTranscript: "Describe your monitoring approach.", expectedDiscussion: null },
];
const answers = [
  { sequence: 2, transcript: "I used parallel requests against a test database.", duration: 22, confidence: null },
  { sequence: 1, transcript: "I recorded each event ID before processing it.", duration: 18, confidence: null },
];
const scores = {
  overallScore: 78,
  technicalScore: 80,
  communicationScore: 77,
  confidenceScore: 75,
  behavioralScore: 70,
  problemSolvingScore: 81,
  strengths: [],
  weaknesses: [],
  missingTopics: [],
  recommendations: [],
  questionFeedback: [],
};

const hybridFixture = hybridReadyFixture();
const completedHybrid = {
  ...hybridFixture,
  questions: [
    ...hybridFixture.questions,
    ...hybridFixture.voicePlan.slots.map((slot, index) => ({
      sequence: index + 2, category: slot.category, difficulty: slot.difficulty, skill: slot.skill,
      displayQuestion: slot.backup.text, ttsTranscript: slot.backup.text, expectedDiscussion: slot.expectedDiscussion,
    })),
    {
      sequence: 5, category: "Open conversation", difficulty: "EASY", origin: "conversation", scored: false,
      displayQuestion: hybridFixture.voicePlan.conversationPrompt, ttsTranscript: hybridFixture.voicePlan.conversationPrompt, expectedDiscussion: null,
    },
  ],
};
const hybridAnswers = [
  { sequence: 1, status: "answered", transcript: "A queue let us move the billing work out of request handling." },
  { sequence: 2, status: "skipped", transcript: "A skipped turn should stay out." },
  { sequence: 3, status: "time_limit", transcript: "An expired turn should stay out." },
  { sequence: 4, status: "answered", transcript: "I alerted billing support immediately." },
  { sequence: 5, status: "answered", transcript: "Private open conversation stays out of scoring." },
];
const hybridResults = [
  { sequence: 1, status: "assessed", evidenceQuote: "move the billing work out", feedback: "Explained why decoupling helped.", score: 90, communicationScore: 72, problemSolvingScore: 90 },
  { sequence: 4, status: "assessed", evidenceQuote: "I alerted billing support", feedback: "Named an appropriate first contact.", score: 70, communicationScore: null, problemSolvingScore: null },
];

describe("interview evaluation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.buildEvaluationPrompt.mockReturnValue("Candidate evaluation prompt");
    mocks.geminiComplete.mockResolvedValue({
      text: JSON.stringify(scores), model: "gemini-fixture", inputTokens: 30, outputTokens: 10, totalTokens: 40,
    });
  });

  it.each([
    ["legacy question array", questions],
    ["question envelope", { questions, activeClientId: "client-fixture" }],
  ])("pairs stored question text with the answer sequence for a %s", async (_format, storedQuestions) => {
    mocks.findFirst.mockResolvedValue({
      id: "interview-fixture",
      role: "Backend Engineer",
      questions: storedQuestions,
      answer: { answers: { answers } },
    });

    const result = await evaluateInterview({ interviewId: "interview-fixture", userId: "candidate-fixture", skipHistory: true });

    expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "interview-fixture", userId: "candidate-fixture" },
    }));
    expect(mocks.buildEvaluationPrompt).toHaveBeenCalledWith(expect.objectContaining({
      qa: [
        { question: questions[0], answer: answers[1] },
        { question: questions[1], answer: answers[0] },
        { question: questions[2], answer: undefined },
      ],
    }));
    expect(mocks.geminiComplete).toHaveBeenCalledWith("Evaluation system prompt", "Candidate evaluation prompt", { json: true });
    expect(mocks.recallHistoricalMemory).not.toHaveBeenCalled();
    expect(mocks.markReportGenerationSuccess).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ ...scores, id: "eval-fixture", interviewId: "interview-fixture" });
  });

  it("stops before calling Gemini if the owned interview is missing", async () => {
    mocks.findFirst.mockResolvedValue(null);

    await expect(evaluateInterview({ interviewId: "interview-fixture", userId: "other-user" })).rejects.toThrow("INTERVIEW_NOT_FOUND");

    expect(mocks.geminiComplete).not.toHaveBeenCalled();
    expect(mocks.markReportGenerationStart).not.toHaveBeenCalled();
  });

  it("dispatches hybrid scoring from persisted version and sends only committed assessable turns", async () => {
    mocks.findFirst.mockResolvedValue({ role: "Backend Engineer", questions: completedHybrid, answer: { answers: { answers: hybridAnswers } } });
    mocks.geminiComplete.mockResolvedValueOnce({ ...scores, text: JSON.stringify({ turns: hybridResults }) });

    const result = await evaluateInterview({ interviewId: "hybrid-fixture", userId: "candidate-fixture" });
    const evidence: { sequence: number; question: string; transcript: string }[] = JSON.parse(mocks.geminiComplete.mock.calls[0][1]).turns;
    expect(evidence.map(({ sequence }) => sequence)).toEqual([1, 4]);
    expect(evidence[0]).toMatchObject({ question: completedHybrid.questions[0].displayQuestion, transcript: hybridAnswers[0].transcript });
    expect(mocks.buildEvaluationPrompt).not.toHaveBeenCalled();
    expect(mocks.recallHistoricalMemory).not.toHaveBeenCalled();
    expect(result).toMatchObject({ overallScore: 80, technicalScore: 90, behavioralScore: 70, communicationScore: 72, confidenceScore: null });
    expect(result.assessment?.turns.map((turn) => turn.status)).toEqual(["assessed", "skipped", "time_limit", "assessed"]);
  });

  it("returns honest coverage without model usage when the only answer is low signal", async () => {
    mocks.findFirst.mockResolvedValue({ role: "Backend Engineer", questions: hybridFixture, answer: {
      answers: { answers: [{ sequence: 1, status: "answered", transcript: "Um, I don't know." }] },
    } });
    const result = await evaluateInterview({ interviewId: "hybrid-fixture", userId: "candidate-fixture" });
    expect(result).toMatchObject({ overallScore: null, technicalScore: null, strengths: [], weaknesses: [] });
    expect(result.assessment?.turns.map(({ status }) => status)).toEqual(["insufficient_evidence", "not_asked", "not_asked", "not_asked"]);
    expect(mocks.geminiComplete).not.toHaveBeenCalled();
    expect(mocks.markReportGenerationSuccess).toHaveBeenCalledWith("hybrid-fixture", null, expect.any(Number), expect.any(Number));
  });

  it("preserves a genuine zero for an assessed dimension but withholds overall for one assessed skill", async () => {
    mocks.findFirst.mockResolvedValue({ role: "Backend Engineer", questions: completedHybrid, answer: { answers: { answers: hybridAnswers } } });
    mocks.geminiComplete.mockResolvedValueOnce({ text: JSON.stringify({ turns: [
      { ...hybridResults[0], score: 0, problemSolvingScore: null }, { sequence: 4, status: "insufficient_evidence" },
    ] }) });
    const result = await evaluateInterview({ interviewId: "hybrid-fixture", userId: "candidate-fixture" });
    expect(result).toMatchObject({ overallScore: null, technicalScore: 0, behavioralScore: null, problemSolvingScore: null });
  });

  it("preserves valid ownership feedback and excludes its ineligible problem solving score", async () => {
    mocks.findFirst.mockResolvedValue({ role: "Backend Engineer", questions: completedHybrid, answer: { answers: { answers: hybridAnswers } } });
    mocks.geminiComplete.mockResolvedValueOnce({ text: JSON.stringify({ turns: [
      hybridResults[0], { ...hybridResults[1], problemSolvingScore: 50 },
    ] }) });
    const result = await evaluateInterview({ interviewId: "hybrid-fixture", userId: "candidate-fixture" });
    expect(result).toMatchObject({ overallScore: 80, behavioralScore: 70, problemSolvingScore: 90 });
    expect(result.assessment?.turns[3]).toMatchObject({ status: "assessed", score: 70 });
  });

  it("includes canonical security and reliability questions in the technical rubric", async () => {
    const plan = {
      ...completedHybrid,
      questions: completedHybrid.questions.map((question) => question.sequence === 1
        ? { ...question, category: "SECURITY_RELIABILITY" } : question),
    };
    mocks.findFirst.mockResolvedValue({ role: "Backend Engineer", questions: plan, answer: { answers: { answers: hybridAnswers } } });
    mocks.geminiComplete.mockResolvedValueOnce({ text: JSON.stringify({ turns: hybridResults }) });
    const result = await evaluateInterview({ interviewId: "hybrid-fixture", userId: "candidate-fixture" });
    expect(result).toMatchObject({ technicalScore: 90, problemSolvingScore: 90 });
  });

  it("validates a model response containing a bare array of assessment turns", async () => {
    mocks.findFirst.mockResolvedValue({ role: "Backend Engineer", questions: completedHybrid, answer: { answers: { answers: hybridAnswers } } });
    mocks.geminiComplete.mockResolvedValueOnce({ text: JSON.stringify(hybridResults) });
    const result = await evaluateInterview({ interviewId: "hybrid-fixture", userId: "candidate-fixture" });
    expect(result).toMatchObject({ overallScore: 80, technicalScore: 90, behavioralScore: 70 });
  });

  it.each([
    [{ ...hybridResults[0], evidenceQuote: "unrelated quote" }, hybridResults[1]],
    [{ ...hybridResults[0], score: 101 }, hybridResults[1]],
    [hybridResults[0], hybridResults[0]],
    [hybridResults[0], { ...hybridResults[1], sequence: 5 }],
  ])("rejects unsupported, fabricated or out-of-range model data %#", async (...turns) => {
    mocks.findFirst.mockResolvedValue({ role: "Backend Engineer", questions: completedHybrid, answer: { answers: { answers: hybridAnswers } } });
    mocks.geminiComplete.mockResolvedValueOnce({ text: JSON.stringify({ turns }) });
    await expect(evaluateInterview({ interviewId: "hybrid-fixture", userId: "candidate-fixture" })).rejects.toThrow();
    expect(mocks.markReportGenerationSuccess).not.toHaveBeenCalled();
  });
});
