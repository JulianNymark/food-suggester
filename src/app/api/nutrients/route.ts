import { requireUser } from "@/lib/auth";
import { handleApiError, json } from "@/lib/api";
import { getDb } from "@/lib/db";

export async function GET() {
  try {
    await requireUser();
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT slug, name, unit, category, rdi_value, rdi_source_name, rdi_source_url
         FROM nutrients ORDER BY category, name`,
      )
      .all() as {
        slug: string;
        name: string;
        unit: string;
        category: string;
        rdi_value: number | null;
        rdi_source_name: string | null;
        rdi_source_url: string | null;
      }[];
    const total = rows.length;
    const withRdi = rows.filter((r) => r.rdi_value != null).length;
    return json({ nutrients: rows, total, with_rdi: withRdi });
  } catch (e) {
    return handleApiError(e);
  }
}
