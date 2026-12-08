# Relay: Architecture (as built)

The reference for changing Relay safely; running it is in README.md. Relay is
a light, browser-based, multi-provider LLM chat app, local-first: everything
works against one user-owned snapshot file on your disk; the network carries
only LLM calls and optional WebDAV sync; no account, no backend beyond a thin
stateless proxy. Few dependencies; prefer the platform (`fetch`,
`ReadableStream`, IndexedDB). The functional build is complete; ongoing work
is debugging, features, and upgrades.

## 1. Two pieces, one repo

Frontend SPA (React 19 + Vite + Tailwind; Dexie over an in-memory IndexedDB;
Zustand view state) calls the proxy over `/api/*`; the proxy forwards LLM
requests and streams SSE back, attaches auth, and owns the data file + WebDAV
I/O. Dev: Vite serves the SPA on `:5173` and proxies `/api` to Hono on
`:8787`. Production: the Hono server serves `dist/` and `/api` on one origin
(`:8787`), zero CORS. The proxy is required; it owns the data file.

## 2. Data model (Dexie / IndexedDB)

Types in `src/db/types.ts`; schema + migrations in `src/db/db.ts`; all CRUD in
`src/db/repo.ts`.

```
connections { id, name, type: 'openai'|'vertex', url?,        // url = full …/chat/completions
              models: SavedModel[] (id, label?, capabilities),
              project?, region?, clientEmail?,                // vertex (non-secret)
              enabled?, order, createdAt }
              // secrets (API key, Vertex private key) live in the proxy's secret store
folders     { id, name, parentId|null, order, createdAt,      // a "Preset" in the UI
              connectionId?, model?, settings?: ModelSettings, systemPrompt? }
sessions    { id, folderId (preset), title, systemPrompt?,
              currentLeafId?, deletedAt?,                      // deletedAt set = in the trash
              createdAt, updatedAt, order }
messages    { id, sessionId, parentId|null,                   // tree edge → branching
              role: 'user'|'assistant'|'system'|'divider',
              content: Part[], reasoning?, reasoningMs?, toolCalls?, citations?,
              attachments?: fileId[], model?, usage?, error?, deletedAt?,
              pinned?, aside?, clearedFromId?, createdAt }
files       { id, sessionId, messageId, name, mimeType, size, blob, hash?,
              removedAt?, stripped?,                          // bytes-less tombstone/placeholder
              createdAt }
prompts     { id, title, content, order }
appConfig   { id:'singleton', theme, uiStyle?, exportIncludeThinking?,
              wrapCodeBlocks?, expandThinking?,               // chat display (default on)
              titleConnectionId?/titleModel?/titlePrompt?,    // auto-title
              reasoningEfforts?: string[],                    // global effort choices
              trashRetentionDays?,                            // auto-purge trash (default 10; 0 = off)
              backupIncludeFiles?,                            // attachments in backups/Export (default on)
              backup?, webdav? }                              // webdav.includeFiles = the WebDAV-side switch
```

Key ideas:

- Presets (stored as `folders`) fix connection / model / settings / system
  prompt for their chats; a chat adds only an extra system prompt.
- Branching: messages form a tree via `parentId`; the visible conversation is
  root → `session.currentLeafId`. Regenerate creates assistant siblings under
  a user turn (`‹ n/m ›` on the reply). Branch on an assistant turn sets the
  leaf there so the next user message is a sibling fork (`‹ n/m ›` on that
  input). Editing a user turn rewrites it in place. Deleting a ‹ n/m ›
  variant or a shared ancestor sets `deletedAt` (placeholder, omitted from
  the provider); a message on only one path is spliced out. After a splice,
  orphan deleted stubs (no live descendant, not a ‹ n/m › sibling of a live
  turn) are removed so an emptied chat does not sprout a ghost ‹ 2/2 ›.
  Send fills a deleted empty user slot in place, or parents via
  `attachParentId`: sibling of an empty user head, or onto a deleted
  assistant variant, so ‹ n/m › with the live fork stays. See
  `src/lib/tree.ts`.
- Context divider: Clear inserts a forest-root `role:'divider'` with
  `clearedFromId` = the cut leaf. Chat on the new trunk stitches that
  leaf's full view above the separator (nested Clears stack every
  previous chat). ‹ n/m › in a stitched segment restitches the divider
  that follows it. Branch or map onto an old tree is that path alone;
  the model gets its history (`activeWindow` is path-local). The map
  omits the divider; each Clear's kids become a first-level tree. An
  empty Clear has no map row. Manual delete of an empty divider
  restores the cut leaf. Continuation-era parented dividers are
  detached to roots on load.
- Pin: a view mark on the map (visible even when its stretch is collapsed).
  It does not split a stretch or change fold/select of the head.
- Aside (`/btw`): one-round side question, parallel with the main turn.
  Saved in the chat list (click to expand, click outside to fold; Stop
  while streaming). Omitted from the model context and the map. Main
  and aside streams Stop independently. Fork copies the model window at
  the node the aside hangs from (turns after the latest divider on that
  path) plus that exchange. Title is `Fork of` the original, stacking
  on a fork of a fork (as `Copy of` does). The aside card loads folded,
  opens while streaming, and stays open after the reply lands until a
  click outside. Every aside request appends the Aside prompt
  (`appConfig.asidePrompt`, Settings → Chats) after the preset + chat
  system prompts. Asides send without tools (web search off).
- Built-in prompts (Aside, auto-title): unset follows the built-in default,
  so an app update that changes it applies to everyone who never edited
  it. Only a customized prompt is stored (typing the default text back
  stores nothing); empty is a real choice and means no prompt. Reset
  returns to unset.
- Markdown (`src/lib/markdown.ts`): math is a micromark construct (same
  model as Cherry Studio / Streamdown `remark-math`). Inline `$` is
  single-line and follows Pandoc's closer rule (not followed by a digit).
  `$$` is flow, and the flow tokenizer also reads TeX-style display math:
  content may start on the opening line (`$$a`) and the closer may end a
  content line (`b$$`), so a `$$x$$` that fills its line is display;
  `$$x$$` inside a line stays inline, and an inline `$$` span may cross
  lines. `\(` is CommonMark escaped `(`. `|` inside code is inert
  for GFM tables. `<br>` in tables becomes a break, then KaTeX.
  Emphasis and `~~` use CJK-friendly flanking, and a `**` / `~~` run
  opens before any non-whitespace and closes after any non-whitespace, so
  runs between a word and punctuation pair (`end~~. Where~~.`,
  `**Note:**text`); single `*` and `_` follow CommonMark.
- Auto-title after a send only when the title is still "New chat" or the
  first-message placeholder, so a wiped chat keeps its name.
- Trash: deleting a chat sets `deletedAt`; `listSessions()` hides those, the
  Trash dialog restores / deletes forever (restore places the chat at the
  top of its preset and keeps its last-activity time); `purgeExpiredTrash()`
  on boot hard-deletes past `trashRetentionDays`. An empty chat (no live
  turn or aside: never sent, or emptied) is removed outright on delete, so
  the trash only holds chats worth restoring.
- Attachments are copied, content-addressed bytes: `saveAttachments` reads the
  picked `File` immediately into an owned Blob (a `File` is a lazy path
  reference; reading it later throws once the source moves). Identical content
  (SHA-256 `hash`) shares one Blob and one base64 copy in the snapshot's
  `data.blobs` pool.
- Bytes-less rows: `removedAt` (user removed it: "Removed" tag, a tombstone
  everywhere) and `stripped` (left out of a snapshot by an "Include
  attachments" switch: "Missing" tag, re-hydrated by hash wherever the bytes
  exist). Both append a removed-note to the model's view of that turn.
  Bytes-less rows never serve as dedupe sources or enter the blob pool.
- Migrations v1–v6 in `db.ts`.

## 3. Storage & sync: one snapshot, three layers

All three layers serialize the same `BackupFile` from `exportAll()`
(`src/lib/backup.ts`): the whole DB, attachments as base64 (each unique
content once in the hash-keyed `data.blobs` pool). `exportAll()` strips every
secret at this one chokepoint, so every snapshot is credential-free.
`importAll()` replaces the DB and re-hydrates `stripped` rows from the
snapshot's pool or from local bytes by hash; `removedAt` tombstones propagate
as-is.

Attachments are optional everywhere except the data file: server/file backups
and Export honor `appConfig.backupIncludeFiles`; the WebDAV mirror honors
`webdav.includeFiles` (both default on; off ships `stripped` placeholders and
omits the pool).

Secrets live in a proxy-owned store (`server/secrets.ts`;
`RELAY_SECRETS_FILE`, default a per-user config dir outside the repo), keyed
by connection id. The browser sends keys write-only and reads booleans
(`src/lib/secrets.ts`); `migrateEmbeddedSecrets()` lifts keys out of older
snapshots on boot.

1. **Local data store (source of truth).** Dexie runs on an in-memory
   IndexedDB (`fake-indexeddb`, `USE_LOCAL_STORE` in `db.ts`); the durable
   copy is one JSON file owned by the proxy through `server/data.ts` (§5).
   `src/lib/localstore.ts`: boot `GET` → `importAll`; on any change write the
   snapshot back, ~400 ms debounced, flush on tab-hide/`beforeunload`, retry
   on its own clock. One-time migration from the pre-M9 persistent IndexedDB
   (needs `indexedDB.databases()`, Chromium/Edge). Boot gating in `App.tsx`:
   no render until loaded; a "start the proxy" screen if `/api/data` is
   unreachable.
2. **WebDAV sync (cross-device).** `src/lib/webdav.ts` through
   `server/sync.ts` (stateless GET/PUT/PROPFIND/DELETE/MKCOL forwarder;
   `x-webdav-url` + `x-webdav-user` per request, password from the secret
   store, or transient `x-webdav-pass` for Test). Last-write-wins, but no
   automatic sync overwrites real data: the cloud is auto-adopted only onto a
   pristine device, a blank remote never clobbers content, a pristine device
   never seeds a blank snapshot; anything ambiguous pauses as a visible
   conflict, resolved in Settings → Sync (Keep this device / Keep server).
   A server copy older than the cursor (folder reset, re-seeded elsewhere)
   counts as ambiguous too. Pull on open, scheduled push (interval in hours);
   a push whose content (minus backup timestamps) matches the server copy
   uploads nothing; one reconcile runs at a time. The sync cursor (`rev`,
   `lastSyncAt`, `pending`) lives in the proxy's `.sync` sidecar so every
   browser on the machine shares it; `pending` marks unsynced local edits
   durably (set on the first edit after a sync), so they still win after a
   restart. A pull is written to the data file before the cursor advances.
   First run seeds from the legacy localStorage cursor. Versioned backups: millisecond-stamped copies in a
   `backups/` subfolder, one per interval plus each manual Backup, pruned to
   `backupsKeep` (default 10; 0 disables).
3. **Backups (portable).** `src/lib/backupClient.ts` + `server/backup.ts`
   write timestamped snapshots to `RELAY_BACKUP_DIR`, plus file
   download/import and scheduled backups. Restore replaces the DB, waits for
   `persistLocalStore()` (the data file holds it), then reloads.

## 4. Providers

Interface in `src/providers/types.ts`, chosen by `registry.ts`:

```ts
interface Provider {
  type: ConnectionType;
  buildRequest(input): { url; headers; body };  // url = a proxy path, e.g. /api/chat/openai
  parseStreamChunk(data): Delta[];               // text | reasoning | toolCall(Delta) | citation | usage | error
}
```

- `OpenAICompatProvider` (`openai.ts`): OpenAI, OpenRouter, Groq, local
  servers, and Gemini AI Studio via its OpenAI-compatible endpoint. OpenRouter
  additionally gets the web plugin + `reasoning.effort`.
- `VertexProvider` (`vertex.ts`; Gemini request body shared in `gemini.ts`):
  the proxy mints the OAuth token.

The client builds the full payload and POSTs to the proxy:

- `POST /api/chat/openai` `{url, payload, connectionId}`: key resolved from
  the secret store by `connectionId` (or transient `x-api-key` when testing,
  or `OPENROUTER_KEY`/`OPENAI_KEY` env). `url` is the connection's full
  user-editable endpoint, protocol-checked and called verbatim;
  `/api/models/openai` derives the `…/models` URL from it.
- `POST /api/chat/vertex` `{project, region, model, payload, connectionId,
  clientEmail}`: the proxy mints a token (`server/vertex-auth.ts`) and calls
  `…:streamGenerateContent?alt=sse`. The private key comes from the secret
  store (or a transient one when testing, or `GOOGLE_VERTEX_CREDENTIALS*`).

The proxy streams upstream SSE straight back; `src/lib/sse.ts` parses it and
`store/chat.ts` turns deltas into persisted streaming buffers.

Capabilities: each saved model carries `{vision, pdf, reasoning, webSearch,
toolUse}` (inferred in `models.ts`, user-editable), gating composer
attachments and preset knobs. Reasoning effort comes from one global
user-editable list (`appConfig.reasoningEfforts`); OpenAI-style sends
`reasoning_effort`, Gemini `thinkingConfig.thinkingLevel`.
`sanitizeSettings()` strips knobs the model lacks at the resolve boundary.

Config resolution: `src/lib/resolve.ts` (live via `useResolved.ts`) turns
session + preset + connections into the effective `{connection, model,
settings, capabilities}`: preset knobs, preset + chat system prompts
concatenated, falling back to the first enabled connection (and its first
model when the preset's model is orphaned).

## 5. Proxy endpoints (`server/`)

```
GET  /api/health
POST /api/chat/openai        # OpenAI-compatible passthrough (SSE)
POST /api/chat/vertex        # Vertex: mint token, passthrough (SSE)
GET  /api/models/:provider   # optional model-list proxy
GET  /api/data               # local data store: read snapshot
PUT  /api/data               # local data store: atomic write
GET  /api/data/info          # data file path/size/savedAt
GET/PUT /api/data/sync-state # durable WebDAV sync cursor
GET/PUT/DELETE /api/sync     # WebDAV forwarder: live snapshot + versioned backups
POST /api/sync/list          # WebDAV PROPFIND (enumerate backups), raw XML to the client
POST /api/sync/test          # WebDAV PROPFIND credential check
GET/POST/DELETE /api/backup  # on-disk backups (list/write/read/delete)
GET  /api/secrets/status     # which connection ids / WebDAV have a secret (booleans only)
PUT/DELETE /api/secrets/connection/:id   # set/clear a connection's key
PUT  /api/secrets/webdav     # set/clear the WebDAV password
```

`server/index.ts` mounts these under `/api` and, in production, serves `dist/`
with an SPA fallback. No state, no DB; shared helpers (JSON responses, URL
check, retry, serialized atomic writes that clean up their temp file) in
`server/util.ts`. Every `/api` request that carries an `Origin` must name this
host (loopback names count as one), so another site's page can't spend the
stored keys. The server listens on 127.0.0.1 unless `HOST` is set (the
Docker image sets `0.0.0.0` and leaves exposure to `-p`); while local-only
it also refuses a non-loopback `Host`, which stops DNS rebinding. Upstream URLs are user config, used verbatim after an
http(s)-protocol check, acceptable because the proxy is single-user with no
auth (§7).

## 6. Frontend layout (`src/`)

```
main.tsx              React root (StrictMode)
App.tsx               boot gating (load store → seed → WebDAV); top-level layout
index.css             design tokens: Relay default + six archetypes, typefaces, label-mono
db/        types.ts · db.ts (Dexie, in-memory backend, migrations) · repo.ts (all CRUD)
store/     ui.ts (view state) · chat.ts (streaming engine: send/regenerate/stop;
           the assistant turn is created before any fallible work so failures
           surface on it; a 120 s idle watchdog aborts hung streams; regenerate
           stops an in-flight stream first; zero-output turns are spliced on
           stop or errored on completion)
providers/ types.ts · registry.ts · openai.ts · gemini.ts · vertex.ts
lib/       resolve.ts/useResolved.ts · models.ts · conversation.ts · tree.ts ·
           context.ts · backup.ts · localstore.ts · webdav.ts · backupClient.ts ·
           secrets.ts · attachments.ts · sse.ts · detect.ts · connTest.ts ·
           autotitle.ts · export.ts · session-actions.ts · time.ts · utils.ts ·
           useObjectUrl.ts
components/
  layout/   ChatPane · Sidebar · KeyboardShortcuts
  chat/     MessageList · MessageItem · Composer · Aside · Reasoning · ToolCard · Citations ·
            TreeMap · SiblingSwitcher · ContextMeter · SessionControls · PresetControls ·
            ModelSelect · ExportMenu · SlashPalette · MessageActions · SelectionToolbar
  sidebar/  SessionTree · FolderRow (preset) · SessionRow · PresetEditor ·
            InlineEdit · ChatSelectionBar · TrashDialog
  settings/ SettingsDialog · ConnectionsManager · ModelPicker · PromptsManager ·
            AutoTitleSettings · DataStoreSettings · WebdavSettings · BackupSettings ·
            SectionLabel
  ui/       shadcn/Radix primitives + flat-* (dialog, popover, dropdown-menu, switch,
            slider, flat-select, flat-button, marginalia, check-square, confirm, input)
```

Active target: the header/composer act on the open chat; with none but a
preset selected they fall back to a blank chat bound to that preset, and the
first send starts a real chat there. Presets are configured from the header
(Tune); a preset row menu is Rename / Duplicate / Delete (duplicate copies
model, settings, and prompt — not chats). A chat row can regenerate its
title. Drag a chat onto a preset title to move it to the top of that
preset. Composer file-drops attach; text drags use the textarea's native
insert/move. Clicking an attachment opens an in-app preview (image, PDF,
or text). Deleting the open chat advances to the preset's next chat; deleting
another leaves the open chat in place. ChatPane steps off any open chat
that is trashed or missing (next live sibling, else previous, else the
preset's blank view), so no path can leave a deleted chat on screen. The branch map is a modal skeleton
of the tree: each row is a linear stretch between forks. A context-cleared
divider is lifted off the map (its kids become a new first-level tree). Pinned turns
stay visible in a collapsed stretch without changing fold or select of the
head. Parallel heads sit as siblings. Select mode: click a message to
toggle it; shift-click extends the selection. A collapsed stretch's head
selects every message in it; an expanded head selects only that turn.
One toggle reads Expand all until every stretch is open, then Collapse all. Delete splices the checked turns (later
messages stay attached).

Design language: flat and editorial. Hairline borders, surface contrast for
depth, zero shadows, uppercase-monospace labels, one pigment accent per
style, and a typeface per style for all text but labels and code. Styles
remap tokens
on `html[data-style]` in `src/index.css`:
- Relay (default): the original Stationery palette (airy grey canvas shared
  with the sidebar, white cards, slate-blue ink, delete in ink) with
  fountain-pen code inks: slate keywords, Prussian titles, cypress strings,
  sienna numbers / literals, walnut attributes, iron-gall builtins.
- Recessed desk (sidebar darker than a bright canvas, white cards):
  Archival (oxblood; Newsreader / Literata + Noto Serif SC),
  Botanical (pine; 6px radius, soft borders; Source Sans 3 + LXGW WenKai),
  Carbon (amber on carbon; iA Writer Quattro).
- Flush grid (sidebar = canvas = card): Monograph (black hairlines,
  vermilion; Plus Jakarta Sans), Polar (abyssal slate, icy cyan; Atkinson
  Hyperlegible Next).
- Split frame: Studio (charcoal sidebar on a daylight canvas, Braun
  persimmon; IBM Plex Sans, and IBM Plex Mono replaces `--font-mono`). The
  sidebar carries `data-pane="sidebar"`; Studio re-scopes every token inside
  it, and the `--color-*` rebind also runs on `[data-pane]` so the scope
  takes.
Archetypes pair the accent with one annotation hue for `--destructive` and
code strings / literals (Monograph and Studio, with red-orange accents, use
a deeper red for delete and a cool blue / petrol for strings); keywords take
the accent, builtins and comments stay neutral. A style's face is its
`--font-sans` (messages, composer, sidebar, settings); `--reading-size`
tunes message text only. Fonts live in a plain `@theme` block so a style
can swap `--font-sans` / `--font-mono` at runtime. Every face is bundled and
unicode-range subsetted, so it only downloads while its style is on screen.
`DARK_STYLES` (Carbon, Polar) switch the native color scheme. The applied
style is cached in localStorage (`relay.style`) and restored by an inline
script in `index.html` before first paint, since the data file (the source
of truth) arrives after it; App only applies the style once config loads.
`resolveStyle()` maps the earlier style names forward (Stationery, Soft, and
Swiss to Relay), so stored and synced configs keep working. Shared primitives: `Marginalia`, `CheckSquare`, `SectionLabel`, the
`flat-*` components. Fonts: Inter / JetBrains Mono, with bundled,
unicode-range-subsetted Noto Sans SC for CJK (self-hosted, no external
font requests).

## 7. Key decisions

- Name Relay; default model OpenRouter `openai/gpt-4o-mini`. Chrome is
  named styles (Relay default), not a separate light/dark toggle.
- Two protocols only: `openai` (OpenAI-compatible, covers most incl. Gemini
  AI Studio) and `vertex`.
- Reasoning effort from a global user-editable list (seeded
  minimal/low/medium/high); Temp / Top-P explicit on/off (off = provider
  default, knob omitted). No max-tokens knob anywhere: providers treat it
  as a hard cut the model never sees, so length is steered by prompts.
- Stay run-locally: a public VPS deployment was built then reverted;
  cross-device needs are met by WebDAV sync.
- Distribution is a local Docker image (`Dockerfile` → GHCR via
  `.github/workflows/docker.yml`; esbuild-bundled proxy, no `node_modules`;
  all state in one `/data` volume). Self-hosting only: the proxy has no auth.

## 8. Caveats

- The whole DB lives in RAM; a very large attachment library would push toward
  a server-side SQLite rewrite (`repo.ts` changes, the rest doesn't).
- A hard crash can lose the last unsynced change (~400 ms debounce +
  hide/unload flush).
- Two same-origin tabs are last-write-wins; the WebDAV sync cursor is shared
  machine-wide via the proxy sidecar.
- Secrets exist only in the proxy store, plaintext on disk: protection against
  accidental exposure and propagation, not against a process running as you.
  `exportAll()` strips them from every snapshot. Backups written before this
  design may still hold keys: rotate or delete them.
- Scheduled work (backups, WebDAV) runs only while a tab is open.
- The pre-M9 migration needs `indexedDB.databases()` (Chromium/Edge); other
  browsers start fresh from the file.

## 9. Environment variables (all optional)

| Var | Purpose | Default |
|---|---|---|
| `RELAY_DATA_FILE` | Path to the data snapshot | `./data/relay.json` |
| `RELAY_SECRETS_FILE` | Secret store (API keys, Vertex key, WebDAV password) | per-user config dir (`%APPDATA%\Relay\secrets.json` / `~/.config/relay/secrets.json`) |
| `API_PORT` | Proxy port | `8787` |
| `RELAY_BACKUP_DIR` | Folder for on-disk backups | `./backups` |
| `OPENROUTER_KEY` / `OPENAI_KEY` | Fallback key for OpenAI-style connections | - |
| `GOOGLE_VERTEX_CREDENTIALS` / `_FILE` / `GOOGLE_APPLICATION_CREDENTIALS` | Fallback Vertex service account | - |
