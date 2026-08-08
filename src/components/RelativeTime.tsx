import { formatRelativeTime } from "@/lib/time";

export function RelativeTime({
  isoTime,
  timezone,
}: {
  isoTime: string;
  timezone?: string | null;
}) {
  return (
    <time dateTime={isoTime} title={isoTime}>
      {formatRelativeTime(isoTime, timezone)}
    </time>
  );
}
