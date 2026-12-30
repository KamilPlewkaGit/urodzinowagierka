"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { CasinoLogo } from "@/components/casino-logo";
import { AlkoholicyScreen } from "@/components/alkoholicy-screen";
import { GoldChallengeScreen, GoldNumberScreen } from "@/components/gold-challenge-screen";
import { FamiliadaScreen } from "@/components/familiada-screen";
import { OneZTenScreen } from "@/components/one-z-ten-screen";
import { QUIZ_POLL_INTERVAL_MS } from "@/lib/one-z-ten-types";
import { FinaleScreen } from "@/components/finale-screen";
import { useFloorPreload } from "@/components/floor-preload";
import { FloorScreen } from "@/components/floor-screen";
import { GameScreen } from "@/components/game-screen";
import { MelodiaScreen } from "@/components/melodia-screen";
import { PojedynkiScreen } from "@/components/pojedynki-screen";
import { SportScreen } from "@/components/sport-screen";
import { POLL_INTERVAL_MS } from "@/lib/constants";
import { THE_FLOOR_POLL_INTERVAL_MS } from "@/lib/floor";
import type { GameSnapshot, SegmentId, Session } from "@/lib/types";

export function useGameSession(initialSnapshot: GameSnapshot, viewerPlayerId?: number, { observerOnly = false } = {}) {
  const router = useRouter();
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [syncError, setSyncError] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [logoutError, setLogoutError] = useState(false);
  const polling = useRef(false);
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    if (!polling.current) return;
    // A post-bet refresh must start after the wager write has completed.
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 3 * POLL_INTERVAL_MS);

    try {
      const response = await fetch(observerOnly ? "/api/game/state?widok=obserwator" : "/api/game/state", { cache: "no-store", signal: controller.signal });
      if (controller.signal.aborted) return;
      if (response.status === 401) {
        polling.current = false;
        router.replace("/");
        router.refresh();
        return;
      }
      if (!response.ok) throw new Error();
      const next: GameSnapshot = await response.json();
      if (controller.signal.aborted) return;
      if (viewerPlayerId !== undefined && !next.players.some((player) => player.id === viewerPlayerId)) {
        polling.current = false;
        router.replace("/");
        router.refresh();
        return;
      }
      setSnapshot(next);
      setSyncError(false);
    } catch {
      if (polling.current && request.current === controller) setSyncError(true);
    } finally {
      window.clearTimeout(timeout);
      if (request.current === controller) request.current = null;
    }
  }, [router, viewerPlayerId, observerOnly]);

  useEffect(() => {
    polling.current = true;
    return () => {
      polling.current = false;
      request.current?.abort();
    };
  }, []);

  const intervalMs = snapshot.game.activeSegment === "the-floor" ? THE_FLOOR_POLL_INTERVAL_MS
    : snapshot.game.activeSegment === "one-z-ten" ? QUIZ_POLL_INTERVAL_MS : POLL_INTERVAL_MS;
  useEffect(() => {
    const interval = window.setInterval(() => {
      if (!request.current) void refresh();
    }, intervalMs);
    return () => window.clearInterval(interval);
  }, [refresh, intervalMs]);

  async function leave() {
    setLeaving(true);
    setLogoutError(false);
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error();
      polling.current = false;
      request.current?.abort();
      router.replace("/");
      router.refresh();
    } catch {
      setLogoutError(true);
      setLeaving(false);
    }
  }

  return { snapshot, refresh, syncError, leave, leaving, logoutError };
}

const segmentScreens = {
  solenizant: GameScreen,
  "the-floor": FloorScreen,
  sport: SportScreen,
  melodia: MelodiaScreen,
  pojedynki: PojedynkiScreen,
  "one-z-ten": OneZTenScreen,
  familiada: FamiliadaScreen,
  "gold-challenge": GoldChallengeScreen,
  "gold-six": GoldNumberScreen,
  alkoholicy: AlkoholicyScreen,
  finale: FinaleScreen,
} satisfies Record<SegmentId, typeof FloorScreen>;

export function ActiveSegment({ snapshot, refresh, viewerPlayerId, viewerRole = viewerPlayerId === undefined ? "admin" : "player" }: {
  snapshot: GameSnapshot;
  refresh: () => Promise<void>;
  viewerPlayerId?: number;
  viewerRole?: Session["role"];
}) {
  const Screen = segmentScreens[snapshot.game.activeSegment];
  return <Screen snapshot={snapshot} refresh={refresh} viewerRole={viewerRole} viewerPlayerId={viewerPlayerId} />;
}

export function AdminGamePreview({ initialSnapshot }: { initialSnapshot: GameSnapshot }) {
  const router = useRouter();
  const { snapshot, refresh, syncError, leave, leaving, logoutError } = useGameSession(initialSnapshot);
  const waiting = snapshot.game.status === "waiting";
  useFloorPreload(!waiting && snapshot.game.activeSegment === "the-floor" && snapshot.theFloor.preloadVersion !== null, false,
    { readOnly: true, version: snapshot.theFloor.preloadVersion });

  useEffect(() => {
    if (waiting) router.replace("/admin");
  }, [router, waiting]);

  return (
    <main className="app-shell game-shell">
      <header className="topbar">
        <CasinoLogo />
        <div className="topbar-actions">
          <span className="sync-indicator"><i /> Segment na żywo</span>
          <button type="button" className="quiet-button" onClick={() => router.push("/admin")}>Panel prowadzącego</button>
          <button type="button" className="quiet-button" disabled={leaving} onClick={leave}>Wyjdź</button>
        </div>
      </header>
      {syncError && <p className="sync-warning" role="status">Połączenie z grą jest chwilowo niedostępne. Ponawiamy próbę…</p>}
      {logoutError && <p className="form-error" role="alert">Nie udało się wylogować. Spróbuj ponownie.</p>}
      {!waiting && <ActiveSegment snapshot={snapshot} refresh={refresh} />}
    </main>
  );
}
