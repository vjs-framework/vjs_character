/**
 * Test commands for running the module before a character selector exists.
 * Enabled only with `set vjs_character_dev true`, and restricted by ACE `command.vjschar`:
 *   add_ace group.admin command.vjschar allow
 */
import {
  GENDERS,
  STATUS_SEVERITIES,
  defaultCharacterModel,
  isFreemodeModel,
  type CharacterStatus,
  type Gender,
  type Result,
  type StatusSeverity,
} from '../shared/api';
import type { CharacterService } from './service';
import type { Sessions } from './session';
import type { StatusService } from './status';

const USAGE =
  'usage: /vjschar list | create <first> <last> <yyyy-mm-dd> <gender> [model] | load <id> [force] | unload | delete <id> [force]' +
  ' | status <id> | setstatus <id> <key> <info|warning|danger> <none|load|delete|both> <minutes, 0 = never> <label…>' +
  ' | clearstatus <id> <owner> <key> | restore <id> | search <name or id> [deleted] | audit <id>';

/** Subcommands that don't need an in-game player (usable from the server console). */
const CONSOLE_OK = new Set(['delete', 'status', 'setstatus', 'clearstatus', 'restore', 'search', 'audit']);

const BLOCKS: Record<string, { blocksLoad: boolean; blocksDelete: boolean }> = {
  none: { blocksLoad: false, blocksDelete: false },
  load: { blocksLoad: true, blocksDelete: false },
  delete: { blocksLoad: false, blocksDelete: true },
  both: { blocksLoad: true, blocksDelete: true },
};

function describeStatus(s: CharacterStatus): string {
  const blocks = [s.blocksLoad && 'load', s.blocksDelete && 'delete'].filter(Boolean).join('+') || 'none';
  return `${s.owner}:${s.key} [${s.severity}, blocks ${blocks}${s.expiresAt ? `, until ${s.expiresAt}` : ''}] "${s.label}"`;
}

function reply(src: number, message: string): void {
  console.log(`[vjs_character] ${src > 0 ? `(${src}) ` : ''}${message}`);
  if (src > 0) emitNet('chat:addMessage', src, { args: ['vjs_character', message] });
}

function describe<T>(result: Result<T>, onOk: (value: T) => string): string {
  return result.ok ? onOk(result.value) : `error: ${result.reason}${result.message ? ` (${result.message})` : ''}`;
}

export function registerDevCommands(
  service: CharacterService,
  sessions: Sessions,
  statuses: StatusService,
  isReady: () => boolean,
): void {
  console.warn('[vjs_character] dev commands enabled (/vjschar) — disable vjs_character_dev in production');

  RegisterCommand(
    'vjschar',
    async (src: number, args: string[]) => {
      const [sub, ...rest] = args;
      if (!isReady()) return reply(src, 'error: not_ready (vjs_character is still starting)');
      const needsPlayer = !CONSOLE_OK.has(sub);
      if (needsPlayer && src <= 0) return reply(src, 'this subcommand must be run in-game');

      switch (sub) {
        case 'list': {
          const result = await service.listForPlayer(src);
          return reply(
            src,
            describe(result, (list) =>
              list.length === 0
                ? 'no characters'
                : list
                    .map((c) => `${c.id} ${c.identity.firstName} ${c.identity.lastName} (${c.model})${c.statuses.length ? ` {${c.statuses.map((s) => s.label).join(', ')}}` : ''}`)
                    .join(' | '),
            ),
          );
        }
        case 'create': {
          const [firstName, lastName, dateOfBirth, gender, model] = rest;
          if (!firstName || !lastName || !dateOfBirth || !(GENDERS as readonly string[]).includes(gender)) {
            return reply(src, USAGE);
          }
          const characterModel = defaultCharacterModel(gender as Gender);
          if (model) {
            characterModel.model = model;
            if (!isFreemodeModel(model)) characterModel.appearance = null;
          }
          const result = await service.create(src, {
            identity: { firstName, lastName, dateOfBirth, gender: gender as Gender },
            model: characterModel,
          });
          return reply(src, describe(result, (c) => `created ${c.id}`));
        }
        case 'load': {
          if (!rest[0]) return reply(src, USAGE);
          reply(src, `loading ${rest[0]}…`);
          const result = await sessions.load(src, rest[0], { ignoreBlocks: rest[1] === 'force' });
          return reply(src, describe(result, (c) => `loaded ${c.identity.firstName} ${c.identity.lastName}`));
        }
        case 'unload':
          return reply(src, describe(await sessions.unload(src, 'unload'), () => 'unloaded'));
        case 'delete': {
          if (!rest[0]) return reply(src, USAGE);
          return reply(src, describe(await service.delete(rest[0], { ignoreBlocks: rest[1] === 'force' }), () => `deleted ${rest[0]}`));
        }
        case 'status': {
          if (!rest[0]) return reply(src, USAGE);
          return reply(src, describe(await statuses.list(rest[0]), (l) => (l.length ? l.map(describeStatus).join(' | ') : 'no statuses')));
        }
        case 'setstatus': {
          const [id, key, severity, blocks, minutes, ...label] = rest;
          const flags = BLOCKS[blocks];
          const mins = Number(minutes);
          if (!id || !key || !(STATUS_SEVERITIES as readonly string[]).includes(severity) || !flags || !Number.isFinite(mins) || label.length === 0) {
            return reply(src, USAGE);
          }
          const expiresAt = mins > 0 ? new Date(Date.now() + mins * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z') : null;
          // Owner is vjs_character: dev statuses are set by this resource.
          const result = await statuses.set(GetCurrentResourceName(), id, key, {
            label: label.join(' '),
            severity: severity as StatusSeverity,
            ...flags,
            expiresAt,
          });
          return reply(src, describe(result, describeStatus));
        }
        case 'restore': {
          if (!rest[0]) return reply(src, USAGE);
          return reply(src, describe(await service.restore(rest[0]), (c) => `restored ${c.id} ${c.identity.firstName} ${c.identity.lastName}`));
        }
        case 'search': {
          const includeDeleted = rest.at(-1) === 'deleted';
          const query = (includeDeleted ? rest.slice(0, -1) : rest).join(' ');
          if (!query) return reply(src, USAGE);
          return reply(
            src,
            describe(await service.search({ query, includeDeleted, limit: 20 }), (list) =>
              list.length === 0
                ? 'no matches'
                : list
                    .map((c) => `${c.id} ${c.identity.firstName} ${c.identity.lastName} (${c.account})${c.deletedAt ? ` [deleted ${c.deletedAt}]` : ''}`)
                    .join(' | '),
            ),
          );
        }
        case 'audit': {
          if (!rest[0]) return reply(src, USAGE);
          return reply(
            src,
            describe(await service.auditLog(rest[0], { limit: 20 }), (list) =>
              list.length === 0
                ? 'no audit entries'
                : list.map((e) => `${e.createdAt} ${e.action} by ${e.actorResource}${e.actorSrc !== null ? `#${e.actorSrc}` : ''}`).join(' | '),
            ),
          );
        }
        case 'clearstatus': {
          const [id, owner, key] = rest;
          if (!id || !owner || !key) return reply(src, USAGE);
          return reply(src, describe(await statuses.clear(owner, id, key), () => `cleared ${owner}:${key}`));
        }
        default:
          return reply(src, USAGE);
      }
    },
    true,
  );
}
