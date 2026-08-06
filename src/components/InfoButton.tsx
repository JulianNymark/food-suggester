"use client";

import { Info } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export function InfoButton({
  label,
  description,
  className,
}: {
  label: string;
  description?: string | null;
  className?: string;
}) {
  if (!description) return null;
  return (
    <Popover>
      <PopoverTrigger
        className={cn(
          "inline-flex items-center justify-center text-muted-foreground hover:text-foreground",
          "h-4 w-4 rounded-full transition-colors",
          className,
        )}
        aria-label={`More info about ${label}`}
      >
        <Info className="h-3.5 w-3.5" />
      </PopoverTrigger>
      <PopoverContent
        className="text-sm max-w-xs"
        side="top"
        align="start"
      >
        <p className="font-medium mb-1">{label}</p>
        <p className="text-muted-foreground">{description}</p>
      </PopoverContent>
    </Popover>
  );
}
