import { z } from "zod";

import { floorImageHosts, getTheFloorImage } from "@/lib/floor-content";

export const runtime = "nodejs";

const assetId = z.string().regex(/^[a-f0-9]{64}$/);
const imageTypes = new Set(["image/avif", "image/gif", "image/jpeg", "image/png", "image/webp"]);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

function raster(body: BodyInit, mime: string) {
  return new Response(body, {
    headers: {
      "Content-Type": mime,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function fetchRaster(url: URL) {
  const signal = AbortSignal.timeout(5000);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (url.protocol !== "https:" || !floorImageHosts.has(url.host) || url.username || url.password) {
      throw new Error("Nieznane źródło obrazu");
    }
    const response = await fetch(url, { redirect: "manual", signal, next: { revalidate: 3600 } });
    const location = response.headers.get("location");
    if (!location || !redirectStatuses.has(response.status)) return response;
    await response.body?.cancel();
    url = new URL(location, url);
  }
  throw new Error("Za dużo przekierowań do obrazu");
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const asset = assetId.safeParse(params.get("asset"));
  if (!asset.success) return Response.json({ error: "Nieprawidłowy identyfikator grafiki." }, { status: 400 });

  try {
    const image = await getTheFloorImage(asset.data);
    if (!image) return Response.json({ error: "Nie znaleziono grafiki kategorii." }, { status: 404 });
    if (image.kind === "bytes") return raster(new Uint8Array(image.bytes), image.mime);

    let url = image.kind === "remote" ? image.url : null;
    if (image.kind === "wikipedia") {
      const lookup = new URL(`https://${image.language}.wikipedia.org/w/api.php`);
      lookup.search = new URLSearchParams({ action: "query", prop: "pageimages", pithumbsize: "900",
        redirects: "1", format: "json", formatversion: "2", titles: image.article }).toString();
      const pageImage = await fetch(lookup, { redirect: "error", signal: AbortSignal.timeout(5000), next: { revalidate: 3600 } });
      if (!pageImage.ok) throw new Error("Nie udało się odczytać zdjęcia z Wikipedii.");
      const result = await pageImage.json();
      url = result.query?.pages?.[0]?.thumbnail?.source ?? null;
    }
    if (!url) throw new Error("Brak zdjęcia w źródle.");
    const upstream = await fetchRaster(new URL(url));
    const mime = upstream.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ?? "";
    if (!upstream.ok || !upstream.body || !imageTypes.has(mime)) {
      await upstream.body?.cancel();
      throw new Error(`HTTP ${upstream.status}, typ ${mime}`);
    }
    return raster(upstream.body, mime);
  } catch (error) {
    console.warn("[The Floor] Nie udało się pobrać obrazu", asset.data, error);
    return Response.json({ error: "Nie udało się pobrać obrazu kategorii." }, { status: 502 });
  }
}
