import type { CharacterError, Result } from '../shared/api';

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });

export const fail = <T = never>(reason: CharacterError, message?: string): Result<T> =>
  message === undefined ? { ok: false, reason } : { ok: false, reason, message };

export function dbError<T = never>(e: unknown): Result<T> {
  console.error('[vjs_character] database error', e);
  return fail('db_error');
}

export const playerExists = (src: number): boolean =>
  Number.isInteger(src) && src > 0 && GetPlayerName(String(src)) !== null && GetPlayerName(String(src)) !== '';

/**
 * Serialises async work per key so concurrent writes to the same character apply in order.
 */
export class KeyedQueue {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(task, task);
    const tail = next.catch(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return next;
  }
}
