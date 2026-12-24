// Sends one request over two channels and takes the first answer. Used for placing an order (lib/orderService.ts):
// the checkout function first, the main API when that one is slow or unreachable. Only for requests the server
// de-duplicates (an Idempotency-Key), because both channels may carry the same request at once.
//
// Rules:
//  - the second channel starts after `hedgeMs` without an answer, or at once when the first one fails to answer;
//  - a refusal ("prices changed", "out of stock") is final, but never reported while the other channel is still
//    working: the customer must not read "Order failed" for an order the other channel is about to place;
//  - "still being placed" and lost answers are asked again until `deadlineMs`, which bounds the whole wait.

export type ChannelOutcome = 'refused' | 'pending' | 'unreachable';

export type TwoChannelOptions<T> = {
  /** `timeoutMs` is what is left of the overall deadline. */
  first: (timeoutMs: number) => Promise<T>;
  second: (timeoutMs: number) => Promise<T>;
  /** refused = the server said no · pending = the order is still being placed · unreachable = no usable answer. */
  classify: (error: unknown) => ChannelOutcome;
  hedgeMs: number;
  deadlineMs: number;
  /** Pause before asking again. */
  retryPauseMs?: number;
};

/** An attempt started with less than this left could not finish. */
const MIN_ATTEMPT_MS = 1000;
/** Failed attempts in a row (offline, server down) before giving up early. */
const MAX_UNREACHABLE = 3;

export function sendOnTwoChannels<T>(options: TwoChannelOptions<T>): Promise<T> {
  const { first, second, classify, hedgeMs, deadlineMs, retryPauseMs = 600 } = options;
  const endsAt = Date.now() + deadlineMs;

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let running = 0;
    let secondStarted = false;
    let unreachable = 0;
    let sawPending = false;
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
      // "Still being placed" outlives a later offline error: the order may exist, and that is what must be said.
      else if (outcome === 'pending' || !sawPending) lastError = error;
      if (outcome === 'pending') sawPending = true;
      if (outcome === 'unreachable') unreachable += 1;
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
