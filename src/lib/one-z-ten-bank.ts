import "server-only";

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

export const quizBankPath = "public/1z10/1_z_10_pytania_104.json";
const textField = z.string().min(1).refine((value) => Boolean(value.trim()) && !value.includes("\uFFFD"));
export const quizQuestionSchema = z.object({
  id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  category: textField.max(160),
  question: textField.max(1000),
  answer: textField.max(1000),
  notes: z.array(textField.max(1000)).max(12).optional(),
});

const bankSchema = z.object({
  category: z.literal("1 z 10"),
  name: textField,
  count: z.literal(104),
  items: z.array(quizQuestionSchema).length(104),
}).superRefine(({ items }, ctx) => {
  for (const [valid, message] of [
    [new Set(items.map(({ id }) => id)).size === 104, "Bank zawiera powtórzone identyfikatory."],
    [new Set(items.map(({ category }) => category)).size === 18, "Bank musi zawierać 18 kategorii."],
  ] as const) {
    if (!valid) ctx.addIssue({ code: "custom", path: ["items"], message });
  }
});

async function loadBank() {
  const bytes = await readFile(join(process.cwd(), quizBankPath));
  const parsed = bankSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  return {
    ...parsed,
    byId: new Map(parsed.items.map((row) => [row.id, row])),
    version: createHash("sha256").update(bytes).digest("hex"),
    categories: [...new Set(parsed.items.map(({ category }) => category))].sort((a, b) => a.localeCompare(b, "pl")),
  };
}

let bank: ReturnType<typeof loadBank> | undefined;
export function getQuizBank() {
  return bank ??= loadBank();
}

export const quizReview: Record<number, { message: string; source?: string }> = {
  72: { message: "Potwierdź zakres polskiego rankingu rocznego i metrykę oglądalności HBO Max." },
  83: { message: "Potwierdź, czy podana lista obejmuje wszystkie uznawane artystki z pierwszej dziesiątki." },
  126: { message: "Oficjalny wynik końcowy to 263 477 929,83 zł. Uwzględnij przedział organizatora 260–270 mln zł i odróżnij wynik od deklaracji z dnia finału.", source: "https://www.wum.edu.pl/wyniki-wosp-zostaly-oficjalnie-ogloszone-w-szpitalu-uck-wum" },
  142: { message: "Sprawdź uzasadnienie nagrody w oficjalnym komunikacie Komitetu Noblowskiego.", source: "https://data.nobelprize.org/" },
};

export function quizSearchText(value: string) {
  return value.toLocaleLowerCase("pl-PL").normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ł", "l").trim();
}
