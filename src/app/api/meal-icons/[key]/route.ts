import { requireUser } from "@/lib/auth";
import { handleApiError, apiError } from "@/lib/api";
import { readMealIconByHash } from "@/lib/icons";

// Serve a generated meal icon (webp BLOB from the meal_icons table) by its
// content hash — sha256(webp)[..16 hex]. Content-addressing means the
// immutable browser cache can never alias one meal's icon to another's, and
// an admin reroll automatically cache-busts (new webp → new hash → new URL).
// Icons are shared across users (not personal data) — persist forever. A
// missing or not-yet-generated icon returns 404 (client shows a placeholder).
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ key: string }> },
) {
  try {
    await requireUser();
    const { key } = await params;
    if (!/^[0-9a-f]{16}$/.test(key)) {
      return apiError(400, "bad_request", "invalid icon hash");
    }
    const webp = readMealIconByHash(key);
    if (!webp) return apiError(404, "not_found", "meal icon not generated yet");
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