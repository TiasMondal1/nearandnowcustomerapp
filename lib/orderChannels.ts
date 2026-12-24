// Sends one request over two channels and takes the first answer. Used for placing an order (lib/orderService.ts):
// the checkout function first, the main API when that one is slow or unreachable. Only for requests the server
// de-duplicates (an Idempotency-Key), because both channels may carry the same request at once.
//
// Rules:
//  - the second channel starts after `hedgeMs` without an answer, or at once when the first one fails to answer;
//  - a refusal ("prices changed", "out of stock") is final, but never reported while the other channel is still
//    working: the customer must not read "Order failed" for an order the other channel is about to place;
//  - "still being placed" and lost answers are asked again until `deadlineMs`, which bounds the whole wait;
//  - giving up reports the failure that says most about the order: one that may exist is never reported as a plain
//    "you are offline" because the phone went offline afterwards.

export type ChannelOutcome = 'refused' | 'pending' | 'unanswered' | 'unreachable';

export type TwoChannelOptions<T> = {
  /** `timeoutMs` is what is left of the overall deadline. */
  first: (timeoutMs: number) => Promise<T>;
  second: (timeoutMs: number) => Promise<T>;
  /**
   * refused = the server said no · pending = the order is still being placed · unanswered = sent, but no answer came in
   * time, so the order may exist · unreachable = no usable answer (offline, server down).
   */
  classify: (error: unknown) => ChannelOutcome;
  hedgeMs: number;
  deadlineMs: number;
  /** Pause before asking again. */
  retryPauseMs?: number;
};

/** An attempt started with less than this left could not finish. */
const MIN_ATTEMPT_MS = 1000;
/** Which failure to report when giving up: a higher one outlives a later, lower one. */
const SAYS_MORE = { unreachable: 0, unanswered: 1, pending: 2 } as const;
/** Failed attempts (offline, no answer, server down) before giving up early. */
const MAX_UNREACHABLE = 3;

export function sendOnTwoChannels<T>(options: TwoChannelOptions<T>): Promise<T> {
  const { first, second, classify, hedgeMs, deadlineMs, retryPauseMs = 600 } = options;
  const endsAt = Date.now() + deadlineMs;

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let running = 0;
    let secondStarted = false;
    let unreachable = 0;
    let lastSays = 0;
    let refusal: { error: unknown } | null = null;
    let lastError: unknown;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (act: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      act();
    };

    const run = (send: (timeoutMs: number) => Promise<T>) => {
      running += 1;
      send(Math.max(MIN_ATTEMPT_MS, endsAt - Date.now())).then(
        (value) => finish(() => resolve(value)),
        (error: unknown) => {
          running -= 1;
          onFailure(error);
        },
      );
    };

    const startSecond = () => {
      if (settled) return;
      if (timer) clearTimeout(timer);
      timer = undefined;
      secondStarted = true;
      run(second);
    };

    const onFailure = (error: unknown) => {
      if (settled) return;
      const outcome = classify(error);
      if (outcome === 'refused') refusal ??= { error };
      else if (SAYS_MORE[outcome] >= lastSays) {
        lastSays = SAYS_MORE[outcome];
        lastError = error;
      }
      if (outcome === 'unreachable' || outcome === 'unanswered') unreachable += 1;
      if (running > 0) return; // the other channel may still place it
      if (refusal) {
        const { error: said } = refusal;
        finish(() => reject(said));
        return;
      }
      if (!secondStarted) {
        startSecond();
        return;
      }
      if (unreachable >= MAX_UNREACHABLE || endsAt - Date.now() < MIN_ATTEMPT_MS + retryPauseMs) {
        finish(() => reject(lastError));
        return;
      }
      timer = setTimeout(startSecond, retryPauseMs);
    };

    timer = setTimeout(startSecond, hedgeMs);
    run(first);
  });
}
