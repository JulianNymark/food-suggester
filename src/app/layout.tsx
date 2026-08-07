import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { parseSessionCookie } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getPreferences } from "@/lib/preferences";
import LogoutButton from "./LogoutButton";
import { TimezoneSync } from "./TimezoneSync";
import "./globals.css";

export const metadata: Metadata = {
  title: "Food Suggester",
  description:
    "An LLM dietitian agent that tracks what you ate, fetches nutrition data, and suggests meals that cover your nutrient gaps.",
};

export const dynamic = "force-dynamic";

async function HeaderUser() {
  const store = await cookies();
  const userId = parseSessionCookie(store.get("fs_sess")?.value);
  if (userId == null) {
    return (
      <span className="muted" style={{ marginLeft: "auto" }}>
        <Link href="/login">Log in</Link>
      </span>
    );
  }
  const db = getDb();
  const row = db
    .prepare(`SELECT username, is_admin FROM users WHERE id = ?`)
    .get(userId) as { username: string; is_admin: number } | undefined;
  if (!row) {
    return (
      <span className="muted" style={{ marginLeft: "auto" }}>
        <Link href="/login">Log in</Link>
      </span>
    );
  }
  return (
    <span style={{ marginLeft: "auto", display: "flex", gap: 12, alignItems: "center" }}>
      <span className="muted">
        {row.username}
        {row.is_admin ? " · admin" : ""}
      </span>
      <LogoutButton />
    </span>
  );
}

// Sync the browser's detected timezone into preferences once, so server-side
// "today" (nutrition summary, agent gap-checking) matches the user's local
// day. Only renders (and only fires its one PUT) if logged in and unset.
async function MaybeTimezoneSync() {
  const store = await cookies();
  const userId = parseSessionCookie(store.get("fs_sess")?.value);
  if (userId == null) return null;
  const prefs = getPreferences(userId);
  if (prefs.timezone_set) return null;
  return <TimezoneSync />;
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <header className="site-header">
          <Link href="/" className="brand">Food Suggester</Link>
          <nav>
            <Link href="/history">History</Link>
            <Link href="/ingredients">Ingredients</Link>
            <Link href="/nutrients">Nutrients</Link>
            <Link href="/preferences">Preferences</Link>
            <Link href="/admin">Admin</Link>
          </nav>
          <HeaderUser />
        </header>
        <main className="site-main">{children}</main>
        <MaybeTimezoneSync />
      </body>
    </html>
  );
}
