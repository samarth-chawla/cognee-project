export const VOICE_SESSION_DURATION_MS = 15 * 60 * 1000;
export const HYBRID_ASSESSED_MIN_MS = 60_000;
export const HYBRID_CONVERSATION_MIN_MS = 90_000;
export const HYBRID_CLOSING_MS = 10_000;

export interface VoiceSessionClock {
  startedAt: string;
  deadlineAt: string;
  serverNow: string;
}

export function voiceClockRemainingMs(clock: VoiceSessionClock): number {
  return Date.parse(clock.deadlineAt) - Date.parse(clock.serverNow);
}

export function isVoiceSessionClockEnabled() {
  return process.env.ENABLE_VOICE_SESSION_CLOCK === "true";
}

export function voiceClockSnapshot(time: { voiceStartedAt: Date | null; voiceDeadlineAt: Date | null }, now: Date): VoiceSessionClock | null {
  if (!time.voiceStartedAt || !time.voiceDeadlineAt) return null;
  return {
    startedAt: time.voiceStartedAt.toISOString(),
    deadlineAt: time.voiceDeadlineAt.toISOString(),
    serverNow: now.toISOString(),
  };
}
