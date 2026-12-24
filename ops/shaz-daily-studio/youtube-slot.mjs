// When the daily short goes out on YouTube. On Buffer's free plan a YouTube channel gets 1 post per 24 hours (3 on a paid
// plan; Instagram 50, TikTok 30). The studio finishes at a slightly different minute every morning, so posting right away was refused
// whenever today was a few minutes earlier than yesterday (Dec 15, 17 and 24, 2026). A fixed time keeps posts a day apart.
export const YOUTUBE_POST_HOUR = 12; // noon Central
const TZ = "America/Chicago";
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/** Today at `hour` o'clock Central. */
function centralToday(hour, now) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(now).map((p) => [p.type, Number(p.value)]),
  );
  const thisMinute = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS;
  return thisMinute + (hour * 60 - parts.hour * 60 - parts.minute) * MINUTE_MS;
}

/**
 * When the day's other videos go out: 1 PM, then 6 PM Central, so they don't compete with each
 * other. After a late run they still keep three hours between them. `index` 0 is the second video of the day.
 */
export function extraVideoSlot(index, now = new Date()) {
  return new Date(Math.max(centralToday(13 + 5 * index, now), now.getTime() + 3 * (index + 1) * 60 * MINUTE_MS));
}

/**
 * The moment to publish on YouTube: noon Central today (or `from`, for the day's other videos), but never less than 24 hours and a minute after the last post.
 * Returns null when that moment is already here, meaning post now.
 */
export function youtubeSlot({ now = new Date(), from = null, lastPostAt = null } = {}) {
  const start = from ? from.getTime() : centralToday(YOUTUBE_POST_HOUR, now);
  const last = lastPostAt ? Date.parse(lastPostAt) : Number.NaN;
  const due = Number.isFinite(last) ? Math.max(start, last + DAY_MS + MINUTE_MS) : start;
  return due <= now.getTime() + MINUTE_MS ? null : new Date(due);
}
