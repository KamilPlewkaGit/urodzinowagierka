import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { applyQuizAction } from "@/lib/database";
import { getQuizBank, quizBankPath, quizReview, quizSearchText } from "@/lib/one-z-ten-bank";
import { QuizConflict } from "@/lib/one-z-ten";
import { quizActionSchema } from "@/lib/one-z-ten-validation";
import { getRequestSession } from "@/lib/session";

export const runtime = "nodejs";

const searchSchema = z.object({
  id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  q: z.string().max(250).optional(),
  category: z.string().max(160).optional(),
  review: z.literal("1").optional(),
});
const noStore = { "Cache-Control": "private, no-store" };

export async function GET(request: NextRequest) {
  const session = await getRequestSession(request);
  if (session?.role !== "admin") return NextResponse.json({ error: "Bank pytań jest dostępny dla prowadzącego." }, { status: 403, headers: noStore });
  const parsed = searchSchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Nieprawidłowe kryteria wyszukiwania." }, { status: 400, headers: noStore });
  try {
    const bank = await getQuizBank();
    const query = quizSearchText(parsed.data.q ?? "");
    const exact = parsed.data.id === undefined ? undefined : bank.byId.get(parsed.data.id);
    const candidates = parsed.data.id === undefined ? bank.items : exact ? [exact] : [];
    const items = candidates.filter((item) => (!parsed.data.category || item.category === parsed.data.category) &&
      (!parsed.data.review || quizReview[item.id]) &&
      (!query || String(item.id) === query || [item.category, item.question, item.answer].some((value) => quizSearchText(value).includes(query))))
      .map((item) => ({ ...item, review: quizReview[item.id] ?? null }));
    return NextResponse.json({ path: quizBankPath, count: bank.count, categories: bank.categories, version: bank.version, items }, { headers: noStore });
  } catch {
    return NextResponse.json({ error: "Bank pytań jest niedostępny lub ma błędny format." }, { status: 503, headers: noStore });
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getRequestSession(request);
    if (!session) return NextResponse.json({ error: "Sesja wygasła. Zaloguj się ponownie." }, { status: 401 });
    if (session.role === "observer") return NextResponse.json({ error: "Widok obserwatora jest tylko do odczytu." }, { status: 403 });
    const parsed = quizActionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Nieprawidłowe dane. Sprawdź wybór zawodników, ustawienia lub format pytań." }, { status: 400 });
    const { action } = parsed.data.command;
    const playerAction = action === "buzz" || action === "bet";
    if (playerAction ? session.role !== "player" : session.role !== "admin") {
      return NextResponse.json({ error: "Ta czynność jest niedostępna dla tej roli." }, { status: 403 });
    }
    const accepted = await applyQuizAction(parsed.data, session.role === "player" ? session.playerId : undefined);
    return NextResponse.json({ ok: true, accepted });
  } catch (error) {
    if (error instanceof QuizConflict) return NextResponse.json({ error: error.message }, { status: 409 });
    console.error("Nie udało się zapisać akcji 1 z 10", error);
    return NextResponse.json({ error: "Nie udało się zapisać akcji 1 z 10." }, { status: 500 });
  }
}
