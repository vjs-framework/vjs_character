import type { IdentifierType } from './config';

/**
 * Resolves a player's account identifier (e.g. `license:abc…`) for the configured type.
 * Identifiers can't change during a session, so results are cached per server id.
 *
 * Also hands out a **connection token** per server id. Server ids are reused after a
 * disconnect (FiveM for GTAV Enhanced), so code that awaits between resolving a player and
 * acting on them must check the token is unchanged, or it may act on whoever got the id next.
 */
export class AccountResolver {
  private readonly cache = new Map<number, string | null>();
  private readonly generations = new Map<number, number>();

  constructor(private readonly type: IdentifierType) {}

  get(src: number): string | null {
    const cached = this.cache.get(src);
    if (cached !== undefined) return cached;

    const player = String(src);
    const prefix = `${this.type}:`;
    let found: string | null = null;
    const count = GetNumPlayerIdentifiers(player);
    for (let i = 0; i < count; i++) {
      const id = GetPlayerIdentifier(player, i);
      if (id?.startsWith(prefix)) {
        found = id;
        break;
      }
    }

    // Only cache for connected players (count is 0 for unknown ids).
    if (count > 0) this.cache.set(src, found);
    return found;
  }

  /** Changes whenever the player holding `src` disconnects (see class comment). */
  token(src: number): number {
    return this.generations.get(src) ?? 0;
  }

  /** Call synchronously when `src` drops, before any await. */
  forget(src: number): void {
    this.cache.delete(src);
    this.generations.set(src, this.token(src) + 1);
  }
}
