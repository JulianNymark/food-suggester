"use client";

import { useRouter } from "next/navigation";

export default function LogoutButton() {
  const router = useRouter();
  return (
    <button
      type="button"
      className="link-btn"
      onClick={async () => {
        await fetch("/api/logout", { method: "POST" });
        router.refresh();
        router.push("/");
      }}
    >
      Log out
    </button>
  );
}
