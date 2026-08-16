import { requireUser } from "@/lib/auth";
import { handleApiError, apiError } from "@/lib/api";
import { readIcon } from "@/lib/icons";

// Serve a generated ingredient icon (webp BLOB from the icons table). Icons
// are shared across users (not personal data) — persist forever. Immutable
// cache: once generated, the BLOB never changes (until an admin rerolls it),
// so we set a 1-year immutable Cache-Control. A missing icon returns 404
// (the client shows a placeholder).
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireUser();
    const { id } = await params;
    const ingredientId = Number(id);
    if (!Number.isInteger(ingredientId) || ingredientId < 1)
      return apiError(400, "bad_request", "invalid id");
    const webp = readIcon(ingredientId);
    if (!webp) return apiError(404, "not_found", "icon not generated yet");
    return new Response(new Uint8Array(webp), {
      status: 200,
      headers: {
        "Content-Type": "image/webp",
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  } catch (e) {
    return handleApiError(e);
  }
}
