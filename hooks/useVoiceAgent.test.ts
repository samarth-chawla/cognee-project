import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useInterviewStore } from "../store/useInterviewStore";
import { useVoiceAgentStore } from "../store/useVoiceAgentStore";
import { useVoiceAgent, type UseVoiceAgentReturn } from "./useVoiceAgent";
import type { AgentConnectionHandlers } from "../lib/deepgram/voice-agent/connection";
import { HYBRID_ANSWER_FUNCTION, INJECT_DELAY_MS, MIN_SILENCE_BEFORE_FUNCTION_MS, MIN_TURN_MS } from "../lib/deepgram/voice-agent/settings";
import { HYBRID_CLOSING_MS, VOICE_SESSION_DURATION_MS } from "../lib/interview/voice-clock";

const audio = vi.hoisted(() => ({ connection: vi.fn(), mic: vi.fn(), player: vi.fn() }));
vi.mock("@/lib/deepgram/voice-agent/connection", () => ({ AgentConnection: audio.connection }));
vi.mock("@/lib/deepgram/voice-agent/audio/mic-recorder", () => ({ MicRecorder: audio.mic }));
vi.mock("@/lib/deepgram/voice-agent/audio/pcm-player", () => ({ PcmPlayer: audio.player }));
vi.mock("@/lib/deepgram/voice-agent/question-text", () => import("../lib/deepgram/voice-agent/question-text"));
vi.mock("@/lib/deepgram/voice-agent/settings", () => import("../lib/deepgram/voice-agent/settings"));
vi.mock("@/store/useVoiceAgentStore", () => import("../store/useVoiceAgentStore"));
vi.mock("@/store/useInterviewStore", () => import("../store/useInterviewStore"));
vi.mock("@/lib/utils/constants", () => import("../lib/utils/constants"));
vi.mock("@/lib/utils/messages", () => import("../lib/utils/messages"));
vi.mock("@/types/voiceAgent", () => import("../types/voiceAgent"));

function renderVoiceHook() {
  const capture = vi.fn<(hook: UseVoiceAgentReturn) => void>();

  function HookProbe() {
    capture(useVoiceAgent());
    return null;
  }

  renderToString(createElement(HookProbe));
  return capture.mock.calls[0][0];
}

describe("voice session startup", () => {
  afterEach(() => {
    useInterviewStore.getState().reset();
    useVoiceAgentStore.getState().reset();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
    vi.useRealTimers();
  });

  it("hands off to report completion without requesting voice access when all answers were saved", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    useInterviewStore.getState().setCurrentIndex(1);
    const { start } = renderVoiceHook();
    const result = await start({
      id: "interview-fixture",
      questions: [{ sequence: 10, prompt: "How did you test this change?" }],
    });

    expect(result).toEqual({ ok: true });
    expect(useVoiceAgentStore.getState()).toMatchObject({ state: "WAIT_FOR_BACKEND", currentQuestion: 1, totalQuestions: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(audio.connection).not.toHaveBeenCalled();
    expect(audio.mic).not.toHaveBeenCalled();
    expect(audio.player).not.toHaveBeenCalled();
  });

  it("registers the clock once after SettingsApplied and usable microphone and speaker audio", async () => {
    let handlers: AgentConnectionHandlers | undefined;
    let playbackStateChanged: (() => void) | undefined;
    const player = {
      suspended: true,
      prepare: (onStateChange: () => void) => { playbackStateChanged = onStateChange; },
      clear: vi.fn(),
      dispose: vi.fn(),
    };
    audio.player.mockImplementation(function () { return player; });
    audio.mic.mockImplementation(function () {
      return { suspended: false, start: vi.fn().mockResolvedValue(undefined), stop: vi.fn() };
    });
    audio.connection.mockImplementation(function (options: AgentConnectionHandlers) {
      handlers = options;
      return {
        connect: vi.fn().mockResolvedValue(undefined),
        sendSettings: vi.fn(),
        sendInjectAgentMessage: vi.fn(),
        close: vi.fn(),
      };
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ success: true, data: { token: "fixture-token" } }))
      .mockResolvedValueOnce(Response.json({ success: true }));
    vi.stubGlobal("fetch", fetchMock);
    const { start, stop } = renderVoiceHook();

    try {
      expect(await start({
        id: "interview-fixture",
        questions: [{ sequence: 10, prompt: "How did you test this change?" }],
        clockEnabled: true,
      })).toEqual({ ok: true });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      handlers?.onMessage?.({ type: "SettingsApplied" });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      player.suspended = false;
      playbackStateChanged?.();
      playbackStateChanged?.();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenLastCalledWith("/api/interview/voice/ready", expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ interviewId: "interview-fixture", clientId: useInterviewStore.getState().clientId }),
      }));
    } finally {
      stop();
    }
  });

  it("waits for the server to commit a hybrid question before speaking or displaying it", async () => {
    vi.useFakeTimers();
    const startingTime = Date.now();
    let handlers: AgentConnectionHandlers | undefined;
    const socket = {
      connect: vi.fn().mockResolvedValue(undefined),
      sendSettings: vi.fn(), sendInjectAgentMessage: vi.fn(), sendFunctionCallResponse: vi.fn(),
      sendUpdatePrompt: vi.fn(), sendKeepAlive: vi.fn(), close: vi.fn(),
    };
    audio.connection.mockImplementation(function (options: AgentConnectionHandlers) {
      handlers = options;
      return socket;
    });
    audio.player.mockImplementation(function () {
      return { suspended: false, prepare: vi.fn(), clear: vi.fn(), dispose: vi.fn() };
    });
    audio.mic.mockImplementation(function () {
      return { suspended: false, start: vi.fn().mockResolvedValue(undefined), stop: vi.fn() };
    });

    let resolveAnswer!: (response: Response) => void;
    const saveResponse = new Promise<Response>((resolve) => { resolveAnswer = resolve; });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ success: true, data: { token: "fixture-token" } }))
      .mockResolvedValueOnce(Response.json({ success: true, data: {
        startedAt: new Date(startingTime).toISOString(),
        deadlineAt: new Date(startingTime + 900_000).toISOString(),
        serverNow: new Date(startingTime).toISOString(),
      } }))
      .mockRejectedValueOnce(new TypeError("response lost"))
      .mockReturnValueOnce(saveResponse);
    vi.stubGlobal("fetch", fetchMock);

    const { start, stop } = renderVoiceHook();
    const opening = "What led you to switch the billing service to webhooks?";
    const proposal = { afterSequence: 1, question: "How did you guard against duplicate delivery?", referenceId: null };
    const committed = "What did you record to detect duplicate webhooks?";
    const transcript = "We stored a payment identifier with each event so a second delivery could be detected before charging the customer.";
    const message = (value: Parameters<NonNullable<AgentConnectionHandlers["onMessage"]>>[0]) => handlers?.onMessage?.(value);

    try {
      expect(await start({
        id: "hybrid-fixture", clockEnabled: true, questions: [{ sequence: 1, prompt: opening }],
        hybridVoice: { version: 1, totalQuestions: 2, stage: "assessment", nextSlot: {
          afterSequence: 1, category: "Development", difficulty: "MEDIUM", skill: "Idempotency", evidence: [],
        } },
      })).toEqual({ ok: true });
      expect(socket.sendSettings).toHaveBeenCalledWith(expect.objectContaining({
        agent: expect.objectContaining({ think: expect.objectContaining({
          provider: expect.objectContaining({ model: "gpt-4o" }),
          functions: [expect.objectContaining({ name: HYBRID_ANSWER_FUNCTION })],
        }) }),
      }));

      message({ type: "SettingsApplied" });
      expect(socket.sendInjectAgentMessage).toHaveBeenCalledTimes(1);
      vi.setSystemTime(startingTime + MIN_TURN_MS);
      message({ type: "ConversationText", role: "user", content: transcript });
      vi.setSystemTime(Date.now() + MIN_SILENCE_BEFORE_FUNCTION_MS);
      message({ type: "FunctionCallRequest", functions: [{ id: "proposal-1", name: HYBRID_ANSWER_FUNCTION, arguments: JSON.stringify(proposal) }] });
      await vi.advanceTimersByTimeAsync(INJECT_DELAY_MS);

      const [endpoint, request] = fetchMock.mock.calls[2];
      expect(endpoint).toBe("/api/interview/voice/answer");
      expect(fetchMock.mock.calls[3]).toEqual(fetchMock.mock.calls[2]);
      expect(JSON.parse(request.body)).toMatchObject({ version: 1, sequence: 1, answerStatus: "answered", transcript, proposal });
      expect(socket.sendInjectAgentMessage).toHaveBeenCalledTimes(1);
      expect(useVoiceAgentStore.getState().activeQuestionText).toBe(opening);

      resolveAnswer(Response.json({ success: true, data: {
        done: false, index: 1, totalQuestions: 2, nextQuestion: { sequence: 2, displayQuestion: committed }, nextSlot: null,
      } }));
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.sendInjectAgentMessage).toHaveBeenLastCalledWith(expect.objectContaining({ message: committed }));
      expect(useVoiceAgentStore.getState()).toMatchObject({ activeQuestionText: committed, currentQuestion: 2, totalQuestions: 2 });

      message({ type: "ConversationText", role: "user", content: "Can you repeat that?" });
      expect(socket.sendInjectAgentMessage).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringContaining(committed) }));
      expect(fetchMock).toHaveBeenCalledTimes(4);

      handlers?.onClose?.(new Event("close") as CloseEvent);
      expect(useVoiceAgentStore.getState().state).toBe("ERROR");
      expect(socket.close).toHaveBeenCalledOnce();
      const injected = socket.sendInjectAgentMessage.mock.calls.length;
      message({ type: "SettingsApplied" });
      expect(socket.sendInjectAgentMessage).toHaveBeenCalledTimes(injected);
    } finally {
      stop();
    }
  });

  it("closes a resumed hybrid room during the closing window before creating a voice socket", async () => {
    const now = Date.now();
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ success: true, data: {
      done: true, index: 1, totalQuestions: 2, nextQuestion: null, nextSlot: null,
    } }));
    vi.stubGlobal("fetch", fetchMock);
    const { start, stop } = renderVoiceHook();

    try {
      expect(await start({
        id: "closing-fixture", clockEnabled: true, questions: [{ sequence: 1, prompt: "What alerted you to the timeout?" }],
        voiceClock: { startedAt: new Date(now - 895_000).toISOString(), deadlineAt: new Date(now + 5000).toISOString(), serverNow: new Date(now).toISOString() },
        hybridVoice: { version: 1, totalQuestions: 2, stage: "assessment", nextSlot: null },
      })).toEqual({ ok: true });
      await vi.waitFor(() => expect(useVoiceAgentStore.getState().state).toBe("WAIT_FOR_BACKEND"));
      expect(audio.connection).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe("/api/interview/voice/answer");
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ version: 1, sequence: 1, answerStatus: "time_limit", transcript: "" });
    } finally {
      stop();
    }
  });

  it("stops microphone and playback at the 15-minute deadline while the candidate is speaking", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    const initialMs = HYBRID_CLOSING_MS + 1250;
    const deadline = now + initialMs;
    const clock = { startedAt: new Date(deadline - VOICE_SESSION_DURATION_MS).toISOString(), deadlineAt: new Date(deadline).toISOString(), serverNow: new Date(now).toISOString() };
    let handlers: AgentConnectionHandlers | undefined;
    const socket = {
      connect: vi.fn().mockResolvedValue(undefined), sendSettings: vi.fn(), sendKeepAlive: vi.fn(),
      sendInjectAgentMessage: vi.fn(), close: vi.fn(),
    };
    const stopMic = vi.fn();
    const disposePlayback = vi.fn();
    audio.connection.mockImplementation(function (options: AgentConnectionHandlers) {
      handlers = options;
      return socket;
    });
    audio.player.mockImplementation(function () {
      return { suspended: false, prepare: vi.fn(), clear: vi.fn(), dispose: disposePlayback };
    });
    audio.mic.mockImplementation(function () {
      return { suspended: false, start: vi.fn().mockResolvedValue(undefined), stop: stopMic };
    });
    let resolveAnswer!: (response: Response) => void;
    const saveResponse = new Promise<Response>((resolve) => { resolveAnswer = resolve; });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ success: true, data: { token: "fixture-token" } }))
      .mockResolvedValueOnce(Response.json({ success: true, data: clock }))
      .mockReturnValueOnce(saveResponse);
    vi.stubGlobal("fetch", fetchMock);
    const { start, stop } = renderVoiceHook();

    try {
      expect(await start({
        id: "deadline-fixture", clockEnabled: true, voiceClock: clock,
        questions: [{ sequence: 1, prompt: "How did you catch the webhook timeout?" }],
        hybridVoice: { version: 1, totalQuestions: 2, stage: "assessment", nextSlot: null },
      })).toEqual({ ok: true });
      handlers?.onMessage?.({ type: "SettingsApplied" });
      handlers?.onMessage?.({ type: "UserStartedSpeaking" });
      await vi.advanceTimersByTimeAsync(initialMs - 1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(socket.close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(stopMic).toHaveBeenCalledOnce();
      expect(disposePlayback).toHaveBeenCalledOnce();
      expect(socket.close).toHaveBeenCalledOnce();
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toMatchObject({ answerStatus: "time_limit", transcript: "" });
      expect(useVoiceAgentStore.getState().clockRemainingSeconds).toBe(0);
      resolveAnswer(Response.json({ success: true, data: { done: true, index: 1, totalQuestions: 2, nextQuestion: null } }));
      await vi.advanceTimersByTimeAsync(0);
      expect(useVoiceAgentStore.getState().state).toBe("WAIT_FOR_BACKEND");
      expect(socket.sendInjectAgentMessage).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  });
});
