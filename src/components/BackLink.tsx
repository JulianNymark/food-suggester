import Link from "next/link";
import { ChevronLeft } from "lucide-react";

export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <p style={{ marginBottom: "0.5rem" }}>
      <Link href={href} className="back-link">
        <ChevronLeft size={16} aria-hidden />
        {label}
      </Link>
    </p>
  );
}
