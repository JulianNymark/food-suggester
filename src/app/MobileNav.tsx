"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Menu, X } from "lucide-react";

type NavLink = { href: string; label: string };

export function MobileNav({
  links,
  showLogout,
}: {
  links: NavLink[];
  showLogout: boolean;
}) {
  const [open, setOpen] = useState(false);
  const router = useRouter();

  async function logout() {
    await fetch("/api/logout", { method: "POST" });
    setOpen(false);
    router.refresh();
    router.push("/");
  }

  return (
    <div className="lg:hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={open ? "Close menu" : "Open menu"}
        aria-expanded={open}
        className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border bg-card p-0"
      >
        {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
      </button>
      {open && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/30 lg:hidden"
            onClick={() => setOpen(false)}
            aria-hidden
          />
          <nav className="absolute left-0 right-0 top-full z-50 flex flex-col gap-1 border-b border-border bg-card p-3 shadow-md lg:hidden">
            {links.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                onClick={() => setOpen(false)}
                className="rounded-md px-3 py-2.5 text-base no-underline text-foreground hover:bg-muted/20"
              >
                {l.label}
              </Link>
            ))}
            {showLogout && (
              <>
                <div className="my-1 border-t border-border" />
                <button
                  type="button"
                  onClick={logout}
                  className="rounded-md px-3 py-2.5 text-left text-base text-muted-foreground hover:bg-muted/20"
                >
                  Log out
                </button>
              </>
            )}
          </nav>
        </>
      )}
    </div>
  );
}
