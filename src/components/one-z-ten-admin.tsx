"use client";

import { useState } from "react";

import { QuizBoard } from "@/components/one-z-ten-screen";
import { useSegmentCommand } from "@/components/segment-command";
import { getTeam, TEAMS } from "@/lib/constants";
import type { GameSnapshot } from "@/lib/types";
import { QUIZ_FINAL_LIMIT, QUIZ_LIVES, QUIZ_TEAM_REWARDS, type IndividualQuizSnapshot, type QuizQuestion, type TeamQuizSnapshot } from "@/lib/one-z-ten-types";
import type { QuizCommand } from "@/lib/one-z-ten-validation";
import styles from "@/components/one-z-ten.module.css";

const endpoint = "/api/segment/one-z-ten";
type ReviewBank = {
  count: number;
  categories: string[];
  path: string;
  items: (QuizQuestion & { review: { message: string; source?: string } | null })[];
};

function BankReview() {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [flagged, setFlagged] = useState(false);
  const [bank, setBank] = useState<ReviewBank | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function load() {
    setPending(true);
    setError("");
    try {
      const params = new URLSearchParams({ q: search, category });
      if (flagged) params.set("review", "1");
      const response = await fetch(endpoint + "?" + params, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) { setError(payload.error ?? "Nie udało się odczytać banku pytań."); return; }
      setBank(payload);
    } catch {
      setError("Nie udało się odczytać banku pytań.");
    } finally { setPending(false); }
  }

  return <details className={styles.tools} onToggle={(event) => {
    if (event.currentTarget.open && !bank && !pending && !error) void load();
  }}>
    <summary>Przejrzyj bank i klucz organizatora</summary>
    <p>Sprawdź treści przed użyciem. Wyniki wyszukiwania zachowują brzmienie i odpowiedzi z pliku organizatora.</p>
    <form className={styles.filters} onSubmit={(event) => { event.preventDefault(); void load(); }}>
      <label className="field-label">ID, pytanie lub odpowiedź
        <input className="text-input" maxLength={250} value={search} onChange={(event) => setSearch(event.target.value)} />
      </label>
      <label className="field-label">Kategoria
        <select className="text-input" value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="">Wszystkie kategorie</option>
          {bank?.categories.map((name) => <option key={name}>{name}</option>)}
        </select>
      </label>
      <label><input type="checkbox" checked={flagged} onChange={(event) => setFlagged(event.target.checked)} /> Tylko pytania oznaczone do sprawdzenia</label>
      <button className="secondary-button" disabled={pending} type="submit">Szukaj w banku</button>
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
    {bank && <>
      <p>{bank.items.length} z {bank.count} pytań · <code>{bank.path}</code></p>
      <ol className={styles.bank}>
        {bank.items.map((row) => <li key={row.id}><small>ID {row.id} · {row.category}</small>
          <strong>{row.question}</strong><p>{row.answer}</p>
          {row.notes?.map((note) => <p key={note}>{note}</p>)}
          {row.review && <p className={styles.warning}>{row.review.message} {row.review.source &&
            <a href={row.review.source} target="_blank" rel="noreferrer">Otwórz źródło</a>}</p>}
        </li>)}
      </ol>
    </>}
  </details>;
}

export function OneZTenAdmin({ snapshot, refresh }: { snapshot: GameSnapshot; refresh: () => Promise<void> }) {
  return snapshot.quiz.mode === "teams" ? <TeamQuizAdmin quiz={snapshot.quiz} refresh={refresh} /> :
    <IndividualQuizAdmin quiz={snapshot.quiz} refresh={refresh} />;
}

function useQuizControls(revision: string, refresh: () => Promise<void>) {
  const { send, pending, error } = useSegmentCommand<QuizCommand>(endpoint, revision, refresh);
  const button = (label: string, command: QuizCommand, { primary = false, disabled = false, confirm }: {
    primary?: boolean; disabled?: boolean; confirm?: string;
  } = {}) => <button type="button" disabled={pending || disabled} className={primary ? "gold-button" : "secondary-button"}
    onClick={() => { if (!confirm || window.confirm(confirm)) void send(command); }}>{label}</button>;
  return { send, pending, error, button };
}

function TeamQuizAdmin({ quiz, refresh }: { quiz: TeamQuizSnapshot; refresh: () => Promise<void> }) {
  const { send, pending, error, button } = useQuizControls(quiz.revision, refresh);
  const [first, setFirst] = useState("");
  const admin = quiz.admin;
  if (!admin) return null;
  const startingTeam = TEAMS.find(({ id }) => id === first);
  const remainingTeams = TEAMS.filter(({ id }) => id !== first);
  const isLegacyDuel = quiz.teams.length === 2;
  const winner = quiz.stage === "result" ? quiz.teams.find(({ lives }) => lives > 0) : undefined;
  const canLoad = ["ready", "betting", "closed", "live"].includes(quiz.stage);

  return <section className={styles.console} aria-label="Sterowanie segmentem 1 z 10">
    <QuizBoard quiz={quiz} />
    <article className={styles.tools}>
      <h2>{isLegacyDuel ? "Prowadzenie pojedynku" : "Prowadzenie gry drużynowej"}</h2>
      <p>Drużyny mają po {QUIZ_LIVES} żyć i odpowiadają po kolei. Błąd lub brak odpowiedzi odbiera jedno życie. Drużyna odpada po utracie ostatniego życia.</p>
      {!isLegacyDuel && <p>Za 1. miejsce każdy aktywny gracz drużyny dostaje {QUIZ_TEAM_REWARDS.first} żetonów, a za 2. miejsce {QUIZ_TEAM_REWARDS.second} żetonów.</p>}
      {admin.bankError && <p role="alert" className="form-error">{admin.bankError}</p>}
      {quiz.stage === "setup" && <form onSubmit={(event) => {
        event.preventDefault();
        if (startingTeam && window.confirm("Zatwierdzić kolejność czterech drużyn i wylosować pytania?")) {
          const [second, third, fourth] = remainingTeams;
          void send({ action: "configure", teamIds: [startingTeam.id, second.id, third.id, fourth.id] });
        }
      }}>
        <div className={styles.slots}>
          <label className="field-label">Drużyna rozpoczynająca
            <select className="text-input" value={first} required onChange={(event) => setFirst(event.target.value)}>
              <option value="">Wybierz drużynę</option>
              {TEAMS.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
        </div>
        {startingTeam && <p>Kolejność odpowiedzi · {[startingTeam, ...remainingTeams].map(({ name }) => name).join(" → ")}</p>}
        <button className="gold-button" type="submit" disabled={pending || Boolean(admin.bankError) || !startingTeam}>Zatwierdź drużyny</button>
      </form>}
      {["ready", "betting", "closed"].includes(quiz.stage) && <div className={styles.actions}>
        {isLegacyDuel && quiz.stage === "ready" && button("Otwórz zakłady", { action: "open-betting" })}
        {isLegacyDuel && quiz.stage === "betting" && button("Zamknij zakłady", { action: "close-betting" })}
        {button(isLegacyDuel ? "Rozpocznij pojedynek" : "Rozpocznij grę", { action: "start" },
          { primary: true, confirm: quiz.stage === "betting" ? "Zamknąć zakłady i rozpocząć pojedynek?" : undefined })}
        {isLegacyDuel && <span>Przyjęte zakłady · {admin.betCount}</span>}
      </div>}
      {quiz.stage === "live" && <>
        <div className={styles.actions}>
          {quiz.step === "question" && button("Pokaż pytanie", { action: "show" }, { primary: true, disabled: admin.remaining === 0 })}
          {quiz.step === "answer" && <>
            {button("Poprawna", { action: "judge", verdict: "correct" }, { primary: true })}
            {button("Błędna · −1 życie", { action: "judge", verdict: "wrong" })}
            {button("Brak odpowiedzi · −1 życie", { action: "judge", verdict: "timeout" })}
            {quiz.timer ? button("Zatrzymaj zegar", { action: "stop-timer" }) : button("Włącz zegar", { action: "start-timer" })}
          </>}
          {quiz.step === "review" && <>
            {admin.canReveal && button("Odsłoń odpowiedź", { action: "reveal" })}
            {button("Zatwierdź i przejdź dalej", { action: "advance" }, { primary: true })}
            {admin.canUndo && button("Cofnij ostatnią ocenę", { action: "undo" })}
          </>}
        </div>
        {quiz.question && <div className={styles.answer}>
          <p>Poprawna odpowiedź · pytanie {quiz.question.id}</p><strong>{admin.answer}</strong>
          {admin.notes.map((note) => <p key={note}>{note}</p>)}
        </div>}
        <form className={styles.filters} onSubmit={(event) => {
          event.preventDefault();
          const response = Number(new FormData(event.currentTarget).get("response"));
          void send({ action: "answer-time", response });
        }}>
          <label>Odpowiedź (s) <input name="response" type="number" min={1} max={60} defaultValue={admin.responseSeconds} required /></label>
          <button className="secondary-button" type="submit" disabled={pending}>Zapisz czas</button>
        </form>
      </>}
      {winner && button(`Potwierdź wygraną drużyny ${getTeam(winner.id).name} · +1 punkt`,
        { action: "confirm", teamId: winner.id }, { primary: true })}
      {quiz.stage === "confirmed" && button(isLegacyDuel ? "Rozlicz żetony" : "Wypłać nagrody", { action: "settle" },
        { primary: true, confirm: isLegacyDuel ? "Rozliczyć przyjęte zakłady według zapisanego składu?"
          : "Wypłacić nagrody aktywnym graczom drużyn z pierwszego i drugiego miejsca?" })}
      {error && <p className="form-error" role="alert">{error}</p>}
    </article>
    <BankReview />
    {canLoad && <QuestionPool remaining={admin.remaining} low={admin.remaining <= 10} pending={pending} submit={send} />}
  </section>;
}

function IndividualQuizAdmin({ quiz, refresh }: { quiz: IndividualQuizSnapshot; refresh: () => Promise<void> }) {
  const admin = quiz.admin;
  const { button, send: submit, pending, error } = useQuizControls(quiz.revision, refresh);
  const [winner, setWinner] = useState<number | null>(null);
  if (!admin) return null;
  const active = ["first", "second", "third"].includes(quiz.stage);
  const canLoad = ["ready", "betting", "closed", "first", "second", "third"].includes(quiz.stage);
  const player = (id: number) => quiz.contestants.find((contestant) => contestant.id === id);

  return <section className={styles.console} aria-label="Sterowanie segmentem 1 z 10">
    <QuizBoard quiz={quiz} />
    <article className={styles.tools}>
      <h2>Prowadzenie gry</h2>
      <p>Każdy zawodnik zaczyna z {QUIZ_LIVES} szansami. W etapie I dwie błędne odpowiedzi lub braki odpowiedzi oznaczają odpadnięcie, nawet gdy świecą jeszcze trzy lampki. Etap II zachowuje szanse. Finał daje pięć nowych szans i punkty za szanse zachowane po etapie II.</p>
      {admin.bankError && <p role="alert" className="form-error">{admin.bankError}</p>}
      {["ready", "betting", "closed"].includes(quiz.stage) && <div className={styles.actions}>
        {quiz.stage === "ready" && button("Otwórz zakłady", { action: "open-betting" })}
        {quiz.stage === "betting" && button("Zamknij zakłady", { action: "close-betting" })}
        {button("Rozpocznij etap I", { action: "start" }, { primary: true, confirm: "Rozpocząć kwalifikacje i zamknąć zakłady?" })}
        <span>Przyjęte zakłady · {admin.betCount}</span>
      </div>}
      {active && <div className={styles.actions}>
        {quiz.step === "question" && button("Pokaż pytanie", { action: "show" }, { primary: true, disabled: admin.remaining === 0 })}
        {admin.canFinishSurvival && button("Zakończ grę zwycięzcy", { action: "finish-survival" })}
        {quiz.step === "nominate" && <>
          {quiz.stage === "second" && quiz.nominations.length > 0 && <span>Wybierz zawodnika wskazanego przez odpowiadającego.</span>}
          {admin.canAnswerSelf && button("Odpowiadam sam", { action: "self" }, { primary: true })}
          {quiz.nominations.map((id) => <span key={id}>{button(`Wskaż ${player(id)?.nickname}`, { action: "nominate", playerId: id })}</span>)}
          {admin.canNominationTimeout && button("Czas wskazania minął · −1 szansa", { action: "nomination-timeout" })}
        </>}
        {quiz.step === "buzz" && <>
          {quiz.buzzerOpen ? button("Zamknij przyciski", { action: "stop-buzz" }) :
            button("Otwórz przyciski", { action: "open-buzz" }, { primary: true })}
          {admin.canCloseUnanswered && button("Zakończ pytanie bez zgłoszenia", { action: "no-buzz" })}
        </>}
        {quiz.step === "answer" && <>
          {button("Poprawna", { action: "judge", verdict: "correct" }, { primary: true })}
          {button("Błędna · −1 szansa", { action: "judge", verdict: "wrong" })}
          {button("Brak odpowiedzi · −1 szansa", { action: "judge", verdict: "timeout" })}
        </>}
        {(quiz.step === "review" || quiz.step === "advance") && <>
          {admin.canReveal && button("Odsłoń odpowiedź", { action: "reveal" })}
          {button("Zatwierdź i przejdź dalej", { action: "advance" }, { primary: true })}
        </>}
        {(quiz.step === "answer" || quiz.step === "nominate" || quiz.buzzerOpen) && (
          quiz.timer ? button("Zatrzymaj zegar", { action: "stop-timer" }) : button("Włącz zegar", { action: "start-timer" })
        )}
      </div>}
      {admin.canUndo && button("Cofnij ostatnią ocenę", { action: "undo" })}
      {active && quiz.question && quiz.step !== "question" && quiz.step !== "nominate" && <div className={styles.answer}>
        <p>Poprawna odpowiedź · pytanie {quiz.question.id}</p><strong>{admin.answer}</strong>
        {admin.notes.map((note) => <p key={note}>{note}</p>)}
      </div>}
      {active && <form className={styles.filters} onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void submit({ action: "timer-settings", response: Number(data.get("response")), nomination: Number(data.get("nomination")), buzzer: Number(data.get("buzz")) });
      }}>
        <p>Zegar jest wskazówką. Prowadzący decyduje, kiedy odnotować brak odpowiedzi, wskazania lub zgłoszenia.</p>
        <label>Odpowiedź (s) <input name="response" type="number" min={1} max={60} defaultValue={admin.responseSeconds} required /></label>
        <label>Wskazanie (s) <input name="nomination" type="number" min={1} max={60} defaultValue={admin.nominationSeconds} required /></label>
        <label>Zgłoszenie (s) <input name="buzz" type="number" min={1} max={60} defaultValue={admin.buzzerSeconds} required /></label>
        <button className="secondary-button" type="submit" disabled={pending}>Zapisz czasy</button>
      </form>}
      {quiz.stage === "qualification-blocked" && <>
        <p>Do etapu III potrzeba trzech zakwalifikowanych zawodników. Sprawdź ostatnią ocenę albo zakończ grę ze zwrotem stawek.</p>
        {button("Zakończ i zwróć stawki", { action: "void" }, { confirm: "Zakończyć grę bez zwycięzcy i zwrócić stawki?" })}
      </>}
      {quiz.stage === "result" && <fieldset className="team-fieldset">
        <legend>{quiz.winnerOptions.length > 1 ? "Rozstrzygnij remis" : "Potwierdź zwycięzcę"}</legend>
        {quiz.winnerOptions.map((id) => <label key={id} className={styles.winnerChoice}>
          <input type="radio" name="quiz-winner" checked={winner === id || quiz.winnerOptions.length === 1} onChange={() => setWinner(id)} />
          {player(id)?.nickname} · {player(id)?.points} pkt
        </label>)}
        {button("Potwierdź zwycięzcę i przyznaj 1 punkt drużynie", { action: "confirm", playerId: winner ?? quiz.winnerOptions[0] },
          { primary: true, disabled: quiz.winnerOptions.length > 1 && winner === null })}
      </fieldset>}
      {quiz.stage === "confirmed" && button("Rozlicz żetony", { action: "settle" },
        { primary: true, confirm: "Rozliczyć przyjęte zakłady według zapisanego składu?" })}
      {error && <p className="form-error" role="alert">{error}</p>}
    </article>
    <BankReview />
    {canLoad && <QuestionPool remaining={admin.remaining} low={admin.remaining <= QUIZ_FINAL_LIMIT - quiz.finalCount} pending={pending} submit={submit} />}
  </section>;
}

function QuestionPool({ remaining, low, pending, submit }: {
  remaining: number; low: boolean; pending: boolean; submit: (command: QuizCommand) => Promise<unknown>;
}) {
  const [extra, setExtra] = useState("");
  const [importError, setImportError] = useState("");
  return <details className={styles.tools} open={low}>
      <summary>Pula pytań · pozostało {remaining}</summary>
      <p>Po wyczerpaniu puli gra czeka na nowe pytania.</p>
      <label className="field-label">Dodatkowe pytania jako tablica JSON z polami id, category, question i answer
        <textarea className="text-input" rows={5} value={extra} onChange={(event) => setExtra(event.target.value)} />
      </label>
      <button className="secondary-button" disabled={pending || !extra.trim()} type="button" onClick={async () => {
        setImportError("");
        let items: QuizQuestion[];
        try {
          const parsed = JSON.parse(extra);
          if (!Array.isArray(parsed)) throw new Error();
          items = parsed;
        } catch { setImportError("Wklej poprawną tablicę JSON."); return; }
        if (window.confirm(`Zatwierdzić i dołączyć do kolejki ${items.length} pytań?`)) {
          await submit({ action: "add-questions", items });
        }
      }}>Zatwierdź dodatkowe pytania</button>
      {importError && <p className="form-error" role="alert">{importError}</p>}
    </details>;
}
