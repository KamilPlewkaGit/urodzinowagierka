import "server-only";

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { z } from "zod";

import type { TheFloorCategory, TheFloorContent, TheFloorPreloadManifest, TheFloorPrompt } from "@/lib/types";

const floorDirectory = join(process.cwd(), "public", "the floor");
const legacyCategories = new Map([
  ["znajome-twarze", {
    name: "Znajome twarze",
    instructions: "Podajcie nazwisko lub pseudonim osoby na zdjęciu. Jeśli widać dwie osoby, wystarczy rozpoznać jedną z nich.",
    aliases: ["znane-twarze"],
  }],
  ["lokalne-miejsca", {
    name: "Lokalne miejsca",
    instructions: "Podajcie nazwę lub lokalizację miejsca pokazanego na zdjęciu.",
    aliases: ["miejsca"],
  }],
  ["loga", { name: "Logotypy", instructions: "Rozpoznajcie markę po logotypie.", aliases: ["logotypy"] }],
  ["od-tylu", { name: "Czytanie od tyłu", instructions: "Odczytajcie wyraz zapisany od tyłu.", aliases: ["czytanie-od-tylu"] }],
  ["dzialania", { name: "Działania", instructions: "Policzcie działanie i podajcie wynik.", aliases: ["the-floor-dzialania"] }],
  ["rebusy", { name: "Rebusy", instructions: "Rozwiążcie rebus widoczny na grafice.", aliases: ["rebus"] }],
  ["politycy", { name: "Politycy", instructions: "Rozpoznajcie osobę na zdjęciu.", aliases: [] }],
]);
const imageExtensions = new Set([".avif", ".gif", ".jpeg", ".jpg", ".png", ".webp"]);
const imageMimes = new Set(["image/avif", "image/gif", "image/jpeg", "image/png", "image/webp"]);
const optionalText = z.string().trim().nullish();
const itemSchema = z.object({
  id: z.union([z.string().trim().min(1).max(100), z.number().int().positive()]).optional(),
  stableId: z.number().int().positive().optional(),
  n: z.number().int().positive().optional(),
  display: optionalText,
  expression: optionalText,
  image: optionalText,
  photo: optionalText,
  source: optionalText,
  provider: optionalText,
  imageLookup: z.object({ provider: z.string().optional(), language: z.string().optional(), article: z.string().trim().min(1) }).nullish(),
  answer: z.union([optionalText, z.number().transform(String)]),
  imageSourceUrl: optionalText,
  name: optionalText,
});
const orderedItems = z.array(z.unknown()).max(32_768);
const categorySchema = z.object({
  items: orderedItems,
  categoryId: optionalText,
  category: optionalText,
  title: optionalText,
  description: optionalText,
  instructions: optionalText,
});

type CategoryData = z.infer<typeof categorySchema>;
type FloorItem = z.infer<typeof itemSchema>;
type RasterSource = { kind: "embedded"; mime: string; base64: string } | { kind: "remote"; url: string } | { kind: "local"; path: string; mime: string } | { kind: "wikipedia"; language: string; article: string };
type ItemPrompt = Exclude<TheFloorPrompt, { kind: "image" }> | RasterSource;
type CatalogItem = { key: string; prompt: TheFloorPrompt; answer: string | null };
type CategoryMeta = { id: string; name: string; instructions: string };
type Deck = CategoryMeta & { items: CatalogItem[]; error: string | null };
type Catalog = { decks: Map<string, Deck>; assets: Map<string, RasterSource>; manifest: TheFloorPreloadManifest; selected: Map<string, SelectedDeck> };
type SelectedDeck = { summary: TheFloorCategory; manifest: TheFloorPreloadManifest; keys: string[] };

const imageNotFound = "Nie znaleziono obrazu. Sprawdź nazwę pliku i ścieżkę w JSON-ie.";
const rasterMimes = new Map([
  [".avif", "image/avif"], [".gif", "image/gif"], [".jpeg", "image/jpeg"], [".jpg", "image/jpeg"],
  [".png", "image/png"], [".webp", "image/webp"],
]);
let catalogPromise: Promise<Catalog> | undefined;

async function listFiles(directory = ""): Promise<string[]> {
  const entries = await readdir(join(floorDirectory, directory), { withFileTypes: true });
  const files = await Promise.all(entries.map((entry) => {
    const path = posix.join(directory, entry.name);
    if (entry.isDirectory()) return listFiles(path);
    return entry.isFile() ? [path] : [];
  }));
  return files.flat();
}

function slug(value: string) {
  return value.normalize("NFD").toLowerCase().replace(/\p{M}/gu, "").replaceAll("ł", "l")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function resolveLegacyCategory(value: string) {
  const name = slug(value);
  for (const [id, { aliases }] of legacyCategories) {
    if (name === id || aliases.includes(name)) return id;
  }
  return undefined;
}

const displayNames = new Map([
  ["podaj-nazwe-panstwa-na-podstawie-charakterystycznego-budynku-osoby-miejsca-lub-flagi", "Państwa po obrazach"],
  ["podaj-nazwe-panstwa-ktorego-stolice-widzisz", "Państwa po stolicach"],
]);

function categoryMeta(file: string, data?: CategoryData): CategoryMeta {
  const filename = posix.parse(file).name;
  const category = data?.category || "";
  const id = slug(data?.categoryId ?? "") || resolveLegacyCategory(category || filename) || slug(category) || file;
  const legacy = legacyCategories.get(id);
  const filenameLabel = filename.replace(/[_-]+/g, " ");
  return {
    id,
    name: legacy?.name || displayNames.get(id) || data?.title || data?.category || (filenameLabel.charAt(0).toLocaleUpperCase("pl-PL") + filenameLabel.slice(1)),
    instructions: legacy?.instructions || data?.instructions || data?.description || (displayNames.has(id) ? category + "." : "Rozpoznajcie to, co pokazuje karta."),
  };
}

function locateImage(reference: string, jsonFile: string, files: Set<string>) {
  let decoded = reference;
  try { decoded = decodeURIComponent(reference); } catch { /* A filename can contain a literal percent sign. */ }
  const normalized = decoded.replaceAll("\\", "/");
  if (/^(?:\/\/|[a-z][a-z\d+.-]*:)/i.test(normalized)) return null;
  const rooted = normalized.match(/^(?:\/?public\/)?\/?the floor\/(.*)$/i);
  if (!rooted && normalized.startsWith("/")) return null;
  const path = posix.normalize(rooted ? rooted[1] : posix.join(posix.dirname(jsonFile), normalized));
  if (path.startsWith("../") || !files.has(path)) return null;
  return path;
}

function commonsImage(item: FloorItem) {
  const reference = item.imageSourceUrl ?? (item.provider === "Wikimedia Commons" ? item.source : null);
  if (!reference) return null;
  try {
    const source = new URL(reference);
    if (source.origin !== "https://commons.wikimedia.org" || !source.pathname.startsWith("/wiki/File:")) return null;
    const title = decodeURIComponent(source.pathname.slice("/wiki/File:".length)).replaceAll(" ", "_");
    if (!title || title.includes("/") || title.includes("\\")) return null;
    const hash = createHash("md5").update(title).digest("hex");
    return `https://upload.wikimedia.org/wikipedia/commons/${hash[0]}/${hash.slice(0, 2)}/${encodeURIComponent(title)}`;
  } catch {
    return null;
  }
}

export const floorImageHosts = new Set(["upload.wikimedia.org", "static2.zawszepomorze.pl", "www.zawszepomorze.pl", "www.wejherowo.pl", "www.aquaparkreda.pl", "aquaparkreda.pl"]);

function remoteLookup(item: FloorItem): RasterSource | null {
  const commons = commonsImage(item);
  if (commons) return { kind: "remote", url: commons };
  const lookup = item.imageLookup;
  if (lookup?.provider === "wikipedia-pageimages" && /^[a-z]{2,3}$/.test(lookup.language ?? "pl")) {
    return { kind: "wikipedia", language: lookup.language ?? "pl", article: lookup.article };
  }
  return null;
}

function imageItem(reference: string, item: FloorItem, jsonFile: string, files: Set<string>): ItemPrompt {
  if (reference.startsWith("data:")) {
    const match = /^data:([^;,]+);base64,([a-z\d+/]+={0,2})$/i.exec(reference);
    const mime = match?.[1].toLowerCase();
    const base64 = match?.[2];
    if (mime && imageMimes.has(mime) && base64 && base64.length % 4 === 0) {
      return { kind: "embedded", mime, base64 };
    }
    return { kind: "error", message: "Osadzony obraz jest uszkodzony lub ma nieobsługiwany format." };
  }

  const localPath = locateImage(reference, jsonFile, files);
  if (localPath) {
    const mime = rasterMimes.get(posix.extname(localPath).toLowerCase());
    if (mime) return { kind: "local", path: localPath, mime };
  }
  if (!/^https:\/\//i.test(reference)) {
    return remoteLookup(item) ?? { kind: "error", message: imageNotFound };
  }
  try {
    const remote = new URL(reference);
    if (!remote.username && !remote.password && floorImageHosts.has(remote.host) &&
       imageExtensions.has(posix.extname(remote.pathname).toLowerCase())) {
      return { kind: "remote", url: remote.href };
    }
  } catch { /* The invalid source is reported with the card ID. */ }
  return { kind: "error", message: "Nieobsługiwany adres lub format zdalnego obrazu." };
}

function normalizePrompt(item: FloorItem, id: string, jsonFile: string, files: Set<string>): ItemPrompt {
  if (id === "dzialania" && item.expression) {
    return { kind: "text", text: item.expression.replace(/\s*[*/]\s*/g, (operator) => operator.includes("*") ? " × " : " ÷ ") };
  }
  if (id === "od-tylu" && item.display) return { kind: "text", text: item.display.toLocaleUpperCase("pl-PL") };
  const reference = item.image || item.photo;
  if (reference) return imageItem(reference, item, jsonFile, files);
  if (item.imageLookup || item.imageSourceUrl) return remoteLookup(item) ?? { kind: "error", message: "Nieprawidłowe odwołanie do zdjęcia." };
  const text = item.display || item.expression;
  if (text) return { kind: "text", text };
  return { kind: "error", message: "W tej pozycji brakuje obrazu lub tekstu do wyświetlenia." };
}

function validRaster(bytes: Buffer, mime: string) {
  if (mime === "image/png") return bytes.length > 32 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  if (mime === "image/jpeg") return bytes.length > 4 && bytes[0] === 255 && bytes[1] === 216 && bytes.at(-2) === 255 && bytes.at(-1) === 217;
  if (mime === "image/webp") return bytes.length > 16 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (mime === "image/gif") return /^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6));
  return bytes.length > 16 && bytes.toString("ascii", 4, 8) === "ftyp" && /avif|avis/.test(bytes.toString("ascii", 8, 32));
}

async function normalizeItem(
  value: unknown, id: string, file: string, files: Set<string>, assets: Map<string, RasterSource>, index: number,
): Promise<CatalogItem> {
  const parsed = itemSchema.safeParse(value);
  const item = parsed.success ? parsed.data : null;
  const key = item?.stableId ?? item?.id ?? item?.n;
  const answer = item?.answer || item?.name || null;
  const source = item ? normalizePrompt(item, id, file, files)
    : { kind: "error" as const, message: "Pozycja w pliku JSON ma nieprawidłowe dane." };
  let prompt: TheFloorPrompt;
  if (source.kind === "error" || source.kind === "text") {
    prompt = source;
  } else {
    try {
      const hash = createHash("sha256");
      if (source.kind === "local" || source.kind === "embedded") {
        const bytes = source.kind === "local" ? await readFile(join(floorDirectory, source.path)) : Buffer.from(source.base64, "base64");
        if (!validRaster(bytes, source.mime)) return {
          key: key === undefined ? "pozycja-" + (index + 1) : String(key), answer,
          prompt: { kind: "error", message: "Plik graficzny jest uszkodzony lub nie odpowiada zadeklarowanemu formatowi." },
        };
        hash.update(source.mime).update(bytes);
      } else hash.update(JSON.stringify(source));
      const asset = hash.digest("hex");
      assets.set(asset, source);
      prompt = { kind: "image", url: "/api/segment/floor/image?asset=" + asset };
    } catch {
      prompt = { kind: "error", message: imageNotFound };
    }
  }
  return { key: key === undefined ? "pozycja-" + (index + 1) : String(key), prompt, answer };
}

async function loadCatalog(): Promise<Catalog> {
  const assets = new Map<string, RasterSource>();
  const decks = new Map<string, Deck>();
  let paths: string[];
  try {
    paths = await listFiles();
  } catch (error) {
    console.error("[The Floor] Nie można odczytać katalogu", error);
    return { decks, assets, manifest: makeManifest(decks, "Nie można odczytać folderu z materiałami The Floor."), selected: new Map() };
  }
  const files = new Set(paths);
  const jsonFiles = paths.filter((path) => posix.extname(path).toLowerCase() === ".json").sort();
  const sources = await Promise.all(jsonFiles.map(async (file): Promise<Deck> => {
    try {
      const contents = await readFile(join(floorDirectory, file), "utf8");
      const data: unknown = JSON.parse(contents.replace(/^\uFEFF/, ""));
      const parsed = categorySchema.safeParse(Array.isArray(data) ? { items: data } : data);
      if (!parsed.success) return { ...categoryMeta(file), items: [], error: "Plik JSON kategorii ma nieprawidłową strukturę." };
      const meta = categoryMeta(file, parsed.data);
      if (!parsed.data.items.length) return { ...meta, items: [], error: "Kategoria jest pusta. Dodaj pozycje do pliku JSON." };
      const items = await Promise.all(parsed.data.items.map((item, index) => normalizeItem(item, meta.id, file, files, assets, index)));
      if (new Set(items.map(({ key }) => key)).size !== items.length) return { ...meta, items: [], error: "Powtarzające się identyfikatory pozycji w pliku JSON." };
      return { ...meta, items, error: null };
    } catch (error) {
      console.error("[The Floor] Nie można odczytać JSON-u", { file, error: error instanceof Error ? error.name : "Nieznany błąd" });
      return { ...categoryMeta(file), items: [], error: "Nie można odczytać pliku JSON kategorii. Sprawdź składnię i dostępność pliku." };
    }
  }));

  for (const source of sources) {
    const previous = decks.get(source.id);
    if (previous && !source.error && !previous.error && JSON.stringify(source) === JSON.stringify(previous)) continue;
    const deck = previous ? { ...source, items: [], error: "Identyfikator kategorii jest wspólny dla różnych plików JSON. Nadaj im różne categoryId." } : source;
    if (deck.error) console.warn("[The Floor] Problem z kategorią", { id: deck.id, error: deck.error });
    decks.set(deck.id, deck);
  }
  const selected = new Map([...decks].map(([id, deck]): [string, SelectedDeck] => {
    const valid = deck.items.filter((item) => item.answer && item.prompt.kind !== "error");
    const keys = valid.map(({ key }) => key);
    const check = makeManifest(new Map([[id, deck]]));
    const { urls, labels } = makeManifest(new Map([[id, { ...deck, items: valid }]]));
    const version = createHash("sha256").update(JSON.stringify([id, deck.name, deck.instructions, valid])).digest("hex");
    const type = urls.length ? valid.some(({ prompt }) => prompt.kind === "text") ? "mixed" : "image" : "text";
    const readiness = !keys.length ? "blocked" : check.issues.length ? "partial" : "ready";
    return [id, {
      summary: { id, name: deck.name, instructions: deck.instructions, itemCount: keys.length, type, readiness,
        hasRemote: urls.some((url) => {
          const asset = assets.get(url.split("=")[1]);
          return asset?.kind === "remote" || asset?.kind === "wikipedia";
        }), warnings: check.issues, version },
      keys,
      manifest: { version, urls, labels, issues: keys.length ? [] : check.issues },
    }];
  }));
  return { decks, assets, manifest: makeManifest(decks, decks.size ? undefined : "Brak plików JSON z materiałami The Floor."), selected };
}

function makeManifest(decks: Catalog["decks"], catalogError?: string): TheFloorPreloadManifest {
  const urls = new Set<string>();
  const labels: Record<string, string> = {};
  const issues = catalogError ? [catalogError] : [];
  for (const { name, items, error } of decks.values()) {
    if (error) {
      issues.push(name + " – " + error);
      continue;
    }
    for (const item of items) {
      if (item.prompt.kind === "image") {
        urls.add(item.prompt.url);
        labels[item.prompt.url] ??= name + ", ID " + item.key;
      }
      if (item.prompt.kind === "error") issues.push(name + ", ID " + item.key + " – " + item.prompt.message);
      if (!item.answer) issues.push(name + ", ID " + item.key + " – Brak odpowiedzi w pliku JSON.");
    }
  }
  const uniqueUrls = [...urls].sort();
  const version = createHash("sha256").update(JSON.stringify([uniqueUrls, issues])).digest("hex");
  return { version, urls: uniqueUrls, labels, issues };
}

function getCatalog() {
  return catalogPromise ??= loadCatalog();
}

export async function getTheFloorContent(
  categoryId: string, itemIndex: number | null, isAdmin: boolean, itemKey?: string, options?: { name: string | null; count?: number; revealed: boolean },
): Promise<TheFloorContent> {
  const deck = (await getCatalog()).decks.get(categoryId);
  const meta = deck ?? legacyCategories.get(categoryId);
  const itemCount = options?.count ?? deck?.items.length ?? 0;
  const categoryError = deck?.error ?? (deck ? null : "Brak pliku JSON dla tej kategorii.");
  const item = itemIndex === null ? null : itemKey === undefined
    ? deck?.items[itemIndex] : deck?.items.find(({ key }) => key === itemKey);
  const prompt = itemIndex === null || categoryError ? null
    : item?.prompt ?? { kind: "error" as const, message: "Ta pozycja jest niedostępna. Przejdź do następnej." };
  return { name: options?.name ?? meta?.name ?? "Nieznana kategoria", instructions: meta?.instructions ?? "", itemCount, categoryError, prompt,
    ...(isAdmin && itemIndex !== null ? { adminAnswer: item?.answer ?? null } : {}),
    ...(options?.revealed && item ? { revealedAnswer: item.answer } : {}),
  };
}

export async function getTheFloorCatalogStatus() {
  const { selected, manifest } = await getCatalog();
  const categories = [...selected.values()].map(({ summary }) => summary).sort((a, b) => a.name.localeCompare(b.name, "pl"));
  return { available: categories.filter(({ itemCount }) => itemCount > 0).map(({ id }) => id), categories, errors: manifest.issues };
}

export async function getTheFloorPreloadManifest() {
  return (await getCatalog()).manifest;
}

export async function getTheFloorItemCounts() {
  const { decks } = await getCatalog();
  return Object.fromEntries([...decks].map(([id, deck]) => [id, deck.items.length]));
}

export async function getTheFloorSelectedDeck(categoryId: string) {
  return (await getCatalog()).selected.get(categoryId);
}

export async function getTheFloorImage(asset: string) {
  const source = (await getCatalog()).assets.get(asset);
  if (source?.kind === "local") return { kind: "bytes" as const, mime: source.mime, bytes: await readFile(join(floorDirectory, source.path)) };
  if (source?.kind === "embedded") return { kind: "bytes" as const, mime: source.mime, bytes: Buffer.from(source.base64, "base64") };
  return source ?? null;
}
