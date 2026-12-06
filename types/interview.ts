import type { ID } from "./index";
import type { VoiceSessionClock } from "@/lib/interview/voice-clock";
import type { HybridVoiceSnapshot } from "@/lib/interview/hybrid-voice";

export type InterviewStatus = "pending" | "in_progress" | "completed" | "aborted";
export type QuestionType = "behavioral" | "technical" | "system_design" | "coding";

export interface InterviewQuestion {
  id: ID;
  sequence: number;
  type: QuestionType;
  prompt: string;
  /** Natural-speech version for TTS — use this, never prompt/displayQuestion */
  ttsTranscript?: string;
  expectedPoints?: string[];
  difficulty?: "easy" | "medium" | "hard";
}

export interface Answer {
  sequence: number;
  text: string;
  audioUrl?: string;
  durationSec?: number;
  createdAt: string;
}

export interface Interview {
  id: ID;
  userId?: ID;
  role: string;
  status: InterviewStatus;
  /** Omitted when the voice clock pilot is disabled, null before voice is ready. */
  voiceClock?: VoiceSessionClock | null;
  hybridVoice?: HybridVoiceSnapshot;
  questions: InterviewQuestion[];
  answers: Answer[];
  createdAt: string;
  updatedAt: string;
}
