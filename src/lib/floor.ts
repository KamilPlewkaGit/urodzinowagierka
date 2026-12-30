import type { TheFloorDuel } from "@/lib/types";

export const THE_FLOOR_TITLE = "The Floor";
export const THE_FLOOR_DUEL_SECONDS = 45;
export const THE_FLOOR_PASS_PENALTY_SECONDS = 3;
export const THE_FLOOR_POLL_INTERVAL_MS = 1_000;
export const THE_FLOOR_PRESENCE_SECONDS = 30;

export function getTheFloorTimes(duel: TheFloorDuel, now = Date.now()) {
  let teamA = duel.teamATimeSeconds;
  let teamB = duel.teamBTimeSeconds;
  if (duel.stage === "live" && duel.activeTeamId !== null && duel.turnStartedAt) {
    const elapsed = Math.max(0, Math.floor((now - new Date(duel.turnStartedAt).getTime()) / 1000));
    if (duel.activeTeamId === duel.teamAId) teamA = Math.max(0, teamA - elapsed);
    if (duel.activeTeamId === duel.teamBId) teamB = Math.max(0, teamB - elapsed);
  }
  return { teamA, teamB };
}
