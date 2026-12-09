import { readImageFile } from "@/lib/images/store";

/** Serves a locally stored item image (original or processed). Local-only via proxy.ts. */
export async function GET(request: Request, ctx: RouteContext<"/api/images/[id]">) {
  const { id } = await ctx.params;
  const imageId = Number(id);
  if (!Number.isInteger(imageId) || imageId <= 0) return new Response("Bad id", { status: 400 });
  const v = new URL(request.url).searchParams.get("v") === "orig" ? "orig" : "proc";
  const f = await readImageFile(imageId, v).catch(() => null);
  if (!f) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(f.buf), {
    headers: {
      "Content-Type": f.type,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}
