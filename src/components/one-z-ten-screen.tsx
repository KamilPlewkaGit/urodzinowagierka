"use client";

import { type CSSProperties, useEffect, useState } from "react";

import { useSegmentCommand } from "@/components/segment-command";
import { formatChips } from "@/lib/chips";
import { getTeam } from "@/lib/constants";
import type { GameSnapshot, Session } from "@/lib/types";
import { QUIZ_CONTESTANTS, QUIZ_FINAL_LIMIT, QUIZ_LIVES, QUIZ_TEAM_REWARDS, QUIZ_TITLE, type IndividualQuizSnapshot, type QuizBet, type QuizSnapshot, type QuizStage, type QuizVerdict } from "@/lib/one-z-ten-types";
import type { QuizCommand } from "@/lib/one-z-ten-validation";
import styles from "@/components/one-z-ten.module.css";

export const quizStageLabel: Record<QuizStage, string> = {
  setup: "Wybór drużyn", ready: "Skład zatwierdzony", betting: "Zakłady otwarte", closed: "Zakłady zamknięte", live: "Gra trwa",
  first: "Etap I · kwalifikacje", second: "Etap II · wskazania", third: "Etap III · finał",
  "qualification-blocked": "Kwalifikacje zakończone", result: "Potwierdzenie wyniku", confirmed: "Zwycięzca potwierdzony",
  settled: "Rozliczenie zakończone", void: "Gra zakończona bez wyniku",
};

const verdictLabels: Record<QuizVerdict, string> = {
  correct: "Poprawna odpowiedź", wrong: "Błędna odpowiedź", timeout: "Czas na odpowiedź minął", "no-buzz": "Nikt się nie zgłosił",
};

export function QuizClock({ timer, serverTime }: Pick<QuizSnapshot, "timer" | "serverTime">) {
  const [remaining, setRemaining] = useState(() => Math.max(0, Math.ceil(((timer?.endsAt ?? serverTime) - serverTime) / 1000)));
  const endsAt = timer?.endsAt;
  useEffect(() => {
    if (endsAt === undefined) return;
    const received = performance.now();
    const update = () => setRemaining(Math.max(0, Math.ceil((endsAt - serverTime - (performance.now() - received)) / 1000)));
    update();
    const interval = window.setInterval(update, 100);
    return () => window.clearInterval(interval);
  }, [endsAt, serverTime]);
  if (!timer) return null;
  const label = timer.kind === "answer" ? "Na odpowiedź" : timer.kind === "nominate" ? "Na wskazanie" : "Na zgłoszenie";
  return <p className={styles.clock} data-expired={remaining === 0}>{label} <strong>{remaining} s</strong></p>;
}

export function QuizBoard({ quiz, viewerId, tv = false }: { quiz: QuizSnapshot; viewerId?: number; tv?: boolean }) {
  if (quiz.mode === "teams") {
    const fourTeams = quiz.teams.length === 4;
    const winner = quiz.winnerTeamId && getTeam(quiz.winnerTeamId);
    const runnerUp = quiz.teams.find(({ place }) => place === 2);
    const respondent = quiz.respondingTeamId && getTeam(quiz.respondingTeamId);
    const stageLabel = fourTeams && quiz.stage === "settled" ? "Nagrody wypłacone" : quizStageLabel[quiz.stage];
    return <section className={styles.board} data-tv={tv} aria-label={QUIZ_TITLE}>
      <header className={styles.header}>
        <div><p className={styles.stage}>{stageLabel}</p><h1>{QUIZ_TITLE}</h1></div>
      </header>
      {quiz.teams.length > 0 && <ul className={`${styles.podiums} ${styles.teamPodiums}`} data-four-teams={fourTeams}
        aria-label={fourTeams ? "Drużyny w grze" : "Drużyny w pojedynku"}>
        {quiz.teams.map(({ id, lives, place }) => {
          const team = getTeam(id);
          return <li key={id} data-active={id === quiz.respondingTeamId} data-out={lives === 0}
            style={{ "--podium-team": team.color } as CSSProperties}>
            <strong>{team.name}</strong>
            <span className={styles.team}>{lives} z {QUIZ_LIVES} żyć</span>
            <div className={styles.lights} aria-hidden="true">
              {Array.from({ length: QUIZ_LIVES }, (_, life) => <i key={life} data-lit={life < lives} />)}
            </div>
            {place && <small>{place}. miejsce</small>}
          </li>;
        })}
      </ul>}
      <div className={styles.question} aria-live="polite">
        {winner ? <>
          <p>Wygrywa</p><h2>{winner.name}</h2><p>+1 punkt w klasyfikacji ogólnej</p>
          {runnerUp && <>
            <p>1. miejsce · +{QUIZ_TEAM_REWARDS.first} żetonów na gracza</p>
            <p>2. miejsce · {getTeam(runnerUp.id).name} · +{QUIZ_TEAM_REWARDS.second} żetonów na gracza</p>
            {quiz.stage === "confirmed" && <p>Oczekujemy na wypłatę nagród</p>}
          </>}
        </> : quiz.stage === "result" ? <h2>Czekamy na zatwierdzenie zwycięzcy</h2> :
          quiz.question ? <>
            <p>{quiz.question.category}</p><h2>{quiz.question.question}</h2>
            {quiz.question.revealedAnswer && <p className={styles.reveal}>{quiz.question.revealedAnswer}</p>}
          </> : <h2>{quiz.stage === "setup" ? "Czekamy na ustalenie kolejności drużyn" :
            quiz.step === "question" ? "Czekamy na pytanie" : "Czekamy na rozpoczęcie gry"}</h2>}
        {respondent && <div className={styles.activity}>
          <strong>Odpowiada drużyna {respondent.name}</strong>
          {quiz.verdict && <span>{verdictLabels[quiz.verdict]}</span>}
        </div>}
      </div>
      <QuizClock timer={quiz.timer} serverTime={quiz.serverTime} />
    </section>;
  }
  return <IndividualQuizBoard quiz={quiz} viewerId={viewerId} tv={tv} />;
}

function IndividualQuizBoard({ quiz, viewerId, tv }: { quiz: IndividualQuizSnapshot; viewerId?: number; tv: boolean }) {
  const player = (id: number | null) => quiz.contestants.find((contestant) => contestant.id === id);
  const winner = player(quiz.winner);
  const respondent = player(quiz.respondent);
  const controller = player(quiz.controller);
  const buzzerWinner = player(quiz.buzzerWinner);
  const showFinalScores = quiz.contestants.some(({ finalist }) => finalist);
  return (
    <section className={styles.board} data-tv={tv} aria-label={QUIZ_TITLE}>
      <header className={styles.header}>
        <div><p className={styles.stage}>{quizStageLabel[quiz.stage]}</p><h1>{QUIZ_TITLE}</h1></div>
        {quiz.stage === "first" && <span className={styles.progress}>{quiz.firstCount}/20 rozstrzygniętych</span>}
        {showFinalScores && <span className={styles.progress}>{quiz.finalCount}/{QUIZ_FINAL_LIMIT} pytań finału</span>}
      </header>
      <ol className={styles.podiums} aria-label="Stanowiska zawodników">
        {Array.from({ length: QUIZ_CONTESTANTS }, (_, index) => {
          const contestant = quiz.contestants[index];
          const team = contestant && getTeam(contestant.teamId);
          return <li key={index} data-active={contestant && quiz.respondent === contestant.id}
            data-out={contestant?.eliminated} data-finalist={contestant?.finalist}
            style={team ? { "--podium-team": team.color } as CSSProperties : undefined}>
            <span className={styles.seat}>Stanowisko {index + 1}{contestant && contestant.id === viewerId ? " · Ty" : ""}</span>
            <strong>{contestant?.nickname ?? "Wolne"}</strong>
            <span className={styles.team}>{team?.name ?? "Oczekuje na wybór"}</span>
            {contestant && <>
              <div className={styles.lights} role="img" aria-label={`Szanse ${contestant.lives} z ${QUIZ_LIVES}`}>
                {Array.from({ length: QUIZ_LIVES }, (_, life) => <i key={life} aria-hidden="true" data-lit={life < contestant.lives} />)}
              </div>
              {contestant.eliminated && <small>{winner?.id === contestant.id ? "Zwycięzca" : "Odpada"}</small>}
              {contestant.finalist && <small>{contestant.points} pkt w finale</small>}
              {contestant.finalist && quiz.stage === "third" && <small>{contestant.buzzerCorrect}/3 trafienia z przycisku</small>}
            </>}
          </li>;
        })}
      </ol>
      <div className={styles.question} aria-live="polite">
        {winner ? <>
          <p>Wygrywa</p><h2>{winner.nickname}</h2><p>{getTeam(winner.teamId).name} · +1 punkt w klasyfikacji ogólnej</p>
        </> : quiz.stage === "qualification-blocked" || quiz.stage === "void" ? (
          <h2>Mniej niż troje zawodników przeszło kwalifikacje.</h2>
        ) : quiz.question && quiz.step !== "question" && quiz.step !== "nominate" ? <>
          <p>{quiz.question.category}</p><h2>{quiz.question.question}</h2>
          {quiz.question.revealedAnswer && <p className={styles.reveal}>{quiz.question.revealedAnswer}</p>}
        </> : <h2>{quiz.step === "nominate" ? "Czekamy na wskazanie" : quiz.stage === "result" ? "Oczekujemy na zatwierdzenie zwycięzcy" :
          quiz.step === "question" ? "Czekamy na pytanie" : "Czekamy na rozpoczęcie gry"}</h2>}
        {!winner && <div className={styles.activity}>
          {quiz.step === "nominate" && controller && <strong>Wskazuje {controller.nickname}</strong>}
          {quiz.step !== "nominate" && buzzerWinner && <strong>Pierwsze zgłoszenie · {buzzerWinner.nickname}</strong>}
          {quiz.step !== "nominate" && respondent && <span>Odpowiada {respondent.nickname}</span>}
          {quiz.buzzerOpen && <span>Przyciski aktywne</span>}
          {quiz.verdict && quiz.step === "review" && <span>{verdictLabels[quiz.verdict]}</span>}
        </div>}
      </div>
      <QuizClock timer={quiz.timer} serverTime={quiz.serverTime} />
    </section>
  );
}

export function OneZTenScreen({ snapshot, refresh, viewerRole, viewerPlayerId }: {
  snapshot: GameSnapshot;
  refresh: () => Promise<void>;
  viewerRole: Session["role"];
  viewerPlayerId?: number;
}) {
  const quiz = snapshot.quiz;
  const { send: submit, pending, error } = useSegmentCommand<QuizCommand>("/api/segment/one-z-ten", quiz.revision, refresh);
  const [target, setTarget] = useState("");
  const viewer = snapshot.players.find(({ id }) => id === viewerPlayerId);
  const participating = quiz.mode === "teams" ? quiz.teams.some(({ id }) => id === viewer?.teamId) :
    quiz.contestants.some(({ id }) => id === viewerPlayerId);
  const options = quiz.mode === "teams" ? quiz.teams.map(({ id }) => ({ id, label: getTeam(id).name })) :
    quiz.contestants.map((player, index) => ({ id: player.id, label: `${index + 1}. ${player.nickname} · ${getTeam(player.teamId).name}` }));
  const betName = quiz.mode === "teams" ? quiz.bet && getTeam(quiz.bet.target).name :
    quiz.contestants.find(({ id }) => id === quiz.bet?.target)?.nickname;
  return <>
    <QuizBoard quiz={quiz} viewerId={viewerPlayerId} tv={viewerRole === "observer"} />
    {viewerRole === "player" && <div className={styles.playerActions}>
      {quiz.mode === "individual" && quiz.mayBuzz && quiz.buzzerWindowId && <button className={`gold-button ${styles.buzz}`} disabled={pending}
        type="button" onClick={() => { if (quiz.buzzerWindowId) void submit({ action: "buzz", windowId: quiz.buzzerWindowId }); }}>ZGŁASZAM SIĘ</button>}
      {quiz.mayBet && quiz.runId && <form onSubmit={(event) => {
        event.preventDefault();
        if (!quiz.runId) return;
        if (quiz.mode === "teams") {
          const selection = quiz.teams.find(({ id }) => id === target);
          if (selection) void submit({ action: "bet", runId: quiz.runId, teamId: selection.id });
        } else if (target) {
          void submit({ action: "bet", runId: quiz.runId, target: Number(target) });
        }
      }}>
        <label className="field-label">Wytypowany zwycięzca
          <select className="text-input" value={target} onChange={(event) => setTarget(event.target.value)} required>
            <option value="">{quiz.mode === "teams" ? "Wybierz drużynę" : "Wybierz zawodnika"}</option>
            {options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <p>Stawka to 4 żetony. Trafiony typ daje 8 żetonów wypłaty, w tym 4 żetony zysku.</p>
        <button className="gold-button" type="submit" disabled={!target || pending}>Postaw zakład za 4 żetony</button>
      </form>}
      {quiz.stage === "betting" && participating && <p>{quiz.mode === "teams"
        ? "Twoja drużyna gra w pojedynku. Obstawiać mogą gracze spoza pojedynku."
        : "Jesteś zawodnikiem. Zakłady są dostępne dla pozostałych uprawnionych graczy."}</p>}
      {quiz.bet && <p>Twój zakład na <strong>{betName}</strong> · {quizBetResult(quiz.bet)}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>}
  </>;
}

function quizBetResult(bet: QuizBet<number | string>) {
  if (bet.result === "won") return `Wygrana · ${formatChips(bet.payout)} żetonów`;
  if (bet.result === "refunded") return `Zwrot · ${formatChips(bet.payout)} żetonów`;
  return bet.result === "pending" ? "Przyjęty" : "Przegrany";
}
