# CryKit: A fan-made toolkit for Crystal Project

Crystal Kit (CryKit, pronounced "cricket") is a local-first, fan-made toolkit for **Crystal Project**. Plan classes, equipment, passives, growth, and teams in your browser. Track class seals, travel unlocks, summons, and Quintar breeding, explore the bundled reference and world map, or edit mods and game saves locally. Character and inventory records are optional.

**[Open Crystal Kit](https://crykit.lasers.app/)** · [User guide](docs/user-guide.md) · [Report a problem](https://github.com/j-256/crykit/issues)

No account or installation is needed. Your saved builds and records stay in your browser, and you can prepare the app for offline use. Crystal Kit is an unofficial fan tool.

Rough drafts are available on the separate [preview site](https://preview.crykit.lasers.app/). Preview records stay separate from the main site's browser data. See [preview deployment](docs/deployment.md#draft-preview) to publish a draft from a task checkout.

[![Nomad crystal selected on the world map with its location and coordinates](docs/screenshots/cover.png)](https://crykit.lasers.app/#/map/base/630)

[Explore this location](https://crykit.lasers.app/#/map/base/630) or [see the build planner, team view, and item reference](docs/screenshots/README.md).

## What you can do

- **Plan builds:** mix classes, sub-commands, equipment, and passives, save variations, and compare them without entering everything you own.
- **Explore calculated stats:** adjust level, class growth, and gender to compare supported loadout totals, including enabled mod overrides and added bonus profiles. Add a saved battle scenario for active statuses, effective ability costs, target damage or healing, and periodic effects. Missing inputs and unsupported rules stay explicit. See [calculation scope](docs/planner-mechanics.md) and [mod calculation boundaries](docs/mod-calculations.md).
- **Share builds and teams:** copy a link to a saved snapshot for someone else to preview and save in their browser. The snapshot is carried in the URL, so links can exceed chat message limits. See [share links](docs/share-links.md) for transfer options and catalog requirements.
- **Track progress:** use the class-seal board, Travel & unlocks checklist, Summons board, and Golden Quintar breeding guide. Marks save to the selected Playthrough and stay separate from inventory and character learning. See [progress tracking](docs/user-guide.md#track-inventory-and-progress).
- **Look things up:** browse items, skills, class learn trees, monsters, and more. Native effects and stats lead the reference; item and equipment pages collect supported routes and reward conditions under **How to obtain**. Guide notes stay readable, with **Sources** icons for external claims and uncertain values.
- **Explore the world:** pan and zoom through the native world map, find chests, NPCs, bosses, resources, and landmarks, and preview imported mod placements. See [the world map guide](docs/user-guide.md#explore-the-world-map).
- **Manage mods:** browse saved mod versions, import updates, edit full project JSON, paint and erase added voxel blocks in a map view with native walls and trunks, rotate and tilt the camera, drag imported placements, adjust height, add precise voxel platforms, and follow links to Steam Workshop. Mods without a source file retain catalog entries and support manual observations. See [Mods](docs/mods.md) and [the editor workspace](docs/mod-inspector.md).
- **Edit game saves:** open any native-supported save format, adjust the party and inventory, review a preset, and download an edited copy locally. See [save editing and compatibility](docs/save-editor.md) for game-rule coverage.
- **Check a team:** optionally compare saved builds with recorded character learning and available equipment, including items needed by several party members.
- **Record your game:** keep character snapshots, learning, and inventory in separate Playthroughs. Learn-menu screenshot imports run locally and require review before saving.

## Try your first build

1. **Open the app.** Choose **Continue without mods** for the base game or select [optional mods](docs/mods.md#choose-a-starting-set) by GargoyleGuy. You can also import your own JSON through **Mods**. The app starts in **Builds** with a labeled sample Playthrough. The example characters, Builds, and saved Team let you explore before entering your own records.
2. **Choose New Build.** Search the class, sub-command, equipment, or passive fields and select entries from the results. Fill in as much of the build as you want.
3. **Give it a name if you like.** Enter **Build title** at the top of the sheet. Choose **Checks & notes** for play notes and a checkpoint name. Otherwise, the build is named after its selected class.
4. **Choose Save build.** You can return to it from the build library and save further changes as new checkpoints, keeping earlier versions available.

You can plan with equipment or skills you have not acquired. The planner checks documented build rules and keeps missing or conflicting information visible. Game data may differ by platform, version, or mods; see [reference sources and coverage](docs/catalog-sources.md) for the limits.

Expand **Loadout > Stats & growth** to adjust level and class growth. If missing setup information prevents calculations, choose **Review Game Setup**. Selecting content from a mod that is not enabled asks you to enable it for that Build; adding a mod to the library alone does not enable it. See [Mods and Game Setups](docs/mods.md).

For an ability preview, open **Checks & notes > Ability and hit-chance preview**, choose an ability, then choose **Add battle scenario** and select a target. Character stats come from your build; monster stats use its Game Setup. The preview emphasizes damage or healing, with hit and critical thresholds alongside it. Expand **Damage breakdown** or **Base ability costs** for supporting values. Current HP, MP, and AP are optional: enter them under **Resources** when a result asks for them. Statuses and **Advanced conditions** let you refine the saved scenario. See [battle scenarios](docs/mod-calculations.md#battle-scenarios).

Use **Reference** to browse, or press **Cmd+K** on macOS / **Ctrl+K** elsewhere to search across CryKit.

The bundled reference combines Crystal Project PC 1.7.1.3 game definitions and calculation inputs and attributed community evidence. Fresh profiles browse the native base. Imported mod revisions provide their supported definitions through the local library. New PC setups use 1.7.1.3 and support for mod level requirements. For details, see [platform coverage](docs/platform-coverage.md). Switch 1.6.6 uses the inspected PC console-branch baseline. Source versions stay visible, and mod-pack compatibility needs its own evidence. No game installation is needed to use the app. See [reference sources and coverage](docs/catalog-sources.md) for provenance, artwork, and unresolved details.

## Track your own game when you are ready

Choose **Data & settings > Import & backup > New blank Playthrough**, enter a name, and choose **Create**. You can also start from **Playthrough > New Playthrough**. Your new Playthrough starts without sample characters, inventory, or progress. Builds and Teams remain available independently; turn off **Show sample builds** in the Build library to hide examples.

Try [checking a Team](docs/user-guide.md#count-and-find-gear) before assigning any characters. Open **Teams > Sample starter Team > Team gear**. Mira and Sol each need a Hemp Robe. In **Count gear**, enter how many you own, including equipped copies. Leave anything you have yet to check blank. If you save a total of one robe, **Find gear** shows where to look for the second.

Create or edit game version, difficulty, and mods under **Data & settings > Saved setups**. To use a saved revision for tracking, return to **Playthrough**, choose **Game Setup to apply**, and select **Apply to** followed by your Playthrough's name. Saving a setup alone does not apply it to a tracked game.

These terms describe different parts of your planning:

| Name | What it means |
| --- | --- |
| **Playthrough** | One game save's tracked characters, inventory, progress, and party plans. |
| **Game Setup** | Base game version, difficulty, and mods used by a saved build checkpoint or Playthrough. |
| **Team** | Four build checkpoints saved together for planning and sharing, independent of characters. |
| **Party plan** | Builds assigned to four tracked characters for readiness and shared inventory checks. |

On a saved build, expand **Use with Tracking** to check it against your tracked game. Recording is manual: the app does not connect to Crystal Project, and saving a build leaves your recorded character and inventory unchanged.

## Keep your data safe

Choose **Data & settings > Import & backup > Export backup** to download a private `.crykit` workspace backup. It includes saved planner records, original sources, catalogs, Editor and Save documents, unfinished saved input, retained history, pending content, and conflict branches. An open form must save successfully before export; unresolved saves stop the download and keep your input available.

The complete backup reader validates the archive before exposing its contents. Installing a complete backup into another workspace requires a separate reviewed restore flow. The existing import screen continues to accept native planner ZIP backups (versions 2.0 and 2.1); those contain planner records and sources rather than private Editor or Save documents.

**Save Editor** stores exact original bytes, working copies, and unfinished input in the selected workspace. Account workspaces encrypt saved documents before synchronization. Add Crystal Edit JSON to resolve missing active or historical mod definitions; manually supplied definitions remain temporary reference context. Supported disabled-mod residue can be reviewed for removal without changing the save's game mode. Download a working copy explicitly to use it in the game. Complete workspace backups retain saved documents and pending fields; temporary definitions must be supplied again after reopening.

**Browser storage is not a backup.** Clearing site data can remove your records, and another browser or app address has separate storage. Guest workspaces do not synchronize across devices. Complete backup downloads are unencrypted files containing private records and file history; store them privately. Large downloads require a browser that offers streamed file saving. See [backups and recovery](docs/data-formats.md) and [the complete workspace format](docs/workspace-backups.md).

To import a mod with textures, choose the folder containing its Crystal Edit JSON and the matching companion directory. For example, `Example.json` and `Example/Monster/Slime.png` belong together. CryKit accepts decoded PNG and JPEG files directly under `Actor`, `Animation`, `Equipment`, `Icon`, `Member` and `Monster`. Animation sheets may be up to 9,216 pixels per side. Other textures allow up to 8,192 pixels per side. All textures must fit within 16 MiB and 16,777,216 pixels. Select the textures you want to save with that revision. A valid texture can have zero JSON references because Crystal Project also loads textures by their game paths. Selecting individual files works for JSON; use folder selection to preserve image paths.

For offline use, open **Data & settings > Offline & storage** while connected. The core app is included; choose optional artwork, maps or screenshot recognition, then **Prepare for offline use**. Wait for **Offline ready** before disconnecting. Progress shows the files being downloaded and checked.

The same section offers **Apply app update** for a staged update and **Refresh app** to download fresh app files while preserving saved records and editor drafts. Save open forms first. See [offline use and updates](docs/user-guide.md#use-the-app-offline).

## Go further

| I want to... | Guide |
| --- | --- |
| Explore builds, teams, character history, and search | [User guide](docs/user-guide.md) |
| Track seals, travel unlocks, summons, or Quintar breeding | [Progress guide](docs/user-guide.md#track-inventory-and-progress) |
| Find locations, item acquisition routes, and mod placements | [World Map](docs/user-guide.md#explore-the-world-map) and [Reference](docs/user-guide.md#browse-reference-data) |
| Understand stat estimates and supported rules | [Build mechanics](docs/planner-mechanics.md) |
| Understand reference facts, sources, and platform coverage | [Catalog sources](docs/catalog-sources.md) and [native reference projections](docs/native-reference-facts.md) |
| Export versioned character/combat rules or read their equations | [Calculation package](docs/calculations.md), [human-readable reference](docs/calculation-reference.md) |
| Use mods or import custom classes | [Mods](docs/mods.md) and [Crystal Edit imports](docs/crystal-edit.md) |
| Decode IDs and edit mod JSON | [Mods and the editor workspace](docs/mod-inspector.md) |
| Edit a Crystal Project save | [Save Editor](docs/save-editor.md) |
| Import Learn-menu screenshots | [Screenshot learning](docs/screenshot-learning.md) |
| Report incorrect reference data | [GitHub issues](https://github.com/j-256/crykit/issues) |
| Work on the app or host a copy | [Development](docs/development.md) and [deployment](docs/deployment.md) |

The optional account backend has separate [deployment preparation](docs/accounts-deployment.md), [privacy and upload terms](docs/accounts-privacy.md), [capacity limits](docs/accounts-capacity.md), [preview acceptance](docs/accounts-preview.md), [encrypted sync storage](docs/account-sync-storage.md) and [service recovery](docs/accounts-recovery.md). Guest editing remains available without it.

## Run locally

If you prefer a local copy, install Node.js 22.12 or later and npm, then run:

```sh
git clone https://github.com/j-256/crykit.git
cd crykit
npm ci
npm run dev
```

Open the localhost address printed by Vite. For offline caching, use the [production build instructions](docs/development.md#preview-the-production-app). Local builds do not need Cloudflare credentials.

## Feedback and license

Found a bug or a reference mistake? [Open an issue](https://github.com/j-256/crykit/issues) with steps to reproduce it and an example using made-up records. Keep personal backups, imports, and playthrough screenshots out of public issues.

Original application code is licensed under [AGPL-3.0-only](LICENSE). Game data, artwork, fonts, and dependencies retain their separate rights. See [credits and third-party notices](NOTICE.md), also available in **Data & settings > Credits & licenses**.
