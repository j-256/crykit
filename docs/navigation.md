# Navigation and local links

Crystal Kit uses semantic hash routes so links work on static hosts, in a subdirectory, and with the prepared offline application. The path after `#` identifies a page, selected record, settings section, or modal action. Record links retain exact identities instead of using names as unique keys.

The app opens at the Build Library without selecting a Build. The main menu groups Builds, Teams, Reference, World Map, Mods, and Save Editor under Toolkit, followed by a Tracking group containing Characters, Party plans, Inventory, and Progress. The expanded sidebar lists Class seals, Travel & unlocks, Summons, and Quintar breeding as nested links under Progress, highlighting the selected page. Collapsing the sidebar hides these subitems; the Progress pages also provide their own navigation tabs. Mobile navigation preserves the main destination order in a horizontally scrollable row, with a divider before Tracking. The fixed **More** control opens every destination and Data & Settings without scrolling that row. Every destination keeps a visible label and keyboard access. Explicit page and record links still open their requested destinations. Build Library, Teams, Playthrough party plans, comparison views, character views, and settings sections have separate routes. Inventory observations, character captures and learning records, Build creation and editing, progress edits, custom-definition edits, and Game Setup collection also have their own addresses.

The desktop sidebar scrolls its destination list independently when destinations do not fit. Directional edge cues show when more destinations are above or below the visible list, including arrows in the collapsed sidebar. Search, Data & Settings, and Account remain in a compact footer, with the collapse control beside Account when expanded. Collapsed destination labels appear beside the sidebar on hover or keyboard focus. Backup guidance and export controls are available in Data & Settings.

Data & Settings is a full page with normal app navigation. Its Back link returns to the page where settings was opened, including after switching sections or reloading. A directly opened settings URL falls back to Builds. Escape and clicks outside the content do not dismiss settings. Unsaved Game Setup edits still require saving or discarding before leaving.

Save Editor uses `#/save-editor`. The address opens the tool without carrying a game save. Files and edits remain in tab memory; export or discard unexported changes before leaving. See [save editing](save-editor.md).

Map Editor belongs to Mods because it authors Crystal Edit mod records. The expanded desktop sidebar and the Mods page list Mod Library, Map Editor, JSON Editor, and Enum Dictionary in that order. One shared tab menu keeps the same labels, order, and style across the library and editor views on desktop and mobile. Map Editor opens at `#/mods/editor?view=map`, JSON Editor at `#/mods/editor`, and the enum dictionary at `#/mods/editor?view=dictionary`. These editor views share the open project and save queue; switching views or traversing Back and Forward retains the open map history and dictionary search. Pending map coordinates or JSON edits must be resolved before switching between the map and JSON editors. Dictionary research can retain a pending JSON value. Returning to Mod Library leaves the inspector workspace; saved drafts remain available from Files opened in this tool.

## Map links

Open `#/map` and choose a Game Setup or preview mods in your preferred order. Later mods take priority. **Preview vanilla only** clears the preview. Switching to a saved setup preserves the separate preview until you change it. Guest choices stay in this browser across restarts. Account choices stay in memory until you reload or leave the account. Neither changes a saved Game Setup or game progress.

**Copy location link** shares the destination. Opening it uses the recipient's active map choices. Adding, removing or reordering mods leaves the link the same. CryKit does not upload a mod list or files to share a location.

| Destination | Example |
| --- | --- |
| Caves without a selected marker | `#/map?layer=1` |
| Spawning Meadows | `#/map/region/1` |
| Tonic chest with any load order | `#/map/base/1` |
| Canal Beast in the caves | `#/map/base/138` |
| Door with the overworld in view | `#/map/base/590?layer=0` |
| Ulia in All Maps!!! | `#/map/mod/all-maps/5000?x=-10&z=3&layer=0` |
| Masa in Exp/Lxp Limiters | `#/map/mod/exp-lxp-limiters/5000?x=99&z=-36&layer=0` |
| Location added by an import | `#/map/imported/<source-key>/5000?x=-12&z=4&layer=0` |

A base entity keeps its identity when a mod changes it. A mod-added entity includes its source because different projects can reuse an entity number. Imported source keys retain the full project fingerprint. The recipient's active version determines what appears. If the location is missing, CryKit shows a temporary pin at the shared coordinates when they fall inside the map on a supported layer. Enable the matching mod to see its details. The pin never becomes a catalog entry.

To see both NPCs, open **Preview mod layers** and enable both projects. Select Masa and open **Sources** beside the name. Only the Overworld terrain matches the recorded coordinates and height. The mod leaves the biome unassigned, so the details still show **Area unrecorded**.

For base locations and regions, the map infers the layer when possible. The address keeps an explicit `layer` when the viewport differs or the layer is unknown. For example, doors 590 and 591 have biome ID zero and no matching region. An explicit `layer=0` there records the player's view without assigning the doors to the overworld.

Use **Return to build draft** to resume a Build after researching World Map or Reference. Save before reloading or closing the tab.

## Local records

Record keys preserve the full UUID in URL-safe base64. Other IDs retain their exact text with a leading `~` and URL escaping. Neither form grants access to a record.

| Task | Route |
| --- | --- |
| Open the Build Library or create a Build | `#/builds` or `#/builds/new` |
| Open a Build or a specific checkpoint | `#/builds/<build-key>` or `#/builds/revision/<revision-key>` |
| Start from another checkpoint of that Build | `#/builds/revision/<revision-key>/from/<base-key>` |
| Compare checkpoints | `#/builds/compare/r/<left-key>/<right-key>` |
| Compare with a tracked character | `#/builds/revision/<revision-key>/record-current?member=<character-key>` |
| Edit or adopt a Team | `#/teams/id/<team-key>/edit` or `#/teams/id/<team-key>/adopt` |
| Create a party plan from a checkpoint | `#/party-plans/new?revision=<revision-key>` |
| Open a tracked plan | `#/party-plans/<plan-key>` |
| Edit inventory or progress | `#/inventory/<position-key>/edit` or `#/progress/records/<record-key>/edit` |
| Edit a saved Game Setup | `#/settings/game-setup?setup=<setup-key>` |

Progress pages use `#/progress/seals`, `#/progress/unlocks`, `#/progress/summons`, and `#/progress/quintar`. The `#/progress` root opens the first page in the shared Progress navigation order and replaces the address with that page's explicit path. The Progress menu destination follows the same order.

The Progress trackers use variants of a shared page layout for their header, page links, and gold total panel. Class-stage counters and the Quintar next-step panel extend that summary; acquisition confirmation notes remain visible in the unlock variant. The seals panel uses seal artwork, and the Quintar panel follows the next unmarked step's artwork, showing the Golden Quintar when the guide is complete. Each tracker retains its own controls and queued save behavior.

The Team library at `#/teams` holds reusable groups of four Build slots, independent of a Playthrough. Party plans under Tracking at `#/party-plans` belong to the selected Playthrough and assign checkpoints to its tracked characters. A plan can be a draft or record what the player has applied in game. Adopting a Team maps its four slots to four tracked characters and records their loadouts after confirmation.

Use `#/inventory/new` to open the inventory form and `#/settings/game-setup` to open Game Setup settings. A character's Member screen uses `#/characters/id/<character-key>`, and class and skill records extend that path with `classes/<entity-reference>/edit` or `skills/<knowledge-or-magic>/<entity-reference>/edit`. Snapshot inspection uses `#/characters/id/<character-key>/snapshots/<snapshot-key>`, and comparison uses `#/characters/id/<character-key>/history/compare/<left-key>/<right-key>`. Each ID must belong to the selected character; missing snapshots show recovery controls without substituting the current snapshot.

## Reference links

**Search CryKit** and **Search reference** use the latest bundled vanilla catalog even when your planning Game Setup uses an earlier release. Setup pickers, saved records and direct links preserve their exact revisions.

Reference links identify a definition by its source, exact revision, and record ID. For example, `#/reference/crystal-project/vanilla/v4/monster/316/brutish-quintar-desert` opens the desert variant of Brutish Quintar, and `#/reference/crystal-project/vanilla/v4/item/203/quintar-berries` opens Quintar Berries. The final name makes the link readable. When CryKit resolves the record, it corrects an outdated name in place and preserves browser history.

The archived link `#/reference/crystal-project/vanilla/v3/job/2/rogue` opens Rogue from PC 1.7.0.1. CryKit checks your local sources first. For archived vanilla revisions starting with v3, it can also load and verify the exact release from this site without adding it to your workspace. An uncached archive requires a connection. If the revision is unavailable, the link keeps its original version. Choose **Retry archive** to try again. Older revisions such as v1 require a retained local copy or backup.

Bundled mod links use `#/reference/crystal-project/mod/<project>/<revision>/<family>/<id>/<name>`. Imported mod links start with `#/reference/crystal-project/imported/<source-key>/<revision>/` and require the matching source in the recipient's workspace. Vanilla mode variants add `mode/<mode>/` before the record family. Records with opaque IDs use `entries/<escaped-id>/<name>`. Definitions specific to a composed Game Setup use `#/reference/local/catalog/<escaped-catalog>/<escaped-revision>/entries/<escaped-id>/<name>` when they have no exact source record to link to. See [publication verification](development.md#publication-verification) for the route contract checks.

An item detail can append `/stock` to open its current observation. A stock sheet on a saved plan or the Inventory list carries `/stock/<entity-reference>` because the parent page alone does not identify an item. The form checks the selected Playthrough and exact item when it opens. Its URL contains no quantities, inventory notes, or draft values. Closing the form returns to the parent with its filters.

**Count gear** adds `/stock/counts` to the same planning pages. The filtered items and entered totals belong to the open sheet in that workspace. Back from search keeps the draft. Reloading or reopening the address requires choosing the list again.

## Editing and browser history

**Use with Tracking** is optional on saved Builds and Teams. Recording a Build or adopting a Team requires explicit confirmation that it was applied in game. Saving a plan alone never changes tracked state.

During Team adoption, Back from an item in Reference restores the most recent review's character matches for the same Team checkpoint and Playthrough. The matches stay in workspace memory. Reloading the page starts a fresh review. Returning to a review always requires confirming again before recording.

The build sheet opens directly at `#/builds/new` on desktop and mobile, and saves its initial checkpoint together with the build. Build fields are editable search inputs with anchored selection lists; they do not create free-text definitions. Their picker routes preserve search text through Back and Forward. Existing build and checkpoint links open the inline sheet.

Definition dropdowns and their create/edit dialogs extend the parent route. Universal search has an address too. Back and Forward traverse these layers while keeping the parent form available. A picker route opens a compact dropdown anchored to its field without making the form inert or blurring it. Create and edit actions open centered modal dialogs; returning from an editor restores the dropdown search. Cancel or the close button returns to the parent view; a directly opened dialog has a safe parent destination even without an earlier app history entry.

Team member editing stays inside the Team route. Its picker and member draft are temporary editing state; saving returns to the Team, and cancelling preserves pending Team fields.

URLs describe navigation, not a backup of unsaved form fields. Refresh can reopen the same form or picker, but unsubmitted input is not a durable saved record. Save the form before relying on a bookmark to preserve its contents. Navigation guards keep protected Build, Game Setup, and definition drafts open until they are saved or explicitly discarded. Universal search keeps an underlying form open until it is finished or closed before navigating to a result.

Personal record links depend on the active playthrough and browser storage at the same origin. A copied link does not transfer the referenced data to another browser or device. Import a native backup and select the relevant playthrough before opening its record links. A missing record or unavailable catalog revision produces a recovery message instead of silently opening a different record.

Toolkit pages use a persistent header for their title and commands, including Build and Team save actions. Tracking pages and Team adoption show the **Playthrough** selector; tracking pages and party-plan views also show **Party plan**. The latter selects a tracked scenario, separate from the character-independent Teams library, and **None selected** clears the selection without deleting a plan. Builds keep their own Game Setup. Manage reusable rules under **Data & Settings > Saved Setups**, then explicitly apply a saved revision under **Playthrough** when it should govern tracking.

Playthrough and party-plan choices persist in browser storage. Their selector search and open state are temporary and do not add URL history entries. A Playthrough switch returns to the current destination's list, avoiding reuse of another Playthrough's record address. Selecting a party plan while browsing party plans opens its address. Context changes check open drafts even when they leave the route unchanged. A party plan's selector entry shows its pinned Game Setup and identifies differences from the Playthrough's selected revision.

Import previews depend on the file selected in that browser session. Their URLs cannot restore the file bytes after refresh; reopen the local file to review the preview again. Visiting any route does not approve an import or perform a saved-data mutation.

Reference and Inventory include active search terms and filters in the address. For example, `#/reference?q=Astley` opens the Astley results. Older links with `v=1` still work. Opening a list from the sidebar can restore your last filters. Clearing the list or choosing **Browse Reference** from quick search starts an unfiltered visit that stays unfiltered on reload and Back.

In Reference, `mod` selects the base game or named mods. `source` selects custom definitions or individual imported catalogs. Older links with a game file or wiki citation in `source` still match that exact value. Remove the selection above the results to return to the broader list. Inventory retains its own source filter. Search results and reference selections use semantic paths. JSON-encoded target and selection queries do not navigate to records.

Mods open temporary Reference pages with a `library-mod` identity in the query. List searches, filters, and detail links retain that catalog scope. A reload decodes the selected bundled source again or reuses its latest explicitly saved revision; it does not import the mod. Temporary filters are omitted from the standing Reference's session storage. Clearing search filters keeps the selected catalog; **Return to Reference** restores the standing library and its previous search.

A slot action in the recorded character sheet opens the capture route with its definition-picker descendant. The picker focuses search on opening and returns focus to its field on closing. A changed snapshot form blocks outside dismissal, Escape, and navigation away until saved or explicitly cancelled, and warns before browser refresh. After a storage failure, closing the form leaves the application recovery draft available for Retry save or backup export.

## Implementation boundaries

The public navigation API remains in `src/ui/navigation.tsx`. Its `navigation/` modules separate route types, escaped identity segments, entity references, page and overlay codecs, route assembly, hierarchy helpers, browser history, the controller hook, and React context. Parsing and formatting do not write browser history; `history.ts` owns namespaced entry indexes and parent/settings return routes, while `controller.ts` owns acceptance and draft guards. Blocked browser traversal reverses to the accepted entry, and its intermediate events must not bypass the guard. Canonical slug updates replace the address without adding history. Preserve these contracts through the public entrypoint's route and controller tests when extending navigation.
