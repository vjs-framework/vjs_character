# vjs_character

Character CRUD, MySQL persistence, and loading characters into the game world.

**Not responsible for** choosing which character a player plays. A selector module calls `listCharacters` and then `loadCharacter`.

Follows [docs/module-interop.md](../../../docs/module-interop.md). The public contract is [`src/shared/api.ts`](src/shared/api.ts).

## Setup

1. Install [oxmysql](https://github.com/overextended/oxmysql/releases) into `resources/[standalone]/oxmysql`.
2. Build: `npm install && npm run build`. `dist/` is what the server runs.
3. Add to `server.cfg`:

```cfg
set mysql_connection_string "mysql://user:password@localhost/fivem?charset=utf8mb4"

ensure oxmysql
ensure vjs_character

# optional (defaults shown)
set vjs_character_identifier "license"          # license | license2 | discord | steam | fivem | xbl | live
set vjs_character_max_per_account 5            # DEPRECATED: only used when createCharacter gets no { limit }
set vjs_character_allowed_models "mp_m_freemode_01,mp_f_freemode_01"   # "*" = any model
set vjs_character_default_spawn "-1037.7,-2737.8,20.2,330.0"          # x,y,z,heading
set vjs_character_position_interval 30          # seconds between position saves (also the worst-case staleness on disconnect)
set vjs_character_purge_days 0                 # hard-delete soft-deleted characters after N days (0 = never)
set vjs_character_dev false                     # /vjschar test commands
```

The database schema is managed by versioned migrations in `sql/` (`001_init.sql`, …). Pending migrations are applied on start, in order, and each one is recorded in the shared `vjs_migrations` table. If a migration fails, the resource logs the error and doesn't finish starting. Databases created from the old `sql/schema.sql` adopt `001_init.sql` automatically.

**Adding a migration:** create `sql/NNN_<name>.sql` with the next number (lowercase, digits, underscores). End each statement with `;` at the end of a line. Write DDL idempotently (`IF NOT EXISTS`), because MySQL commits DDL immediately, so a half-applied migration is retried on the next start. Never edit a migration once it has been released: add a new one.

> ⚠️ **`vjs_character_identifier` decides who owns which character.** Characters are stored against the full identifier (`license:…`). Changing the type later orphans existing characters until they are migrated. Players without the configured identifier (e.g. no Discord linked) get `no_account` from every account-scoped call.

OneSync must be enabled (it is by default, and always on in FiveM for GTAV Enhanced); positions are read on the server.

Works on FiveM for GTAV Enhanced (the local Docker stack runs it). Enhanced **reuses server ids** after a disconnect: vjs_character checks that a player is still the same connection after every wait (FR-S-11). Modules that call an export and then act on `src` (e.g. `emitNet` the result to it) should check the same way. Easiest: compare `getAccount(src)` before and after, or re-check on `playerDropped`.

## Data

| Part | Contents |
|---|---|
| `identity` | `firstName`, `lastName` (1–50 letters, spaces, `'` or `-`, starting with a letter, never two separators in a row; stored trimmed with whitespace collapsed), `dateOfBirth` (`YYYY-MM-DD`), `gender` |
| `model` | `model` (ped name), `appearance` (head blend, face features, overlays, hair, eyes; freemode only, and **must** be `null` for any other model), `clothing` (components 1, 3–11 and props 0, 1, 2, 6, 7) |
| `metadata` | Free-form JSON (max 64 KB). Top-level keys are namespaced by the owning module, e.g. `metadata.vjs_inventory` |
| `position` | Last saved `{ x, y, z, heading }` |

IDs are UUIDs. Deletes are soft (`deleted_at`).

## API

### Server exports (`exports.vjs_character`)

Calls that touch the database return `Promise<Result<T>>`, where `Result<T>` is `{ ok: true, value } | { ok: false, reason, message? }`.

| Export | Notes |
|---|---|
| `createCharacter(src, { identity, model, metadata? }, { limit? })` | Validates input and enforces the model allowlist. `limit` (integer ≥ 1) is the account's maximum number of live characters, checked atomically with the insert. Selectors pass their slot count. Without it, the deprecated `vjs_character_max_per_account` applies |
| `getCharacter(id)` | **Deprecated**, use `findCharacter`. Returns `Character \| null`, and also `null` when the DB fails |
| `findCharacter(id)` / `findCharactersByAccount(account, { includeModel? })` | Like `getCharacter` / `listCharactersByAccount`, but return `Result`: `ok(null)` / `ok([])` for nothing found, `db_error` when the DB fails |
| `restoreCharacter(id, { limit? })` | **Admin.** Undo a soft delete (until it's purged). `limit` works like `createCharacter`'s |
| `searchCharacters({ query?, account?, includeDeleted?, limit? })` | **Admin.** Search across accounts: exact id, or a case-insensitive prefix of the first, last or full name |
| `getAuditLog(characterId, { limit? })` | **Admin.** Who changed what, newest first. Survives the character being purged |
| `listCharacters(src, { includeModel? })` / `listCharactersByAccount(account)` | Return summaries, most recently played first. With `includeModel: true`, each summary also carries `characterModel` (the full model, with appearance and clothing), still in one query |
| `updateIdentity(id, patch)` / `updateModel(id, patch)` | Take partial patches. A model change on a loaded character is applied live |
| `deleteCharacter(id, { ignoreBlocks? })` | Soft delete. Returns `already_active` while the character is loaded, and `blocked` while a status has `blocksDelete` (`ignoreBlocks` is for admin tools only) |
| `loadCharacter(src, id, { spawn?, ignoreBlocks? })` | Checks ownership, and returns `blocked` while a status has `blocksLoad` (`ignoreBlocks` is for admin tools only). Spawns at `spawn`, else the last position, else the default spawn. Resolves once the ped is in the world. Switches characters if one is already loaded |
| `unloadCharacter(src)` | Saves the position and clears the session. What the player sees next is up to the caller |
| `getActiveCharacter(src)`, `getActiveCharacterId(src)`, `getPlayerByCharacterId(id)`, `getAccount(src)` | Synchronous, read from memory |
| `setStatus(characterId, key, input)` / `clearStatus(characterId, key)` | Set or clear **your** status on any live character, loaded or not. The owner is the calling resource. See [Statuses](#statuses) |
| `getStatuses(characterId)` / `adminClearStatus(characterId, owner, key)` | Read all statuses / clear any owner's status (admin cleanup) |
| `getMetadata(src, key)` / `setMetadata(src, key, value)` | Only for the active character. Writes go straight to the DB; `null` removes the key |
| `setMetadataById(characterId, key, value)` | Same, for any live character, loaded or not (e.g. paying someone who's offline). Updates the live copy if they're loaded |

**Trust model.** Exports trust their server-side callers. Only `loadCharacter` checks that the player's account owns the character. A module that exposes these operations to clients (e.g. the selector) must check ownership itself, for example by comparing against `listCharacters(src)`.

### Contract helpers

These pure functions live in `api.ts` and are imported as values: `import { defaultCharacterModel } from '@vjs/character'`. They're bundled into your module, so they work without calling vjs_character.

- `defaultCharacterModel(gender)`: a valid starting model. Female freemode for `female`, otherwise male freemode, with `defaultAppearance()` and `emptyClothing()`
- `defaultAppearance()`, `emptyClothing()`: fresh objects each call
- `isFreemodeModel(model)`, `FREEMODE_MALE`, `FREEMODE_FEMALE`

### Client exports

- `applyCharacterModel(model)`: preview on the local player's ped, changing its model if needed (not persisted)
- `applyCharacterModelToPed(ped, model)`: dress any existing ped, e.g. a local lineup ped (not persisted). It can't change the ped's model, so create the ped with `model.model` first. Returns `false` if the model is invalid, the ped doesn't exist, or its model doesn't match
- `readCharacterModel()`: read the current ped's model, appearance and clothing
- `isLoaded()`

`readCharacterModel()` only knows the model *name* for freemode peds and models applied through this resource, because the game only exposes a hash.

### Readiness

`GlobalState.vjs_character` (replicated) is `{ ready: boolean }`. It turns `true` once migrations and the restart rehydration are done, and goes back to `false` while the resource stops or restarts. If a migration fails, it stays `false`. Until it's `true`, every async export fails with `not_ready` (`getCharacter` returns `null` and `listCharactersByAccount` returns `[]`). Sync memory reads just find nothing.

Wait for it with a change handler rather than polling. Check the current value too, in case vjs_character was ready before you started:

```ts
import { CHARACTER_GLOBAL_STATE_KEY, type CharacterGlobalState } from '@vjs/character';

const isReady = () => (GlobalState[CHARACTER_GLOBAL_STATE_KEY] as CharacterGlobalState | undefined)?.ready === true;

const cookie = AddStateBagChangeHandler(CHARACTER_GLOBAL_STATE_KEY, 'global', (_bag: string, _key: string, value: CharacterGlobalState | null) => {
  if (value?.ready) onCharacterReady();
});
if (isReady()) onCharacterReady();
// RemoveStateBagChangeHandler(cookie) on your own onResourceStop
```

### State bag

`Player(src).state.vjs_character` (replicated) holds `{ id, identity }`. It is present only while a character is in the world. It survives a resource restart: after `ensure vjs_character`, active characters are reloaded from it with no respawn.

### Events

| Event | Side | Payload |
|---|---|---|
| `vjs:character:server:created` | server | `{ account, character: CharacterSummary }` |
| `vjs:character:server:updated` | server | `{ id, fields: ('identity' \| 'model' \| 'metadata')[], keys?: string[] }`. `keys` names the metadata keys written |
| `vjs:character:server:deleted` | server | `{ id, account }` |
| `vjs:character:server:restored` | server | `{ id, account }` |
| `vjs:character:server:loaded` | server | `{ src, character }` |
| `vjs:character:server:unloaded` | server | `{ src, characterId, reason: 'unload' \| 'switch' \| 'dropped' }` |
| `vjs:character:server:statusChanged` | server | `{ characterId, owner, key, status: CharacterStatus \| null }` (not emitted on expiry) |
| `vjs:character:client:loaded` | client (local) | `{ character: { id, identity } }` |
| `vjs:character:client:unloaded` | client (local) | `{ characterId, reason }` |

## Metadata

Each character has a free-form JSON `metadata` object (max 64 KB) for other modules' data. Top-level keys are namespaced by the module that owns them (`metadata.vjs_inventory`), and only that module writes its key.

**Every `setMetadata` / `setMetadataById` call is a database write of the whole object.** That's deliberate (it's simple and durable), but it means data that changes often, like hunger or thirst ticking every few seconds, doesn't belong here as-is. Keep it in your module's memory and write it every minute or so (and on `unloaded`), or store it in your own table keyed by character id. Each write broadcasts `vjs:character:server:updated` with `keys`, so listeners can skip keys they don't own.

## Statuses

Other modules (jail, medical…) can put **statuses** on a character. Selectors show them, and they can stop the character from being played or deleted:

```ts
const character = globalThis.exports.vjs_character as unknown as VjsCharacterServerExports;

await character.setStatus(characterId, 'sentence', {
  label: 'In jail',                   // plain text, 1–100 chars, shown to the player
  detail: 'Armed robbery: 45 months', // optional, ≤ 500 chars
  severity: 'danger',                 // info | warning | danger
  blocksLoad: true,                   // loadCharacter → { ok: false, reason: 'blocked' }
  blocksDelete: true,                 // deleteCharacter → blocked (no escaping a sentence by deleting)
  expiresAt: '2026-12-24T18:00:00Z',  // optional; the status vanishes by itself at that time
});
await character.clearStatus(characterId, 'sentence'); // early release
```

- Statuses are keyed by `(owner, key)`, and the owner is always the **calling resource**, so modules can't overwrite each other's statuses. A character can have at most 32.
- They work on characters that aren't loaded. Blocks apply even while the owning resource is stopped (fail closed). Setting a block on a character who's already in the world doesn't remove them.
- `listCharacters` includes each character's `statuses`, ordered most severe first, then most recently updated.
- ⚠️ **Statuses are public to the character's player.** `label` and `detail` are sent to their client, so never put secrets, internal ids or staff notes in them.
- If a module is uninstalled, clear its leftovers with `adminClearStatus` or `/vjschar clearstatus <id> <owner> <key>`.

## Deprecations

| Deprecated | Replacement | Since |
|---|---|---|
| `vjs_character_max_per_account` convar | `createCharacter(…, { limit })`: the selector owns the limit | 0.1.x (2026-12-10) |
| `getCharacter(id)` | `findCharacter(id)`, which tells "not found" (`ok(null)`) from "DB down" (`db_error`) | 0.1.x (2026-12-11) |
| `listCharactersByAccount(account)` | `findCharactersByAccount(account)`, same reason | 0.1.x (2026-12-11) |

Deprecated items keep working for at least one release (interop rule 8). Setting the convar logs a warning on start.

## Spawning notes

- After an unload (and after a failed or timed-out spawn), the player's ped is **frozen, invisible to everyone, without collision, invincible and without control** until the next successful spawn. What the player *sees* meanwhile (camera, UI) is up to the caller, e.g. the character selector.
- A model change on a loaded character keeps its health and armour. Weapons are up to the weapons module.
- If `spawnmanager` is running, vjs_character disables its auto-spawn, because this resource does the spawning. Respawning after death is not handled here.
- The loading screen is shut down after the first spawn.

## Development

```sh
npm run build      # bundle to dist/
npm run watch      # rebuild on change
npm run typecheck  # tsc for server, client and shared
```

Test without a selector by setting `vjs_character_dev true` and granting the command ACE, e.g. `add_ace group.admin command.vjschar allow`:

```
/vjschar create Jane Doe 1990-05-01 female
/vjschar list
/vjschar load <id> [force]       # force = ignore blocksLoad
/vjschar unload
/vjschar delete <id> [force]     # force = ignore blocksDelete
/vjschar status <id>
/vjschar setstatus <id> <key> <info|warning|danger> <none|load|delete|both> <minutes, 0 = never> <label…>
/vjschar clearstatus <id> <owner> <key>
/vjschar restore <id>
/vjschar search <name or id> [deleted]
/vjschar audit <id>
```

Statuses set with `setstatus` are owned by `vjs_character`. `delete`, `status`, `setstatus`, `clearstatus`, `restore`, `search` and `audit` also work from the server console.
