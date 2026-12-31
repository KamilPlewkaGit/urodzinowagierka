import type { TeamId } from "@/lib/types";

export const QUIZ_TITLE = "1 z 10 – podsumowanie 2026 roku";
export const QUIZ_LIVES = 5;
export const QUIZ_TEAM_REWARDS = { first: 15, second: 7 } as const;
export const QUIZ_CONTESTANTS = 10;
export const QUIZ_FINAL_LIMIT = 40;
export const QUIZ_POLL_INTERVAL_MS = 1_000;

export type QuizStage = "setup" | "ready" | "betting" | "closed" | "live" | "first" | "second" | "third" | "qualification-blocked" | "result" | "confirmed" | "settled" | "void";
export type QuizStep = "question" | "nominate" | "answer" | "buzz" | "review" | "advance";
export type QuizVerdict = "correct" | "wrong" | "timeout" | "no-buzz";
export type QuizTimerKind = "answer" | "nominate" | "buzz";
export type QuizQuestion = { id: number; category: string; question: string; answer: string; notes?: string[] };
export type QuizContestant = {
  id: number;
  nickname: string;
  teamId: TeamId;
  lives: number;
  correctFirst: number;
  eliminated: boolean;
  finalist: boolean;
  buzzerCorrect: number;
  points: number;
};

export type QuizBet<Target> = {
  target: Target;
  result: "pending" | "won" | "lost" | "refunded";
  payout: string;
};

type QuizPublicQuestion = Pick<QuizQuestion, "id" | "category" | "question"> & { revealedAnswer?: string };

export type IndividualQuizSnapshot = {
  mode: "individual";
  revision: string;
  runId: string | null;
  stage: QuizStage;
  step: QuizStep | null;
  contestants: QuizContestant[];
  firstCount: number;
  finalCount: number;
  controller: number | null;
  respondent: number | null;
  buzzerWinner: number | null;
  buzzerOpen: boolean;
  buzzerWindowId: string | null;
  mayBuzz: boolean;
  nominations: number[];
  timer: { kind: QuizTimerKind; endsAt: number } | null;
  serverTime: number;
  verdict: QuizVerdict | null;
  question: QuizPublicQuestion | null;
  winner: number | null;
  winnerOptions: number[];
  mayBet: boolean;
  bet: QuizBet<number> | null;
  admin?: {
    answer: string | null;
    notes: string[];
    remaining: number;
    bankError: string | null;
    canUndo: boolean;
    canFinishSurvival: boolean;
    canAnswerSelf: boolean;
    canCloseUnanswered: boolean;
    canNominationTimeout: boolean;
    canReveal: boolean;
    responseSeconds: number;
    nominationSeconds: number;
    buzzerSeconds: number;
    betCount: number;
  };
};

export type TeamQuizSnapshot = Pick<IndividualQuizSnapshot,
  "revision" | "runId" | "timer" | "serverTime" | "verdict" | "question" | "mayBet"> & {
  mode: "teams";
  stage: "setup" | "ready" | "betting" | "closed" | "live" | "result" | "confirmed" | "settled";
  step: "question" | "answer" | "review" | null;
  teams: { id: TeamId; lives: number; place?: number }[];
  respondingTeamId: TeamId | null;
  winnerTeamId: TeamId | null;
  bet: QuizBet<TeamId> | null;
  admin?: Pick<NonNullable<IndividualQuizSnapshot["admin"]>,
    "answer" | "notes" | "remaining" | "bankError" | "canUndo" | "canReveal" | "responseSeconds" | "betCount">;
};

export type QuizSnapshot = IndividualQuizSnapshot | TeamQuizSnapshot;
