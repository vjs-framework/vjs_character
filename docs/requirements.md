# vjs_character: Requirements

| | |
|---|---|
| Module version | 0.1.0 |
| Status | **Reviewed (2026-12-10), implemented (2026-12-11).** Every open question is decided and the whole [§13 backlog](#13-implementation-backlog) is built. Requirements marked **Changed (Qn, implemented)** differ from the original code because of a review decision |
| Contract | [`src/shared/api.ts`](../src/shared/api.ts) |
| Interop rules | [docs/module-interop.md](../../../../docs/module-interop.md) |

Every requirement below was reverse-engineered from the code as it stands. A requirement describes what the module does **today**. The review questions and their decisions are in [§11](#11-open-questions-decisions). Where a decision changed the original behaviour, the requirement is marked **Changed (Qn, implemented)**, and the work is recorded in the [§13 backlog](#13-implementation-backlog).

Conventions: **must** = required behaviour, **should** = expected but not strictly enforced. The `Source` column points at the implementation, for traceability.

---

## 1. Purpose and scope

vjs_character owns the **character** entity: one playable persona belonging to a player account. It provides:

- creating, reading, updating and deleting characters, persisted in MySQL;
- loading a character into the game world (spawning the ped) and unloading it;
- tracking which player currently plays which character, and exposing that to other modules;
- a per-character metadata store that other modules can use.

### 1.1 Out of scope

| ID | Not the responsibility of vjs_character |
|---|---|
| OOS-1 | Choosing which character a player plays (character selection UI/flow). A selector module does this |
| OOS-2 | The character creator UI. The module only offers preview/read client exports |
| OOS-3 | Respawning after death |
| OOS-4 | What the player sees after an unload (e.g. returning to a selector screen) |
| OOS-5 | Ownership checks on behalf of client-facing modules, except in `loadCharacter` (see FR-SEC-2) |
| OOS-6 | Data owned by other modules (inventory, money, jobs…), beyond hosting it in `metadata` |

## 2. Glossary

| Term | Meaning |
|---|---|
| **Account** | The player's identifier of the configured type, stored in full, e.g. `license:abc…` |
| **Character** | A persisted persona: identity, model, metadata and position |
| **Active / loaded** | A character whose ped has been confirmed in the world for a player |
| **Session** | The in-memory record of an active character (server) |
| **`src`** | A player's server id |

---

## 3. Data requirements

### 3.1 Character entity

| ID | Requirement | Source |
|---|---|---|
| DATA-1 | Each character must have a UUID v4 `id`, generated server-side | `service.ts:123` |
| DATA-2 | Each character must belong to exactly one account. The account can't be changed through the API | `service.ts:104`, `repository.ts` |
| DATA-3 | A character must hold `identity`, `model` (model name, appearance, clothing), `metadata`, `position`, and the timestamps `createdAt`, `updatedAt`, `lastPlayedAt` | `api.ts:113` |
| DATA-4 | All timestamps must be stored in UTC and exposed as ISO-8601 strings with no milliseconds (`YYYY-MM-DDTHH:MM:SSZ`) | `repository.ts:17`, `session.ts:285` |
| DATA-5 | `position` must be `null` until the character has been played and a position saved | `api.ts:121` |
| DATA-6 | `lastPlayedAt` must be `null` until the first successful load, and updated on every successful load | `session.ts:149,154` |
| DATA-7 | `updatedAt` must change on identity, model and metadata writes, but **not** on position saves or `lastPlayedAt` updates | `repository.ts:189` |
| DATA-8 | A character summary (`CharacterSummary`) must expose only `id`, `identity`, model name and `lastPlayedAt` | `api.ts:129` |

### 3.2 Identity

| ID | Requirement | Source |
|---|---|---|
| DATA-ID-1 | `firstName` and `lastName` are required, 1–50 characters after normalising (DATA-ID-2), start with a letter, contain only Unicode letters, spaces, apostrophes and hyphens, and never have two separators in a row (any mix of space, `'` and `-`, e.g. `--`, `''`, `Mary - Jane`). Trailing separators are allowed | `validation.ts:validateName` |
| DATA-ID-2 | Names must be validated and stored in normalised form: trimmed, with every run of whitespace collapsed to one space (`normaliseName`, shared by client and server). Capitalisation is kept as entered. Existing names are normalised whenever their identity is next updated (Q4 ✅, implemented) | `validation.ts:normaliseName`, `service.ts:31` |
| DATA-ID-3 | `dateOfBirth` must be a real calendar date in `YYYY-MM-DD` form, from 1900-01-01 up to today inclusive | `validation.ts:44` |
| DATA-ID-4 | `gender` must be one of `male`, `female`, `other` | `api.ts:13` |
| DATA-ID-5 | Names need not be unique, either per account or globally | n/a |

### 3.3 Model, appearance and clothing

| ID | Requirement | Source |
|---|---|---|
| DATA-M-1 | `model` must be a ped model name of 1–64 characters `[A-Za-z0-9_]`, stored lower-cased | `validation.ts:146`, `service.ts:44` |
| DATA-M-2 | Only models in the configured allowlist (CFG-3) may be set, on create and on update. Loading is deliberately **not** checked (Q18): removing a model from the allowlist doesn't make existing characters unplayable. Admins migrate them with `updateModel` | `service.ts:112,206` |
| DATA-M-3 | `appearance` is either `null` or a full appearance object, and must be `null` for models other than `mp_m_freemode_01` / `mp_f_freemode_01` (case-insensitive). It's rejected as `invalid` on create, on client `applyCharacterModel`, and on the **merged** result of `updateModel` (so switching to a non-freemode model needs `appearance: null` in the same patch). Gender is deliberately independent of the model (Q3 ✅, implemented) | `validation.ts:validateAppearanceForModel`, `service.ts:updateModel` |
| DATA-M-4 | Appearance has to match the GTA natives 1:1 and stay within these ranges: head-blend parents 0–45, mixes 0–1, exactly 20 face features in −1..1, exactly 13 head overlays (index 0–255 where 255 = none, opacity 0–1, colours 0–255), hair style/texture/colour/highlight 0–1023, eye colour 0–63 | `validation.ts:73` |
| DATA-M-5 | Clothing must be a list of components and a list of props. Components are limited to ids 1, 3–11 (drawable 0–4095, texture 0–255). Props are limited to ids 0, 1, 2, 6, 7 (drawable −1..4095 where −1 = no prop, texture 0–255). Duplicate ids aren't allowed | `validation.ts:113` |
| DATA-M-6 | Clothing may be partial. Omitted components/props fall back to the ped's default variation | `defaults.ts:21`, `spawn.ts:65` |
| DATA-M-7 | Unknown fields in model input must be stripped before persisting | `service.ts:41` |

### 3.4 Metadata

| ID | Requirement | Source |
|---|---|---|
| DATA-MD-1 | Metadata must be a plain, JSON-serialisable object no larger than 64 KB (UTF-8 encoded) | `validation.ts:165` |
| DATA-MD-2 | Top-level keys **should** be namespaced by the owning module (`metadata.vjs_inventory`), and only that module should write its key. This is a convention and isn't enforced | `api.ts:107` |
| DATA-MD-3 | Metadata is stored as JSON round-tripped values, so non-JSON values (functions, `undefined`, class instances) are dropped or flattened | `service.ts:250` |

### 3.5 Persistence

| ID | Requirement | Source |
|---|---|---|
| DATA-P-1 | Characters must be stored in MySQL/MariaDB through oxmysql, in table `vjs_characters` (utf8mb4) | `sql/001_init.sql` |
| DATA-P-2 | The schema must be managed by **versioned migrations**: numbered files `sql/NNN_<name>.sql` (`001_init.sql`, `002_statuses.sql`, …), applied in order on resource start, each exactly once. Applied versions are recorded in a shared table, `vjs_migrations (module, version, name, applied_at)`, keyed by `(module, version)`. The module key is the fixed name `vjs_character`, not the resource name, so renaming the folder doesn't re-run migrations. `001_init.sql` is idempotent (`CREATE TABLE IF NOT EXISTS`), so existing installs created from the old `schema.sql` adopt it cleanly. A failed migration must stop startup (no rehydration, no position tracking, and later no `ready`, Q15), log the error, and leave later migrations unapplied. Each migration runs in one transaction with its tracking row. MySQL commits DDL implicitly, so DDL must be written idempotently. File names that break the pattern, and duplicate versions, are fatal. Applied versions with no file, renamed files and out-of-order files are logged as warnings. Assumes one server per database (Q14 ✅, implemented) | `migrations.ts`, `migration-plan.ts`, `main.ts:65` |
| DATA-P-3 | Deletes must be soft: they set `deleted_at`. Soft-deleted characters must be invisible to every read and write, and must not count toward the per-account limit | `repository.ts` |
| DATA-P-5 | **Changed (Q6, implemented): restore.** A new admin export, `restoreCharacter(id, { limit? }): Promise<Result<CharacterSummary>>`, clears `deleted_at`. With `limit`, it fails with `limit_reached` when the account already has that many live characters, checked under the same per-account guard as create (the selector passes its slot count, as for create). It fails with `not_found` if the character doesn't exist, is live, or has been purged. On success it broadcasts a new event, `vjs:character:server:restored` `{ id, account }`. There's no player-facing restore | n/a |
| DATA-P-6 | **Changed (Q6, implemented): purge.** Characters soft-deleted more than `vjs_character_purge_days` days ago (default `0` = never) must be hard-deleted, along with their statuses. The purge runs on resource start and then every 24 h. Nothing is broadcast, because purged characters are already invisible | n/a |
| DATA-P-4 | Migration files must not be streamed to clients | `fxmanifest.lua:13` |

---

## 4. Functional requirements: character management (server)

| ID | Requirement | Source |
|---|---|---|
| FR-C-1 | **Create.** `createCharacter(src, input, options?)` must create a character for the player's account after validating identity, model and metadata (metadata defaults to `{}`). `options.limit` (integer ≥ 1, else `invalid`) is the maximum number of live characters for the account. Without it, the deprecated `max_per_account` (CFG-2) applies (multicharacter Q3, implemented) | `service.ts:create` |
| FR-C-2 | Create must fail with `no_account` if the player lacks the configured identifier, `invalid` on validation, allowlist or option failure, and `limit_reached` when the account already has `limit` live characters | `service.ts:create` |
| FR-C-3 | Concurrent creates for the same account must not be able to exceed the limit, whichever limit each caller passes: the count and insert run under a per-account guard. A second create while one is running fails with `busy`, rather than queueing (Q5 ✅, kept) | `service.ts:create` |
| FR-C-4 | Create must return the full persisted character and broadcast `vjs:character:server:created` | `service.ts:134` |
| FR-C-5 | **Get.** `getCharacter(id)` must return the freshest copy: the in-memory one if the character is active, else the DB. It returns `null` when the character isn't found **and** on a DB error. **Changed (Q12, implemented):** a new export, `findCharacter(id): Promise<Result<Character \| null>>`, has the same freshness rule, but returns `ok(null)` for not found and `db_error` on failure. `getCharacter` is marked `@deprecated` (interop rule 8) and removed in a later release | `service.ts:144` |
| FR-C-6 | **List.** `listCharacters(src)` and `listCharactersByAccount(account)` must return summaries, ordered by most recently played first, then never-played ones by creation date (oldest first). `listCharactersByAccount` returns `[]` on a DB error. **Changed (Q12, implemented):** a new export, `findCharactersByAccount(account): Promise<Result<CharacterSummary[]>>`, returns `db_error` on failure. `listCharactersByAccount` is marked `@deprecated` With `listCharacters(src, { includeModel: true })` each summary also carries `characterModel` (full model). It's still one query, and `includeModel` must be a boolean, else `invalid` (implemented, for the multicharacter lineup) | `repository.ts:listByAccount` |
| FR-C-7 | **Update identity.** `updateIdentity(id, patch)` must accept a partial patch, validate only the fields provided, merge, persist, and broadcast `updated` with `fields: ['identity']` | `service.ts:176` |
| FR-C-8 | **Update model.** `updateModel(id, patch)` must accept a partial patch (model, appearance or clothing), validate, re-check the allowlist on the merged result, persist, and broadcast `updated` with `fields: ['model']` | `service.ts:197` |
| FR-C-9 | If the character is active, a model update must be applied live to the player's ped. When the model name is unchanged, only appearance and clothing are re-applied to the existing ped, with no ped swap. **Changed (Q10, implemented):** when the model changes, health and armour must be kept across the swap. Weapons aren't handled here. The weapons module reacts to `updated` with `fields: ['model']` | `service.ts:212`, `spawn.ts:42` |
| FR-C-10 | If the character is active, identity updates must refresh the state bag | `session.ts:72` |
| FR-C-11 | **Delete.** `deleteCharacter(id)` must soft-delete and broadcast `vjs:character:server:deleted`. It must fail with `already_active` while the character is loaded or being loaded by anyone | `service.ts:265` |
| FR-C-12 | Writes to the same character (identity, model, metadata, delete) must be serialised so they apply in call order | `util.ts:19` |
| FR-C-13 | Writes must reach the DB before memory, events and state bags are updated. A failed DB write must leave memory unchanged | `service.ts` |

## 5. Functional requirements: session lifecycle

### 5.1 Loading

| ID | Requirement | Source |
|---|---|---|
| FR-S-1 | `loadCharacter(src, id, options?)` must put the character's ped into the world for that player and resolve only after the client confirms the spawn | `session.ts:83` |
| FR-S-2 | The spawn position is `options.spawn` if given (validated), else the last saved position, else the configured default spawn | `session.ts:111` |
| FR-S-3 | Load must fail with: `invalid` if the player isn't connected or `spawn` is malformed; `no_account`; `not_found`; `not_owner` when the character belongs to another account; `busy` if a load is already in progress for this player; `already_active` if the character is loaded or being loaded by anyone (including this player) | `session.ts:83` |
| FR-S-4 | A character may be active for at most one player at a time, and a player may have at most one active character | `session.ts:41-42` |
| FR-S-5 | Loading while another character is active must first unload the current one with reason `switch`. If the new spawn then fails, the player is left with **no** active character. This is intended (Q9): the caller recovers, e.g. the selector reopens selection | `session.ts:109` |
| FR-S-6 | The spawn must time out after 30 s (hard-coded) with `spawn_timeout`. A late confirmation after the timeout must be ignored. **Changed (Q11, implemented):** on timeout the server must send the client an internal `spawnAborted { requestId }`. If that request's spawn is still running or has finished, the client must put the ped in the unloaded state (FR-U-4), so no live ped exists without a session | `session.ts:121`, `config.ts:45` |
| FR-S-7 | A client-reported failure must resolve with `spawn_failed` and the client's error message, truncated to 200 characters | `session.ts:144` |
| FR-S-8 | A player who disconnects during a load must resolve the pending load with `spawn_failed` ("player dropped") | `session.ts:198` |
| FR-S-9 | On successful load the server must, in this order: record the session, write the state bag, update `lastPlayedAt`, broadcast `vjs:character:server:loaded` (full character), and notify the client, which re-broadcasts `vjs:character:client:loaded` locally | `session.ts:149` |
| FR-S-10 | Activation must re-read the character from the DB **inside the per-character write queue**, after the client confirms the spawn. The pending load stays registered until activation finishes, so `isInUse` keeps blocking deletes, and a drop during activation cancels it. This means a write that lands between the start of the load and the confirmation (identity, model, metadata by id) is never lost from the live copy. Before this, the start-of-load snapshot was activated, and the next `setMetadata` wrote that stale object back over the newer DB row. If the re-read fails, activation falls back to the snapshot, because the ped is already in the world. Duplicate confirmations are ignored (found and fixed with backlog item 9) | `session.ts:activate` |
| FR-S-11 | **Server ids are reused** after a disconnect (FiveM for GTAV Enhanced). Every operation that resolves a player and then awaits must check, after each await, that the server id still belongs to the same connection. It does this with a per-id connection token from `AccountResolver`, bumped synchronously at the start of `playerDropped`. `loadCharacter` fails with `invalid` ("player disconnected") rather than spawning the old player's character onto whoever got the id, and `listCharacters(src)` fails rather than returning the old player's list for the new player. The token decides, not the account, so even the same account reconnecting counts as a new connection (implemented 2026-12-12) | `account.ts:token`, `session.ts:load`, `service.ts:listForPlayer` |

### 5.2 Spawning (client)

| ID | Requirement | Source |
|---|---|---|
| FR-SP-1 | Spawning must fade the screen out, set the model, move and resurrect the ped at the position and heading, apply appearance and clothing **after** the resurrect, wait for collision (up to 5 s), then unfreeze and fade in. **Changed (Q13, implemented):** a successful spawn must also clear the unloaded state (visibility, collision, invincibility, control) | `spawn.ts:83` |
| FR-SP-2 | The model must load within 10 s, or the spawn fails | `spawn.ts:8` |
| FR-SP-3 | The loading screen must be shut down after the first spawn attempt, whether it succeeded or failed | `spawn.ts:117` |
| FR-SP-4 | If `spawnmanager` is running, its auto-spawn must be disabled on client start and before each spawn | `spawn.ts:32` |

### 5.3 Unloading

| ID | Requirement | Source |
|---|---|---|
| FR-U-1 | `unloadCharacter(src)` must end the session (reason `unload`), or fail with `not_loaded` | `session.ts:166` |
| FR-U-2 | Unload must save the ped's current position, falling back to the last tracked position. A failure to save the position is logged and doesn't fail the unload | `session.ts:170,186` |
| FR-U-3 | Unload must clear the state bag, notify the client (`vjs:character:client:unloaded`) and broadcast `vjs:character:server:unloaded` with the reason | `session.ts:177` |
| FR-U-4 | **Changed (Q13, implemented):** unload (reasons `unload` and `switch`) must put the ped in an **unloaded state**: frozen, invisible to everyone, collision-less, invincible and without player control. It stays that way until the next successful spawn (FR-SP-1) or until a caller's scene takes over. It's also applied after a failed or aborted spawn (FR-S-6), because no session exists then. What the player *sees* next (camera, UI) is still up to the caller | `client/spawn.ts:setUnloadedState` |
| FR-U-5 | When a player drops, their session must be unloaded with reason `dropped`. The state bag and client notification are skipped, and the server discards the bag itself | `session.ts:197` |

### 5.4 Position tracking

| ID | Requirement | Source |
|---|---|---|
| FR-POS-1 | Positions of all active characters must be read server-side (OneSync) and saved every `position_interval` seconds | `session.ts:240` |
| FR-POS-2 | A position at the origin (0,0,0) or with a missing ped must be ignored | `session.ts:276` |
| FR-POS-3 | Positions must be rounded to 2 decimal places | `session.ts:281` |
| FR-POS-4 | On resource stop, positions must be saved on a best-effort basis | `main.ts:55` |

### 5.5 Active-character reads

| ID | Requirement | Source |
|---|---|---|
| FR-R-1 | `getActiveCharacter`, `getActiveCharacterId`, `getPlayerByCharacterId` and `getAccount` must be synchronous memory reads that return `null` when absent | `main.ts:34` |
| FR-R-2 | Client `isLoaded()` must reflect the replicated state bag | `client/main.ts:55` |

## 6. Functional requirements: metadata

| ID | Requirement | Source |
|---|---|---|
| FR-MD-1 | `getMetadata(src, key)` must return the value for the player's **active** character, or `null` if there's no active character or no such key | `service.ts:227` |
| FR-MD-2 | `setMetadata(src, key, value)` must write through to the DB immediately for the active character. `null`/`undefined` removes the key. The whole metadata object must still satisfy DATA-MD-1. Every call is a DB write by design (Q17): modules with data that changes often (hunger, thirst) must buffer it themselves and write periodically, or keep it in their own table. The README must say so | `service.ts:233` |
| FR-MD-3 | `setMetadata` must fail with `invalid` on an empty or non-string key, and `not_loaded` if there's no active character, including when the character was unloaded while the write was queued | `service.ts:233` |
| FR-MD-4 | A successful metadata write must broadcast `updated` with `fields: ['metadata']`. **Changed (Q8, implemented):** `CharacterUpdatedPayload` gains an optional `keys?: string[]` (additive), set to the metadata key(s) written. Namespacing stays a convention and isn't enforced (DATA-MD-2) | `service.ts:258` |
| FR-MD-5 | **Changed (Q7, implemented):** a new export, `setMetadataById(characterId, key, value): Promise<Result<null>>`, writes metadata for any live character, loaded or not, with the same rules as `setMetadata` (FR-MD-2, FR-MD-3). If the character is loaded, it must also update the in-memory copy. Writes for one character go through the same per-character write queue whichever export is used, so they stay ordered. It fails with `not_found` for missing or deleted characters | n/a |

## 7. Functional requirements: client exports

| ID | Requirement | Source |
|---|---|---|
| FR-CL-1 | `applyCharacterModel(model)` must validate the model, apply it to the local ped for preview, never persist it, and return `false` on validation or model-load failure. The allowlist isn't checked client-side | `client/main.ts:45` |
| FR-CL-2 | `readCharacterModel()` must read the local ped's model, appearance (freemode only) and clothing. The model name is known only for the freemode models and models applied through this resource; otherwise it's `''` | `spawn.ts:71` |
| FR-CL-3 | `applyCharacterModelToPed(ped, model)` must validate the model (including DATA-M-3), check that the ped exists and already has `model.model`, then reset it to default variation and apply appearance and clothing. It never changes a ped's model and never persists. On any failure it returns `false`, logs the reason, and touches nothing (implemented, for the multicharacter lineup) | `client/main.ts`, `spawn.ts:dressPed` |

## 8. Integration requirements

### 8.1 State bag

| ID | Requirement | Source |
|---|---|---|
| INT-SB-1 | `Player(src).state.vjs_character` must be replicated, hold `{ id, identity }`, and be present **only** while a character is confirmed in the world | `session.ts:266` |
| INT-SB-2 | Only the vjs_character server writes the bag, and always replaces it rather than mutating it | `session.ts` |
| INT-SB-3 | **Resource restart.** On start, active sessions must be rebuilt from the bags with no respawn and no events. Stale bags (character missing or deleted, account mismatch, duplicate) are cleared. On a DB error the bag is kept so a later restart can try again | `session.ts:214` |

### 8.2 Events

| ID | Requirement |
|---|---|
| INT-EV-1 | The module must emit exactly the events listed in `CharacterEvents`, with the payloads typed in `api.ts`. Server events are server-local (`emit`). Client events are client-local |
| INT-EV-2 | `unloaded` reasons are `unload`, `switch` and `dropped` |
| INT-EV-3 | Rehydration after a restart must not emit `loaded` |

### 8.3 Exports and results

| ID | Requirement |
|---|---|
| INT-EX-1 | Exports that touch the DB must be async and return `Result<T>` (`{ ok, value }` / `{ ok: false, reason, message? }`). The exceptions are the deprecated `getCharacter` and `listCharactersByAccount`, which return `T \| null` / `T[]` (replaced by `findCharacter` / `findCharactersByAccount`, Q12) |
| INT-EX-2 | Exports must accept `src` as a number or a numeric string (cross-runtime callers) |
| INT-EX-3 | Expected failures must use the `CharacterError` codes and never throw. DB errors are logged and returned as `db_error` |
| INT-EX-4 | Exports must be registered at top level, so they're available as soon as the resource starts. Readiness is published as the replicated state bag `GlobalState.vjs_character = { ready: boolean }` (`CHARACTER_GLOBAL_STATE_KEY`, `CharacterGlobalState` in `api.ts`). It's set to `{ ready: false }` synchronously when the script loads and on `onResourceStop` (GlobalState survives restarts, so a stale `true` must never linger), and to `{ ready: true }` once migrations and rehydration are done. A failed migration leaves it `false`. Until then, Result-returning async exports fail with `not_ready` (`CharacterError`, additive), the deprecated `getCharacter` / `listCharactersByAccount` return `null` / `[]`, and the dev commands refuse. Sync memory reads aren't guarded. Rehydration skips players who dropped while it was waiting on the DB. Consumers wait with a state bag change handler rather than polling (Q15 ✅, implemented) |
| INT-EX-5 | `api.ts` must export the pure helpers `defaultCharacterModel(gender)`, `defaultAppearance()`, `emptyClothing()`, `isFreemodeModel(model)` and the constants `FREEMODE_MALE` / `FREEMODE_FEMALE`. They must be dependency-free and return fresh objects, and `api.ts` must have no imports. Their behaviour is part of the contract (consumers bundle their own copy). `defaultCharacterModel('other')` gives the male freemode model (multicharacter Q2, implemented) |
| INT-EX-6 | Exports must be registered and called through `globalThis.exports`, never a bare `exports`. Built bundles must contain no esbuild `__commonJS` wrapper. Until 2026-12-10, the client bundle wrapped `main.ts`, so its exports were never registered and `disableAutoSpawn()` never ran (fixed) | `client/main.ts`, `server/main.ts` |

### 8.4 Dependencies

| ID | Requirement |
|---|---|
| INT-DEP-1 | The module depends on `oxmysql` only. It must not call other vjs modules (it's a low-level module) |
| INT-DEP-2 | OneSync must be enabled |

---

## 9. Non-functional requirements

### 9.1 Security and trust

| ID | Requirement | Source |
|---|---|---|
| FR-SEC-1 | The only event a client may trigger is the spawn confirmation. It must be validated against the player's pending request id, so a client can't confirm another player's spawn, a stale spawn or an unsolicited one | `session.ts:135` |
| FR-SEC-2 | Exports trust their server-side callers. Only `loadCharacter` checks account ownership. Modules that expose operations to clients must check ownership themselves | README |
| FR-SEC-3 | All input must be re-validated on the server, even when the client validated it already | `validation.ts:1` |
| FR-SEC-4 | Dev commands (`/vjschar`) must be off by default, enabled only via convar, ACE-restricted (`command.vjschar`), and must log a warning when enabled. All subcommands except `delete` must run in-game | `dev.ts` |

### 9.2 Reliability and consistency

| ID | Requirement |
|---|---|
| NFR-R-1 | In-memory session state must be updated before awaiting I/O on unload, so concurrent calls see a consistent state |
| NFR-R-2 | A failure in a non-critical write (position, `lastPlayedAt`) must be logged and must not fail the operation |
| NFR-R-3 | Account identifiers must be cached per connected player and forgotten on drop, synchronously, before any await, which also invalidates the connection token (FR-S-11) |

### 9.3 Configuration

All settings are read once at resource start. Changing them requires a restart.

| ID | Convar | Default | Rule |
|---|---|---|---|
| CFG-1 | `vjs_character_identifier` | `license` | One of `license, license2, discord, steam, fivem, xbl, live`. An invalid value must stop the resource from starting. ⚠️ Changing it orphans existing characters |
| CFG-2 | `vjs_character_max_per_account` | `5` | **Deprecated.** Minimum 1. Used only when `createCharacter` gets no `limit`. Logs a deprecation warning on start when set. To be removed in a later release |
| CFG-3 | `vjs_character_allowed_models` | `mp_m_freemode_01,mp_f_freemode_01` | Comma-separated and case-insensitive. `*` means any model |
| CFG-4 | `vjs_character_default_spawn` | `-1037.7,-2737.8,20.2,330.0` | `x,y,z,heading`. An invalid value falls back to the default with a warning |
| CFG-5 | `vjs_character_position_interval` | `30` (**Changed (Q16)**, was `60`) | Seconds, minimum 5. This is also the worst-case staleness of the position saved when a player drops (FR-U-5) |
| CFG-6 | `vjs_character_dev` | `false` | Enables `/vjschar` |
| CFG-8 | `vjs_character_purge_days` | `0` | Hard-delete characters this many days after a soft delete. `0` = never. The purge runs after startup and every 24 h (DATA-P-6) |
| CFG-7 | *(hard-coded)* spawn timeout | 30 s | Not configurable |

---

## 10. Character statuses (implemented)

**Status: implemented (2026-12-10)**, in `src/server/status.ts`, `repository.ts` and `sql/002_statuses.sql`, and verified end to end against a real MySQL 8.4. This came out of the vjs_multicharacter requirements: other modules (jail, medical…) need to annotate characters with a status and, optionally, stop them from being played.

**Decisions:**
- Statuses live in vjs_character, so status providers depend only on vjs_character and never on a selector.
- A status can block **loading** (`blocksLoad`) and/or **deleting** (`blocksDelete`). Blocks are enforced in `loadCharacter` and `deleteCharacter`, so no caller can get around them (ST-Q2 ✅).
- Blocks stay in force when the module that set them is stopped (fail closed).
- Statuses are keyed by `(owner, key)`, so one module can set several.

**Rejected alternatives:**
- *Selector polls providers through events.* Every provider would depend on the selector, every list load would wait on a timeout, and a crashed provider would mean no block.
- *Providers register callbacks.* This breaks interop rule 7: function references die silently when a resource restarts.

### 10.1 Data

| ID | Requirement |
|---|---|
| ST-D-1 | A status is identified by `(characterId, owner, key)`. `owner` is the resource that set it. `key` is chosen by the owner, matching `[a-z0-9_:-]{1,64}` (e.g. `sentence`, `icu`) |
| ST-D-2 | A status holds: `label` (1–100 chars, shown to the player), `detail` (optional, ≤ 500 chars), `severity` (`info` \| `warning` \| `danger`, used for styling), `blocksLoad` (boolean), `blocksDelete` (boolean), `expiresAt` (ISO-8601 UTC or `null` = until cleared), and `createdAt` / `updatedAt` |
| ST-D-3 | Statuses must be persisted in their own table, `vjs_character_statuses`, with primary key `(character_id, owner, key)`, created by migration `002_statuses.sql` (DATA-P-2). A foreign key to `vjs_characters` cascades hard deletes (purge, item 10). `created_at`/`updated_at` are `DATETIME(3)`, because "most recently updated" breaks severity ties and statuses are often set within the same second |
| ST-D-4 | An expired status (`expiresAt ≤ now`) must be treated as absent by every read and by load/delete enforcement (filtered in SQL). Expired rows are purged on resource start, before `ready`. A purge failure is logged and isn't fatal. Nothing is broadcast when a status expires |
| ST-D-5 | A character may have at most 32 non-expired statuses (`STATUS_MAX_PER_CHARACTER`). A `setStatus` that would add a 33rd fails with `limit_reached`, while replacing an existing `(owner, key)` at the cap is allowed. Status writes share the per-character write queue, so concurrent writes can't exceed the cap |
| ST-D-6 | Statuses of a soft-deleted character (e.g. one deleted with `ignoreBlocks`) must be invisible, and must not block anything |
| ST-D-7 | `label` and `detail` are plain text, shown verbatim. They aren't localisation keys and are never interpreted as markup. Localisation will come in later requirements (ST-Q1 ✅) |
| ST-D-8 | **Statuses are public to the character's player.** `label` and `detail` are sent to that player's client (e.g. by the selector), so owners must not put secrets, internal ids or staff-only notes in them. Owners keep private data in their own storage. This rule must be stated in the `CharacterStatus` doc comment in `api.ts` and in the README (ST-Q3 ✅) |

### 10.2 Exports (server, additive)

| ID | Requirement |
|---|---|
| ST-E-1 | `setStatus(characterId, key, input): Promise<Result<CharacterStatus>>` creates or replaces the caller's status. The owner must be taken from `GetInvokingResource()`, never from an argument, so a module can't overwrite another module's status by accident. It must work on characters that aren't loaded |
| ST-E-2 | `clearStatus(characterId, key): Promise<Result<null>>` removes the caller's status. Clearing a status that doesn't exist succeeds (idempotent) and broadcasts nothing |
| ST-E-3 | `getStatuses(characterId): Promise<Result<CharacterStatus[]>>` returns all non-expired statuses, from any owner, most severe first, then most recently updated. It fails with `not_found` for missing or soft-deleted characters. *Changed from a plain array during implementation, to match Q12 (no new reads that hide DB errors)* |
| ST-E-4 | `adminClearStatus(characterId, owner, key): Promise<Result<null>>` removes any module's status, for cleanup after a module is uninstalled. It's exposed through the dev commands (`/vjschar clearstatus`). This doesn't count as a security boundary, because exports already trust their server-side callers |
| ST-E-5 | `CharacterSummary` gains `statuses: CharacterStatus[]`, the non-expired statuses in display order (most severe first, then most recently updated). `listCharacters` loads them with **one** extra query for the whole list (`IN (…)`), never one per character. The `created` event's summary has `statuses: []` |
| ST-E-6 | Each successful set, and each clear that removed a row, must broadcast `vjs:character:server:statusChanged` (`CharacterEvents.serverStatusChanged`) with payload `{ characterId, owner, key, status: CharacterStatus \| null }` |

### 10.3 Enforcement

| ID | Requirement |
|---|---|
| ST-L-1 | `loadCharacter` must fail with a new `CharacterError`, `blocked`, when the character has a non-expired status with `blocksLoad: true`. `message` lists the blocking labels |
| ST-L-2 | `LoadCharacterOptions` gains `ignoreBlocks?: boolean` for admin tooling (additive) |
| ST-L-6 | `deleteCharacter` must fail with `blocked` when the character has a non-expired status with `blocksDelete: true`. `message` lists the blocking labels. The check happens inside the per-character write queue, so a status set while a delete is queued is honoured |
| ST-L-7 | `deleteCharacter` gains an optional second argument, `{ ignoreBlocks?: boolean }`, for admin tooling (additive) |
| ST-L-3 | Both kinds of block apply whether or not the owning resource is running (fail closed) |
| ST-L-4 | A blocking status set on a character that's **already in the world** must not unload it. It only affects future loads. Handling the in-world consequences (teleporting to jail) is the owner's job |
| ST-L-5 | Rehydration after a vjs_character restart must not apply blocks, because those characters are already in the world |

### 10.4 Decisions log (statuses)

| # | Question | Decision |
|---|---|---|
| ST-Q1 | Labels are plain display text supplied by the owner. Do we need localisation keys instead? | ✅ Plain text for now. Localisation requirements come later (ST-D-7) |
| ST-Q2 | Should a blocking status also prevent **deleting** the character? Otherwise a player can escape a sentence by deleting the character and making a new one | ✅ A separate `blocksDelete` flag, so a status can block loading, deleting, or both (ST-L-6, ST-L-7). A jail sentence would set both. A purely informational status sets neither |
| ST-Q3 | Statuses are sent to the owning player's client by the selector. Owners must not put secrets in `label`/`detail`. Is a documented rule enough? | ✅ Documented rule (ST-D-8) |

## 11. Open questions (decisions)

These came up while inferring the requirements. Each one needs a decision: **keep as is** (and the requirement stands), **change** (the requirement is updated and an implementation task created), or **defer**.

| # | Topic | Observation | Ref | Decision |
|---|---|---|---|---|
| Q1 ✅ | Name uniqueness | Two characters can have identical names, even on one account. Is that intended? | DATA-ID-5 | **Keep.** Names aren't unique. Characters are identified by id |
| Q2 ✅ | Minimum age / DOB bounds | A DOB of today (a 0-year-old) is accepted, as is 1900. Should there be an age range, e.g. 18–100? | DATA-ID-3 | **Keep.** 1900 to today. Age rules are left to server policy |
| Q3 ✅ | Gender vs model, appearance vs model | `gender: female` with `mp_m_freemode_01` is accepted. Non-freemode models can carry an appearance object, which is applied anyway. Should either be constrained? | DATA-M-3 | **Change.** Non-freemode models must have `appearance: null`. Gender stays independent of the model |
| Q4 ✅ | Name formatting | Inner whitespace isn't collapsed (`"Jane  Doe"`), and names can end in `-` or `'`. Is capitalisation normalised? (Currently no.) | DATA-ID-1 | **Change.** Collapse inner whitespace, and reject consecutive separators. Trailing separators are still allowed, and there's no auto-capitalisation |
| Q5 ✅ | Concurrent create | A second create during a pending one returns `busy` instead of waiting. Is that acceptable for callers? | FR-C-3 | **Keep.** `busy`. Callers retry, and the selector only allows one request in flight per player anyway (MC-FLOW-7) |
| Q6 ✅ | Soft-delete lifecycle | Is a restore needed? A purge or retention policy (GDPR-style)? Should a deleted character free its name? | DATA-P-3 | **Change.** An admin restore export (subject to a caller-supplied limit) and a configurable purge after N days. There's no player-facing restore |
| Q7 ✅ | Offline metadata | Other modules can't write metadata for an offline character (e.g. an admin giving money). Is an id-based `setMetadata` needed? | FR-MD-5 | **Change.** Add `setMetadataById` for offline (and online) characters |
| Q8 ✅ | Metadata key ownership | Namespacing isn't enforced, and the `updated` event doesn't name the key that changed, so every listener has to re-read. Should the payload include `keys`? | DATA-MD-2, FR-MD-4 | **Change.** The `updated` payload gains `keys` for metadata writes. Namespacing stays a convention |
| Q9 ✅ | Failed switch | When switching characters, the old one is unloaded before the new spawn. If that spawn fails, the player has nothing loaded. Is that acceptable, or should it roll back? | FR-S-5 | **Keep.** No roll-back. The failed result is the caller's signal to recover (the selector keeps or reopens selection, MC-FLOW-4) |
| Q10 ✅ | Live model update side effects | Applying a model change live calls `SetPlayerModel` **when the model name changes** (it's skipped for the same model, `spawn.ts:45`). That replaces the ped and resets health, armour and weapons. Is that acceptable? | FR-C-9 | **Keep + change.** Same model: appearance and clothing are applied to the existing ped (already the case). Model change: keep health and armour across the swap (implemented). Weapons are the weapons module's job |
| Q11 ✅ | Spawn timeout | It's hard-coded at 30 s. If the client finishes spawning after the timeout, the ped is in the world but no session exists. Should it be configurable, and should a late success be handled? | FR-S-6 | **Change.** On timeout the server tells the client to abort. The timeout stays hard-coded at 30 s, and late confirmations are still ignored |
| Q12 ✅ | Error vs not-found | `getCharacter` and `listCharactersByAccount` hide DB errors as `null`/`[]`, so callers can't tell "none" from "DB down". Is that acceptable? | FR-C-5, FR-C-6 | **Change.** Add `Result`-returning `findCharacter` / `findCharactersByAccount`, and deprecate `getCharacter` / `listCharactersByAccount` |
| Q13 ✅ | Unload presentation | After unload the ped stays in the world, playable and visible to others. Should vjs_character at least freeze or hide it? | FR-U-4 | **Change.** Unload freezes and hides the ped until the next load |
| Q14 ✅ | Schema evolution | Only `CREATE TABLE IF NOT EXISTS` exists, so there's no path for adding columns later. Is a migration mechanism needed before 1.0? | DATA-P-2 | **Change.** Versioned migrations, tracked in `vjs_migrations` |
| Q15 ✅ | Readiness signal | Exports exist before oxmysql is ready and before rehydration finishes, and nothing announces "ready". Should there be a `ready` event, state or export? | INT-EX-4 | **Change.** `GlobalState.vjs_character = { ready }`, plus a new `not_ready` error from DB-backed exports before then |
| Q16 ✅ | Drop position accuracy | On `playerDropped` the ped may already be gone, so the saved position can be up to `position_interval` old. Is that acceptable? | FR-U-5 | **Change.** Keep the behaviour, but lower the default position interval from 60 s to 30 s |
| Q17 ✅ | Metadata write frequency | Each `setMetadata` is a full-object DB write. Is that fine for frequent writers, or should writes be batched or debounced? | FR-MD-2 | **Keep.** Write-through. Owners buffer data that changes often |
| Q18 ✅ | Allowlist changes | Removing a model from the allowlist doesn't stop existing characters with that model from loading. Is that intended? | DATA-M-2 | **Keep.** The allowlist governs choosing a model, not playing one |
| Q19 ✅ | Audit / admin | There's no audit trail of who created, updated or deleted what, and no admin export to list or restore across accounts. Is either needed? | n/a | **Change.** Audit log table, plus admin search and audit-read exports (§12) |

---

## 12. Audit and admin (implemented)

From Q19. Implemented 2026-12-11 in `src/server/audit.ts`, `service.ts` (`search`, `auditLog`) and `sql/003_audit.sql`.

| ID | Requirement |
|---|---|
| AUD-1 | Every create, identity update, model update, delete, restore, purge, and status set or clear must append a row to `vjs_character_audit (id, character_id, account, action, actor_resource, actor_src, details, created_at)`, created by migration |
| AUD-2 | `actor_resource` is `GetInvokingResource()`. `actor_src` is the player's server id when the export takes one (`createCharacter`), else `NULL`. Purge and dev commands record `vjs_character`. The actor is captured synchronously in each export handler (`withActor` in `main.ts`) and passed explicitly to the service, not through async context. Modules acting for an admin record the human actor in their own logs |
| AUD-3 | `details` is JSON with what changed: `created` → `{ identity, model }` (model name), `identity_updated` → `{ before, after }`, `model_updated` → `{ fields, from, to }` (no full appearance dumps), `deleted` → `{ ignoreBlocks }`, `purged` → `{ deletedAt }`, `status_set` → `{ owner, key, status }`, `status_cleared` → `{ owner, key, admin }`. Metadata writes and position saves are **not** audited (too frequent). `created_at` is `DATETIME(3)` |
| AUD-4 | Audit rows are kept when a character is purged (DATA-P-6), so there's no foreign key. Retention isn't specified yet |
| AUD-5 | An audit failure (sync or async) must be logged, and must not fail, delay or roll back the audited operation: entries are written in the background |
| ADM-1 | `searchCharacters({ query?, account?, includeDeleted?, limit? }): Promise<Result<AdminCharacterSummary[]>>`. `query` matches an exact id, or a case-insensitive prefix of the first name, last name or full name. `limit` defaults to 50, max 200. An `AdminCharacterSummary` is a `CharacterSummary` plus `account`, `createdAt` and `deletedAt` |
| ADM-2 | `getAuditLog(characterId, { limit? }): Promise<Result<AuditEntry[]>>`, newest first, with `limit` defaulting to 50, max 500 |
| ADM-3 | Admin exports trust their callers like every other export (FR-SEC-2). The admin module that exposes them to staff checks permissions |

## 13. Implementation backlog

Everything agreed but not built yet, in a suggested order. Prerequisites come first.

| # | Item | Requirements | Driven by |
|---|---|---|---|
| 1 | ✅ **Done (2026-12-10).** Versioned migrations and the `vjs_migrations` table. `schema.sql` → `001_init.sql` | DATA-P-2 | Q14 |
| 2 | ✅ **Done (2026-12-10).** Readiness: `GlobalState.vjs_character`, and the `not_ready` error | INT-EX-4 | Q15 |
| 3 | ✅ **Done (2026-12-10).** Validation: collapse whitespace in names, reject consecutive separators. Reject an appearance on non-freemode models | DATA-ID-1, DATA-ID-2, DATA-M-3 | Q4, Q3 |
| 4 | ✅ **Done (2026-12-10).** `createCharacter(src, input, { limit })`, and deprecate `vjs_character_max_per_account` | FR-C-1 to FR-C-3, CFG-2, multicharacter MC-SLOT-3 | multicharacter Q3 |
| 5 | ✅ **Done (2026-12-10).** Promote `defaultCharacterModel()` / `defaultAppearance()` into `api.ts`. `shared/defaults.ts` removed, and interop §9 updated for pure helpers | INT-EX-5 | multicharacter Q2 |
| 6 | ✅ **Done (2026-12-10).** `listCharacters(src, { includeModel })`, and the client export `applyCharacterModelToPed(ped, model)`. Also fixed: client exports were never registered (INT-EX-6) | FR-C-6, FR-CL-3, INT-EX-6 | lineup |
| 7 | ✅ **Done (2026-12-10).** Character statuses: migration `002`, the exports, `statuses` on summaries, `statusChanged`, and `blocked` / `ignoreBlocks` on load and delete. Dev commands `status` / `setstatus` / `clearstatus` / `force` | §10 | multicharacter MC-ST-* |
| 8 | ✅ **Done (2026-12-11).** `findCharacter` / `findCharactersByAccount`, and deprecate `getCharacter` / `listCharactersByAccount` | FR-C-5, FR-C-6, INT-EX-1 | Q12 |
| 9 | ✅ **Done (2026-12-11).** `setMetadataById`, and `keys` in the `updated` payload. Also fixed: loads activated a stale snapshot (FR-S-10) | FR-MD-5, FR-MD-4 | Q7, Q8 |
| 10 | ✅ **Done (2026-12-11).** `restoreCharacter(id, { limit })`, the `restored` event, and purge after `vjs_character_purge_days` | DATA-P-5, DATA-P-6 | Q6 |
| 11 | ✅ **Done (2026-12-11).** Unloaded ped state (freeze/hide) on unload and failed spawns, cleared on spawn. `spawnAborted` on timeout | FR-U-4, FR-SP-1, FR-S-6 | Q13, Q11 |
| 12 | ✅ **Done (2026-12-11).** Keep health and armour across a live model swap | FR-C-9 | Q10 |
| 13 | ✅ **Done (2026-12-11).** Default `position_interval` 60 → 30 | CFG-5 | Q16 |
| 14 | ✅ **Done (2026-12-11).** Audit log, `searchCharacters` and `getAuditLog` | §12 | Q19 |
| 15 | ✅ **Done (2026-12-11).** README: document the metadata write-through guidance (Q17), the public-status rule (ST-D-8), and the deprecations | FR-MD-2, ST-D-8 | Q17, ST-Q3 |
| 16 | ✅ **Done (2026-12-10).** docs/module-interop.md §14: fix the `as unknown as` cast. §5 now also documents `globalThis.exports` | INT-EX-6 | scaffolding |

