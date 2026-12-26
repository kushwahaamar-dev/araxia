/** After this long with nothing to answer, an open phone page stops asking until someone touches it. */
export const QUIET_MS = 10 * 60_000;

/**
 * How long to rest before asking the mailbox again.
 * A server that holds a question open has already done the waiting. One that answers at once (the hosted site,
 * where a held request is paid for by the second) is asked often while an answer is likely and less often later.
 */
export function restMs(poll: { tookMs: number; sinceStartMs: number; failed?: boolean; tooMany?: boolean }): number {
  if (poll.tooMany) return 20_000;
  if (!poll.failed && poll.tookMs >= 5_000) return 0;
  const rest = poll.sinceStartMs < 60_000 ? 1_500 : poll.sinceStartMs < 180_000 ? 3_000 : 5_000;
  return poll.failed ? Math.max(rest, 3_000) : rest;
}
