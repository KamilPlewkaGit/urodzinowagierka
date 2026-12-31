import "server-only";

import { randomInt, randomUUID } from "node:crypto";

import { getQuizBank, quizReview, quizSearchText } from "@/lib/one-z-ten-bank";
import { QUIZ_CONTESTANTS, QUIZ_FINAL_LIMIT, QUIZ_LIVES, type IndividualQuizSnapshot, type QuizBet, type QuizContestant, type QuizQuestion, type QuizStage, type QuizStep, type QuizTimerKind, type QuizVerdict, type TeamQuizSnapshot } from "@/lib/one-z-ten-types";
import type { QuizCommand } from "@/lib/one-z-ten-validation";
import type { TeamId } from "@/lib/types";

export class QuizConflict extends Error {}

type QuizMember = Pick<QuizContestant, "id" | "nickname" | "teamId">;
type TurnMode = "first" | "opening" | "designated" | "race" | "self" | "rebound" | "solo";
type Turn = {
  question: QuizQuestion;
  mode: TurnMode;
  respondent: number | null;
  buzzerWinner: number | null;
  buzzerOpen: boolean;
  buzzerWindowId: string | null;
  revealed: boolean;
  verdict: QuizVerdict | null;
};

type Play = {
  stage: QuizStage;
  step: QuizStep | null;
  contestants: QuizContestant[];
  firstCount: number;
  finalCount: number;
  firstNomination: boolean;
  controller: number | null;
  controlHistory: number[];
  nextRespondent: number | null;
  nextMode: TurnMode;
  turn: Turn | null;
  timer: { kind: QuizTimerKind; endsAt: number } | null;
  survivalWinner: number | null;
  winnerOptions: number[];
  winner: number | null;
};

type QuizRun = {
  runId: string;
  sourceVersion: string;
  queue: number[];
  used: number[];
  extra: QuizQuestion[];
  roster: QuizMember[];
};

export type StoredQuiz = QuizRun & {
  mode?: never;
  settings: Record<QuizTimerKind, number>;
  play: Play;
  undo: Play | null;
};

type TeamPlay = Pick<TeamQuizSnapshot, "stage" | "step" | "timer" | "teams" | "respondingTeamId" | "winnerTeamId"> & {
  turn: Pick<Turn, "question" | "revealed" | "verdict"> | null;
};

export type StoredTeamQuiz = QuizRun & {
  mode: "teams";
  responseSeconds: number;
  play: TeamPlay;
  undo: TeamPlay | null;
};

function requireQuiz(condition: unknown, message = "Ta czynność jest niedostępna na obecnym etapie."): asserts condition {
  if (!condition) throw new QuizConflict(message);
}

export async function makeTeamQuiz(teamIds: TeamId[], roster: QuizMember[]): Promise<StoredTeamQuiz> {
  const bank = await getQuizBank().catch(() => { throw new QuizConflict("Sprawdź plik banku pytań. Wymagane są 104 poprawne pytania i 18 kategorii."); });
  const queue = bank.items.map(({ id }) => id);
  for (let index = queue.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [queue[index], queue[other]] = [queue[other], queue[index]];
  }
  return {
    mode: "teams", runId: randomUUID(), sourceVersion: bank.version, queue, used: [], extra: [], roster,
    responseSeconds: 3,
    play: {
      stage: "ready", step: null, teams: teamIds.map((id) => ({ id, lives: QUIZ_LIVES })),
      respondingTeamId: null, winnerTeamId: null, turn: null, timer: null,
    },
    undo: null,
  };
}

function activePlayers(play: Play) {
  return play.contestants.filter((player) => !player.eliminated && (!["third", "result", "confirmed", "settled"].includes(play.stage) || player.finalist));
}

function nominateTargets(play: Play) {
  if (play.step !== "nominate") return [];
  const available = activePlayers(play).filter(({ id }) => id !== play.controller);
  const secondHalf = available.filter(({ id }) => play.contestants.findIndex((player) => player.id === id) >= 5);
  return (play.stage === "second" && play.firstNomination && secondHalf.length ? secondHalf : available).map(({ id }) => id);
}

function nextSeat(play: Play, after: number | null) {
  const index = play.contestants.findIndex(({ id }) => id === after);
  const order = [...play.contestants.slice(index + 1), ...play.contestants.slice(0, index + 1)];
  return order.find((player) => !player.eliminated)?.id ?? null;
}

function endFinal(play: Play, addBonus: boolean) {
  if (addBonus) {
    for (const player of activePlayers(play)) player.points += 10 * player.lives;
  }
  const finalists = activePlayers(play);
  const score = Math.max(...finalists.map(({ points }) => points));
  play.winnerOptions = play.survivalWinner === null
    ? finalists.filter(({ points }) => points === score).map(({ id }) => id)
    : [play.survivalWinner];
  play.stage = "result";
  play.step = null;
  play.timer = null;
}

function setControl(play: Play, id: number) {
  play.controller = id;
  play.controlHistory = [...play.controlHistory.filter((previous) => previous !== id), id];
}

function loseLife(player: QuizContestant, stage: QuizStage) {
  player.lives--;
  if (stage !== "first" && player.lives === 0) player.eliminated = true;
}

function beginFinal(play: Play) {
  play.stage = "third";
  for (const player of activePlayers({ ...play, stage: "second" })) {
    player.finalist = true;
    player.points = player.lives;
    player.lives = QUIZ_LIVES;
  }
  play.controller = null;
  play.controlHistory = [];
  play.nextMode = "race";
  play.nextRespondent = null;
  play.step = "question";
  play.turn = null;
}

function advanceReview(state: StoredQuiz) {
  const { play } = state;
  const remaining = activePlayers(play);
  const turn = play.turn;
  if (play.stage === "first" && play.firstCount === 20) {
    if (remaining.length < 3) {
      play.stage = "qualification-blocked";
      play.step = null;
      return;
    }
    if (remaining.length === 3) beginFinal(play);
    else {
      play.stage = "second";
      play.nextMode = "opening";
      play.nextRespondent = nextSeat(play, null);
      play.turn = null;
      play.step = "question";
    }
  } else if (play.stage === "second" && remaining.length === 3) {
    beginFinal(play);
  } else if (play.stage === "third" && (play.finalCount === QUIZ_FINAL_LIMIT || remaining.length === 0)) {
    endFinal(play, play.finalCount === QUIZ_FINAL_LIMIT);
  } else if (play.stage === "third" && remaining.length === 1) {
    play.step = "question";
    play.nextMode = "solo";
    play.nextRespondent = remaining[0].id;
  } else if (play.stage === "first") {
    play.step = "question";
    play.nextRespondent = play.contestants[play.firstCount % QUIZ_CONTESTANTS].id;
  } else if (play.controller !== null) {
    play.step = "nominate";
  } else {
    play.step = "question";
    if (play.stage === "second") play.nextRespondent = nextSeat(play, turn?.respondent ?? play.nextRespondent);
    else { play.nextMode = "race"; play.nextRespondent = null; }
  }
  state.undo = null;
}

function canBuzz(play: Play, playerId: number) {
  return play.stage === "third" && play.step === "buzz" && play.turn?.buzzerOpen === true &&
    activePlayers(play).some(({ id }) => id === playerId);
}

function judgeQuiz(state: StoredQuiz, verdict: Exclude<QuizVerdict, "no-buzz">) {
  const { play } = state;
  const turn = play.turn;
  const contestant = play.contestants.find(({ id }) => id === turn?.respondent);
  requireQuiz(turn && contestant && play.step === "answer" && !contestant.eliminated);
  state.undo = structuredClone({ ...play, timer: null });
  const correct = verdict === "correct";
  if (!correct) loseLife(contestant, play.stage);
  if (play.stage === "first") {
    if (correct) contestant.correctFirst++;
    if (play.firstCount >= QUIZ_CONTESTANTS && contestant.correctFirst === 0) contestant.eliminated = true;
    play.firstCount++;
  } else if (play.stage === "second" && correct) {
    setControl(play, contestant.id);
  } else if (play.stage === "third") {
    if (correct) {
      contestant.points += turn.mode === "self" ? 20 : 10;
      if (turn.mode === "race") {
        contestant.buzzerCorrect++;
        if (contestant.buzzerCorrect === 3) setControl(play, contestant.id);
      } else if (turn.mode !== "solo") setControl(play, contestant.id);
    }
    const survivors = activePlayers(play);
    if (survivors.length === 1) play.survivalWinner ??= survivors[0].id;
    if (!correct && turn.mode === "self") {
      play.controller = null;
      if (survivors.length > 1) {
        play.turn = { ...turn, mode: "rebound", respondent: null, buzzerWinner: null, buzzerWindowId: null, verdict: null };
        play.timer = null;
        play.step = "buzz";
        return;
      }
    }
  }
  turn.verdict = verdict;
  play.step = "review";
  play.timer = null;
}

function timerKind(play: Play): QuizTimerKind | null {
  if (play.step === "answer") return "answer";
  if (play.step === "nominate") return "nominate";
  if (play.step === "buzz" && play.turn?.buzzerOpen) return "buzz";
  return null;
}

async function drawQuestion(state: StoredQuiz) {
  const { play } = state;
  requireQuiz(play.step === "question" && (play.stage !== "third" || play.finalCount < QUIZ_FINAL_LIMIT));
  const question = await takeQuestion(state);
  if (play.stage === "third") play.finalCount++;
  play.turn = {
    question, mode: play.nextMode, respondent: play.nextRespondent,
    buzzerWinner: null, buzzerOpen: false, buzzerWindowId: null, revealed: false, verdict: null,
  };
  state.undo = null;
  play.step = play.nextMode === "race" ? "buzz" : "answer";
}

async function takeQuestion(state: QuizRun) {
  const id = state.queue[state.used.length];
  requireQuiz(id !== undefined, "Pula się skończyła. Prowadzący może zatwierdzić dodatkowe pytania.");
  let question = state.extra.find((row) => row.id === id);
  if (!question) {
    const bank = await getQuizBank().catch(() => null);
    requireQuiz(bank?.version === state.sourceVersion, "Bank źródłowy zmienił się podczas gry. Przywróć wersję pliku z chwili rozpoczęcia.");
    question = bank.byId.get(id);
  }
  requireQuiz(question, "Brakuje pytania zapisanego w kolejce.");
  state.used.push(id);
  return question;
}

async function addQuestions(state: QuizRun, items: QuizQuestion[]) {
  const bank = await getQuizBank().catch(() => null);
  requireQuiz(bank?.version === state.sourceVersion, "Przywróć pierwotną wersję źródła, zanim dodasz pytania.");
  requireQuiz(state.extra.length + items.length <= 1040, "Osiągnięto limit 1040 dodatkowych pytań.");
  const ids = new Set(state.queue);
  const texts = new Set([...bank.items, ...state.extra].map(({ question }) => quizSearchText(question)));
  for (const item of items) {
    const key = quizSearchText(item.question);
    requireQuiz(!ids.has(item.id) && !texts.has(key), "Dodatkowe pytania mają powtórzony identyfikator lub treść.");
    ids.add(item.id);
    texts.add(key);
  }
  state.extra.push(...items);
  state.queue.push(...items.map(({ id }) => id));
}

export async function changeQuiz(state: StoredQuiz | null, command: QuizCommand, now: number) {
  requireQuiz(state);
  const next = structuredClone(state);
  const { play } = next;
  switch (command.action) {
    case "open-betting":
      requireQuiz(play.stage === "ready");
      play.stage = "betting";
      break;
    case "close-betting":
      requireQuiz(play.stage === "betting");
      play.stage = "closed";
      break;
    case "start":
      requireQuiz(["ready", "betting", "closed"].includes(play.stage));
      play.stage = "first";
      play.step = "question";
      play.nextRespondent = play.contestants[0].id;
      break;
    case "show":
      await drawQuestion(next);
      break;
    case "start-timer": {
      const kind = timerKind(play);
      requireQuiz(kind);
      play.timer = { kind, endsAt: now + next.settings[kind] * 1000 };
      break;
    }
    case "stop-timer":
      requireQuiz(play.timer);
      play.timer = null;
      break;
    case "timer-settings":
      requireQuiz(!["settled", "void"].includes(play.stage));
      next.settings = { answer: command.response, nominate: command.nomination, buzz: command.buzzer };
      break;
    case "nominate":
    case "self":
      requireQuiz(play.step === "nominate" && play.controller !== null);
      if (command.action === "self") {
        requireQuiz(play.stage === "third");
        play.nextRespondent = play.controller;
        play.nextMode = "self";
      } else {
        requireQuiz("playerId" in command && nominateTargets(play).includes(command.playerId), "Wskaż uprawnionego zawodnika z listy.");
        play.nextRespondent = command.playerId;
        play.nextMode = "designated";
        play.firstNomination = false;
      }
      play.step = "question";
      play.timer = null;
      break;
    case "nomination-timeout": {
      requireQuiz(play.stage === "second" && play.step === "nominate" && play.controller !== null);
      const controller = play.contestants.find(({ id }) => id === play.controller)!;
      next.undo = structuredClone({ ...play, timer: null });
      loseLife(controller, play.stage);
      play.timer = null;
      if (activePlayers(play).length === 3) {
        play.step = "advance";
        break;
      }
      const alive = new Set(activePlayers(play).map(({ id }) => id));
      play.controlHistory = play.controlHistory.filter((id) => id !== controller.id && alive.has(id));
      play.controller = play.controlHistory.at(-1) ?? null;
      if (play.controller === null) {
        play.nextMode = "opening";
        play.nextRespondent = nextSeat(play, controller.id);
        play.step = "question";
      }
      break;
    }
    case "open-buzz":
      requireQuiz(play.step === "buzz" && play.turn && !play.turn.buzzerOpen);
      play.turn.buzzerOpen = true;
      play.turn.buzzerWindowId = randomUUID();
      play.timer = null;
      next.undo = null;
      break;
    case "stop-buzz":
      requireQuiz(play.step === "buzz" && play.turn?.buzzerOpen);
      play.turn.buzzerOpen = false;
      play.timer = null;
      break;
    case "no-buzz":
      requireQuiz(play.step === "buzz" && play.turn?.buzzerWindowId && !play.turn.buzzerOpen);
      next.undo = structuredClone({ ...play, timer: null });
      play.turn.verdict = "no-buzz";
      play.step = "review";
      break;
    case "judge":
      judgeQuiz(next, command.verdict);
      break;
    case "reveal":
      requireQuiz(play.step === "review" && play.turn);
      play.turn.revealed = true;
      break;
    case "advance":
      requireQuiz(play.step === "review" || play.step === "advance");
      advanceReview(next);
      break;
    case "undo":
      requireQuiz(next.undo, "Nie ma oceny do cofnięcia.");
      // A disclosed key remains public if the host corrects an adjudication.
      if (play.turn?.revealed && next.undo.turn?.question.id === play.turn.question.id) next.undo.turn.revealed = true;
      next.play = next.undo;
      next.undo = null;
      break;
    case "finish-survival":
      requireQuiz(play.stage === "third" && play.step === "question" && play.survivalWinner !== null);
      endFinal(play, false);
      break;
    case "add-questions":
      requireQuiz(!["result", "confirmed", "settled", "void", "qualification-blocked"].includes(play.stage));
      await addQuestions(next, command.items);
      break;
    case "confirm":
      requireQuiz("playerId" in command && play.stage === "result" && play.winnerOptions.includes(command.playerId), "Wskaż zawodnika uprawnionego do zwycięstwa.");
      play.winner = command.playerId;
      play.stage = "confirmed";
      break;
    case "settle":
      requireQuiz(play.stage === "confirmed");
      play.stage = "settled";
      break;
    case "void":
      requireQuiz(play.stage === "qualification-blocked");
      play.stage = "void";
      next.undo = null;
      break;
    default:
      throw new QuizConflict("Nieprawidłowe polecenie prowadzącego.");
  }
  return next;
}

function publicQuestion(turn: TeamPlay["turn"] | undefined) {
  if (!turn) return null;
  const { id, category, question, answer } = turn.question;
  return { id, category, question, ...(turn.revealed ? { revealedAnswer: answer } : {}) };
}

function quizAdmin(state: (QuizRun & { play: { turn: TeamPlay["turn"] }; undo: unknown }) | null, betCount: number, bankError: string | null) {
  const turn = state?.play.turn;
  const review = turn && quizReview[turn.question.id];
  return {
    answer: turn?.question.answer ?? null, notes: [...(turn?.question.notes ?? []), ...(review ? [review.message] : [])],
    remaining: state ? state.queue.length - state.used.length : bankError ? 0 : 104, bankError,
    canUndo: Boolean(state?.undo), betCount,
  };
}

export function quizSnapshot(
  state: StoredQuiz, revision: string, serverTime: number, isAdmin: boolean, viewerPlayerId: number | undefined,
  bet: QuizBet<number> | null, betCount: number, bankError: string | null,
): IndividualQuizSnapshot {
  const play = state.play;
  const turn = play.turn;
  return {
    mode: "individual", revision, runId: state.runId, stage: play.stage, step: play.step,
    contestants: play?.contestants ?? [], firstCount: play?.firstCount ?? 0, finalCount: play?.finalCount ?? 0,
    controller: play?.controller ?? null,
    respondent: (play?.step === "question" ? play.nextRespondent : turn?.respondent) ?? null,
    buzzerWinner: play?.step === "question" ? null : turn?.buzzerWinner ?? null, buzzerOpen: turn?.buzzerOpen ?? false,
    buzzerWindowId: turn?.buzzerOpen ? turn.buzzerWindowId : null,
    mayBuzz: viewerPlayerId !== undefined && Boolean(play && canBuzz(play, viewerPlayerId)),
    nominations: isAdmin && play ? nominateTargets(play) : [],
    timer: play?.timer ?? null, serverTime, verdict: turn?.verdict ?? null,
    question: publicQuestion(turn),
    winner: play?.winner ?? null, winnerOptions: isAdmin ? play?.winnerOptions ?? [] : [],
    mayBet: viewerPlayerId !== undefined && !bet && Boolean(play?.stage === "betting" &&
      state?.roster.some(({ id }) => id === viewerPlayerId) && !play.contestants.some(({ id }) => id === viewerPlayerId)),
    bet,
    ...(isAdmin ? { admin: {
      ...quizAdmin(state, betCount, bankError),
      canFinishSurvival: play?.stage === "third" && play.step === "question" && play.survivalWinner !== null,
      canAnswerSelf: play?.stage === "third" && play.step === "nominate",
      canCloseUnanswered: play?.step === "buzz" && Boolean(turn?.buzzerWindowId && !turn.buzzerOpen),
      canNominationTimeout: play?.stage === "second" && play.step === "nominate",
      canReveal: play?.step === "review" && !turn?.revealed,
      responseSeconds: state?.settings.answer ?? 3, nominationSeconds: state?.settings.nominate ?? 3,
      buzzerSeconds: state?.settings.buzz ?? 3,
    } } : {}),
  };
}

export async function changeTeamQuiz(state: StoredTeamQuiz, command: QuizCommand, now: number): Promise<StoredTeamQuiz> {
  const next = structuredClone(state);
  const { play } = next;
  const isLegacyDuel = play.teams.length === 2;
  switch (command.action) {
    case "open-betting":
      requireQuiz(isLegacyDuel && play.stage === "ready", "Zakłady są dostępne tylko w zapisanym pojedynku dwóch drużyn.");
      play.stage = "betting";
      break;
    case "close-betting":
      requireQuiz(play.stage === "betting");
      play.stage = "closed";
      break;
    case "start":
      requireQuiz(["ready", "betting", "closed"].includes(play.stage));
      play.stage = "live";
      play.step = "question";
      play.respondingTeamId = play.teams[0].id;
      break;
    case "show":
      requireQuiz(play.stage === "live" && play.step === "question");
      play.turn = { question: await takeQuestion(next), revealed: false, verdict: null };
      play.step = "answer";
      break;
    case "answer-time":
      requireQuiz(play.stage === "live");
      next.responseSeconds = command.response;
      break;
    case "start-timer":
      requireQuiz(play.step === "answer" && !play.timer);
      play.timer = { kind: "answer", endsAt: now + next.responseSeconds * 1000 };
      break;
    case "stop-timer":
      requireQuiz(play.timer);
      play.timer = null;
      break;
    case "judge": {
      const team = play.teams.find(({ id }) => id === play.respondingTeamId);
      requireQuiz(play.step === "answer" && team && team.lives > 0 && play.turn);
      next.undo = structuredClone({ ...play, timer: null });
      if (command.verdict !== "correct") team.lives--;
      play.turn.verdict = command.verdict;
      play.step = "review";
      play.timer = null;
      break;
    }
    case "reveal":
      requireQuiz(play.step === "review" && play.turn && !play.turn.revealed);
      play.turn.revealed = true;
      break;
    case "undo":
      requireQuiz(next.undo?.turn, "Nie ma oceny do cofnięcia.");
      if (play.turn?.revealed) next.undo.turn.revealed = true;
      next.play = next.undo;
      next.undo = null;
      break;
    case "advance": {
      requireQuiz(play.step === "review");
      next.undo = null;
      const survivors = play.teams.filter(({ lives }) => lives > 0);
      const respondingIndex = play.teams.findIndex(({ id }) => id === play.respondingTeamId);
      const respondingTeam = play.teams[respondingIndex];
      requireQuiz(respondingTeam);
      if (!isLegacyDuel && respondingTeam.lives === 0) respondingTeam.place = survivors.length + 1;
      if (survivors.length === 1) {
        play.stage = "result";
        play.step = null;
        play.respondingTeamId = null;
      } else {
        const order = [...play.teams.slice(respondingIndex + 1), ...play.teams.slice(0, respondingIndex)];
        const nextTeam = order.find(({ lives }) => lives > 0);
        requireQuiz(nextTeam);
        play.respondingTeamId = nextTeam.id;
        play.step = "question";
        play.turn = null;
      }
      break;
    }
    case "confirm": {
      requireQuiz("teamId" in command && play.stage === "result");
      const winner = play.teams.find(({ id, lives }) => id === command.teamId && lives > 0);
      requireQuiz(winner, "Zatwierdź drużynę, która zachowała życia.");
      if (!isLegacyDuel) winner.place = 1;
      play.winnerTeamId = winner.id;
      play.stage = "confirmed";
      break;
    }
    case "settle":
      requireQuiz(play.stage === "confirmed");
      play.stage = "settled";
      break;
    case "add-questions":
      requireQuiz(["ready", "betting", "closed", "live"].includes(play.stage));
      await addQuestions(next, command.items);
      break;
    default:
      throw new QuizConflict("Ta czynność jest niedostępna w grze drużynowej.");
  }
  return next;
}

export function teamQuizSnapshot(
  state: StoredTeamQuiz | null, revision: string, serverTime: number, isAdmin: boolean, viewerPlayerId: number | undefined,
  bet: QuizBet<TeamId> | null, betCount: number, bankError: string | null,
): TeamQuizSnapshot {
  const play = state?.play;
  const viewer = state?.roster.find(({ id }) => id === viewerPlayerId);
  return {
    mode: "teams", revision, serverTime, runId: state?.runId ?? null, stage: play?.stage ?? "setup", step: play?.step ?? null,
    teams: play?.teams ?? [], respondingTeamId: play?.respondingTeamId ?? null, winnerTeamId: play?.winnerTeamId ?? null,
    timer: play?.timer ?? null, verdict: play?.turn?.verdict ?? null, question: publicQuestion(play?.turn),
    mayBet: !bet && play?.stage === "betting" && play.teams.length === 2 &&
      Boolean(viewer && !play.teams.some(({ id }) => id === viewer.teamId)),
    bet,
    ...(isAdmin ? { admin: {
      ...quizAdmin(state, betCount, bankError),
      canReveal: play?.step === "review" && !play.turn?.revealed,
      responseSeconds: state?.responseSeconds ?? 3,
    } } : {}),
  };
}
