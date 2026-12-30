import { NextRequest, NextResponse } from "next/server";

import { configureTheFloorDuel } from "@/lib/database";
import { getRequestSession } from "@/lib/session";
import { theFloorDuelConfigurationSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const session = await getRequestSession(request);
  if (!session || session.role !== "admin") return NextResponse.json({ error: "Wymagane jest uprawnienie administratora." }, { status: 403 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Wymagane jest poprawne ciało żądania." }, { status: 400 }); }
  const parsed = theFloorDuelConfigurationSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Wybierz dwie różne drużyny i zatwierdź kategorię bieżącego pojedynku." }, { status: 400 });
  try {
    const status = await configureTheFloorDuel(parsed.data);
    if (status === "no-items") return NextResponse.json({ error: "Ta kategoria nie ma żadnych poprawnych kart. Wybierz kategorię z gotowymi kartami." }, { status: 409 });
    if (status !== "configured") return NextResponse.json({ error: "Nie można teraz zatwierdzić wyboru drużyn i kategorii." }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Nie udało się ustawić pojedynku The Floor", error);
    return NextResponse.json({ error: "Nie udało się ustawić pojedynku." }, { status: 500 });
  }
}
