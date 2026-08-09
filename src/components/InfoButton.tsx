"use client";

import { Info } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export function InfoButton({
  label,
  description,
  detail,
  className,
}: {
  label: string;
  description?: string | null;
  // Extra one-time-read note (e.g. "RDI scaled to your weight: ...") shown
  // as a second, more muted line below the description — moved here out of
  // the row itself so the nutrient list stays compact/glanceable.
  // Supports multi-line content: split on "\n\n" for paragraphs, "\n" for
  // line breaks within a paragraph. Lines starting with "  " (two+ spaces)
  // are treated as indented sub-items (e.g. bullet examples).
  detail?: string | null;
  className?: string;
}) {
  if (!description && !detail) return null;

  // Parse detail string into structured paragraphs + lines for readable
  // rendering. Returns an array of paragraphs, each an array of lines
  // (with an indent flag).
  const paragraphs =
    detail
      ?.trim()
      .split(/\n\n+/)
      .map((para) =>
        para
          .split("\n")
          .map((line) => ({ text: line.trim(), indent: /^\s{2,}/.test(line) }))
          .filter((line) => line.text.length > 0),
      )
      .filter((para) => para.length > 0) ?? [];

  return (
    <Popover>
      <PopoverTrigger
        className={cn(
          "inline-flex items-center justify-center text-muted-foreground hover:text-foreground",
          "rounded-full p-1 transition-colors hover:bg-muted/20",
          className,
        )}
        aria-label={`More info about ${label}`}
      >
        <Info className="h-4 w-4" />
      </PopoverTrigger>
      <PopoverContent
        className="text-sm w-96 max-w-[calc(100vw-1.5rem)]"
        side="top"
        align="start"
      >
        <p className="font-medium mb-1.5">{label}</p>
        {description && <p className="text-muted-foreground mb-2">{description}</p>}
        {paragraphs.length > 0 && (
          <div className="text-muted-foreground text-xs space-y-2">
            {paragraphs.map((para, pi) => (
              <div key={pi} className="space-y-0.5">
                {para.map((line, li) => (
                  <div
                    key={li}
                    className={line.indent ? "pl-3" : "font-medium"}
                  >
                    {line.text}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
