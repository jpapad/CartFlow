import { isAllowedHost } from "@/lib/local-host";
import { addImage, MAX_IMAGE_BYTES } from "@/lib/images/store";
import { getItem } from "@/lib/scans/repository";
import { assertEditable } from "@/lib/work/repository";

/**
 * Raw image upload for an item (clipboard paste or file picker).
 * POST /api/image-upload?item=<id>&source=paste|upload   body = image bytes
 * Excluded from proxy.ts (body size), so it repeats the local-only + same-origin checks.
 */
const json = (status: number, body: unknown) => Response.json(body, { status });

export async function POST(request: Request) {
  if (!isAllowedHost(request.headers.get("host"))) return new Response("CartFlow: local access only.", { status: 403 });
  const origin = request.headers.get("origin");
  if (!origin) return json(403, { error: "Missing origin." });
  try {
    if (new URL(origin).host !== request.headers.get("host")) return json(403, { error: "Cross-origin upload rejected." });
  } catch {
    return json(403, { error: "Bad origin." });
  }

  const url = new URL(request.url);
  const itemId = Number(url.searchParams.get("item"));
  const source = url.searchParams.get("source") === "paste" ? "paste" : "upload";
  if (!Number.isInteger(itemId) || itemId <= 0 || !getItem(itemId)) return json(400, { error: "Άγνωστο προϊόν." });
  try {
    assertEditable(itemId);
  } catch (e) {
    return json(409, { error: (e as Error).message });
  }
  if (Number(request.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) return json(413, { error: "Η εικόνα ξεπερνά τα 25MB." });

  const ab = await request.arrayBuffer();
  if (ab.byteLength === 0) return json(400, { error: "Κενό αρχείο." });
  if (ab.byteLength > MAX_IMAGE_BYTES) return json(413, { error: "Η εικόνα ξεπερνά τα 25MB." });
  try {
    const img = await addImage(itemId, source, Buffer.from(ab), null);
    return json(200, { image: img });
  } catch (e) {
    return json(422, { error: (e as Error).message });
  }
}
