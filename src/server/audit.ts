/**
 * Audit log (requirements §12). Recording never fails or delays the audited operation (AUD-5):
 * entries are written in the background and failures are only logged.
 */
import type { AuditAction } from '../shared/api';
import type { Repository } from './repository';

/** Who caused a change (AUD-2). Captured synchronously in each export handler. */
export interface Actor {
  /** `GetInvokingResource()`, or `vjs_character` for its own actions (purge, dev commands). */
  resource: string;
  /** The player's server id when the export took one, else null. */
  src: number | null;
}

export const SYSTEM_ACTOR: Actor = { resource: 'vjs_character', src: null };

export interface AuditRecord {
  characterId: string;
  account: string;
  action: AuditAction;
  actor: Actor;
  details?: unknown;
}

export class AuditLog {
  constructor(private readonly repo: Pick<Repository, 'insertAudit'>) {}

  record(entry: AuditRecord): void {
    const report = (e: unknown) => console.error(`[vjs_character] audit: failed to record ${entry.action} for ${entry.characterId}`, e);
    try {
      this.repo.insertAudit(entry).catch(report);
    } catch (e) {
      report(e); // even a synchronous failure must not reach the audited operation
    }
  }
}
