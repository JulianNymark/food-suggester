import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { parseSessionCookie, getUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getPreferences } from "@/lib/preferences";
import LogoutButton from "./LogoutButton";
import { TimezoneSync } from "./TimezoneSync";
import { MobileNav } from "./MobileNav";
import "./globals.css";

export const metadata: Metadata = {
  title: "Food Suggester",
  description:
    "An LLM dietitian agent that tracks what you ate, fetches nutrition data, and suggests meals that cover your nutrient gaps.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const dynamic = "force-dynamic";

// Single cookie read for the whole header: drives the nav (admin link only
// for admins) and the user area. Returns the resolved user, or null when
// logged out / session stale (e.g. after a delete or DB wipe).
async function getHeaderUser(): Promise<{
  username: string;
  is_admin: boolean;
} | null> {
  const store = await cookies();
  const publicId = parseSessionCookie(store.get("fs_sess")?.value);
  if (publicId == null) return null;
  const db = getDb();
  const row = db
    .prepare(`SELECT username, is_admin FROM users WHERE public_id = ?`)
    .get(publicId) as { username: string; is_admin: number } | undefined;
  if (!row) return null;
  return { username: row.username, is_admin: !!row.is_admin };
}

function HeaderUser({
  user,
}: {
  user: { username: string; is_admin: boolean } | null;
}) {
  if (!user) {
    return (
      <span className="muted" style={{ marginLeft: "auto" }}>
        <Link href="/login">Log in</Link>
      </span>
    );
  }
  return (
    <span style={{ marginLeft: "auto", display: "flex", gap: 12, alignItems: "center" }}>
      <span className="muted">
        {user.username}
        {user.is_admin ? " · admin" : ""}
      </span>
      <span className="hidden lg:inline-flex">
        <LogoutButton />
      </span>
    </span>
  );
}

// Sync the browser's detected timezone into preferences once, so server-side
// "today" (nutrition summary, agent gap-checking) matches the user's local
// day. Only renders (and only fires its one PUT) if logged in and unset.
async function MaybeTimezoneSync() {
  const me = await getUser();
  if (!me) return null;
  const prefs = getPreferences(me.id);
  if (prefs.timezone_set) return null;
  return <TimezoneSync />;
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getHeaderUser();
  const navLinks = [
    { href: "/history", label: "History" },
    { href: "/ingredients", label: "Ingredients" },
    { href: "/nutrients", label: "Nutrients" },
    { href: "/preferences", label: "Preferences" },
    ...(user?.is_admin ? [{ href: "/admin", label: "Admin" }] : []),
  ];

  return (
    <html lang="en">
      <body>
        <header className="site-header">
          <Link href="/" className="brand">Food Suggester</Link>
          <nav className="site-nav-desktop">
            {navLinks.map((l) => (
              <Link key={l.href} href={l.href}>{l.label}</Link>
            ))}
          </nav>
          <HeaderUser user={user} />
          <MobileNav links={navLinks} showLogout={!!user} />
        </header>
        <main className="site-main">{children}</main>
        <MaybeTimezoneSync />
        <footer className="site-footer">
          <a className="muted" href="https://chakra.fly.dev/j/food-suggester">
            Source code
          </a>
        </footer>
      </body>
    </html>
  );
}
