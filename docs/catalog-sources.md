# Catalog sources

CryKit ships a static native reference catalog so a blank Playthrough can search Crystal Project definitions without importing a file or making a runtime network request. Definitions remain separate from inventory, character learning, party progress, and personal observations. Finding an entry never establishes ownership, learning, or availability in a particular save.

## Native launch baseline

The bundled vanilla catalog uses fingerprinted Crystal Project 1.7.1.3 databases and reviewed implementation evidence. Gameplay references use PC, covering Windows, macOS, and Linux; see [platform coverage](platform-coverage.md). Executable fingerprints, extraction provenance, and platform-specific behavior retain their platform labels. Nintendo Switch 1.6.6 uses the inspected PC console-branch proxy and the same definitions. Other Switch versions, randomizer changes, and mod configurations require separate evidence.

The prelaunch native-only baseline replaces the former mixed community catalog. Full wiki and modding-guide snapshots, redundant community definitions, the broad community artwork snapshot, and historical source-disagreement records are not packaged. Small attributed guidance supplements retain practical directions and route choices where they add useful information beyond the native records. Old prelaunch bundled-catalog references are not remapped to the new revision. Personal records are not deleted, and missing exact sources remain unresolved. An old backup containing its own source bodies retains those bodies through the ordinary import rules; their presence does not make them part of the bundled baseline.

When replacing a community field, compare its player-facing meaning against the native replacement. Retain attributed guidance when a database field alone loses useful information. For example, a crystal's biome does not describe the route to its class master.

The forward compatibility baseline is the native vanilla `v3` catalog and importer interpretation `p3`. Persisted sources, imported originals, historical members, and saved identities authored from this baseline onward must survive upgrades without loss or silent reinterpretation. The intentional prelaunch reference and URL reset does not authorize clearing personal storage, changing retained source bodies, or aliasing an unavailable old entity to a new definition. Older self-contained data remains governed by its explicit format and exact source identity; unsupported references stay unresolved.

Source identity, revision, and checksum remain exact. A changed bundled source requires a new revision. [`source-revisions.json`](../src/catalog/source-revisions.json) records packaged source receipts. Direct Reference links and saved workspaces can use a receipt to verify the corresponding [archived vanilla body](development.md) from this site. Portable backups retain complete bodies. Never substitute a newer revision or a similarly named definition.

### Native class overview

For PC 1.7.0.1 and 1.7.1.3, `BattlerMember.RecalcPassiveStats` applies the job's innate passives. `BattlerMember.IsJobMastered` checks learned ability and passive flags in the tree. Sum each distinct learnable node's JP cost once, divide by 100 for LP and show sight learning separately. Resolve all targets in the job's own catalog and mode. The class crystal location comes from `LocationBiomeID`. The attributed master directions are a separate supplement shared by both releases.

The standard level is 3 in `system.dat` member defaults. `Party.SetupNewGame` calls `HEquipment.EquipStarterEquipment`. The reviewed candidates pass the positive-level, level cap, auto-equip and job permission checks. The second hand accepts shields with a compatible main hand. Starter accessories are disabled. `EquipmentLevelJobPreferenceTypeComparer` prioritizes level, preferred type, type order and item sort order. Only jobs offered by `WindowJobOptions` have actual starting gear. Other classes show a hypothetical level 3 selection under the same rules. This projection makes no inventory, randomizer or mod claims.

## Game databases and implementation

[`native-game-data.json`](../src/catalog/native-game-data.json) contains the normalized native databases, executable version evidence, file hashes, numeric enums, and extraction provenance. It covers enemies and their actions, drops and steals, abilities, statuses, equipment, items, classes and learn trees, passives, recipes, biomes, encounters, difficulty, growth, and selected configuration. Vanilla and Chaos patches remain separate records until an explicit Game Setup selects their behavior.

Native record IDs establish identity. Repeated names, test records, dummy records, and mode variants remain distinct. A null database field is a known absent source value; it does not establish an unreviewed runtime default. Enum labels identify numeric values without proving the behavior of every modifier.

[`native-mechanics.json`](../src/catalog/native-mechanics.json) supplies standalone descriptions for reviewed implementation facts. Each description retains executable and source-file fingerprints and method locators. No community description is required as an underlying record. Calculations and native mechanic claims are not filled from a guide or guessed from a matching modifier name. A separate guidance file attributes arrival landmarks, acquisition directions, and class-master locations to their wiki revisions. The Quintar guide separately credits route choices. It supplies explanatory text only and cannot change native records or calculation inputs.

The [calculation package](calculations.md) preserves native integer steps, rounding, modifier order, and explicit input requirements. Synthetic fixtures compare supported arithmetic with compiled unchanged native methods. Native source access does not establish a complete encounter simulation or platform parity beyond the verified scope.

For a PC catalog refresh, pass the Windows `Content` directory or the macOS `Crystal Project.app` bundle to the updater. The bundle's `Contents/Resources/Content` directory also works. Keep that directory in its original layout so the updater can identify macOS. Both distributions use a managed `Crystal Project.exe`. The extraction receipt records the source platform and executable hash. Reviewed gameplay remains shared across PC.

The updater requires a reviewed JSON enum receipt for the exact executable. Set `schemaVersion` to `1`, `executableSha256` to the lowercase SHA-256 digest of the managed executable, and `enums` to a map of the types in `NATIVE_ENUM_TYPES`. Each type maps decimal integer strings to identifier labels. Review the labels independently. The digest binds the receipt to a build and cannot verify label meanings. Ordinary builds and offline checks use the committed catalog directly.

Regenerate the identity projections before checking a changed snapshot. An unrecognized executable requires review of the learning-cost conversion in `WindowLearnAbilitySelect.Draw` before the class-tree generator will accept it. Extraction alone does not extend gameplay or save compatibility.

```sh
npm run game-data:update -- --input <game-content-directory-or-app> --enums <receipt.json>
npm run class-trees:update -- -i <Content>
npm run game-identities:update
npm run game-data:check
npm run game-assets:update -- -i <Content>
npm run entity-reference:update -- -i <game-directory>
npm run world-acquisition:update -- -i <game-directory>
npm run world-map:update -- -i <game-directory>
node scripts/update-native-stats.mjs -i <game-directory>
node scripts/update-combat-calculations.mjs
npm run calculations:reference
```

Use the directory containing `Crystal Project.exe` for `<game-directory>` and its `Content` child for `<Content>`. On macOS the game directory is `Contents/Resources` inside the app. Review Crystal Edit schema changes and update the schema fingerprints before regenerating entity and world references.

Before running `npm run mods:index:update` for a new vanilla revision, [archive the previous packed catalog](development.md) and advance `STARTER_CATALOG_REVISION_ID`. Keep the previous checksum receipt. Regenerate the reports with `npm run certainty:audit` and `npm run sources:audit`. Review the importer interpretation and its dependency snapshot before checking the new revision.

Inspect each command's help for exact inputs. The updater decodes containers and checks executable metadata and the supplied enum receipt without executing the game. Review source identity, version, modes, numeric identities, and normalized changes before committing a new catalog revision. Do not commit an installation, decompiled code, private export, or local filesystem paths. Ordinary builds and checks use only committed factual projections and Node dependencies.

## Native reference features

Ability power expressions use the native record's base, attack, and stat coefficients before battle modifiers. The approximation sign marks formulas where integer truncation can matter. Reference tooltips evaluate an example with the [native power calculation](calculation-reference.md#combat-abilitypower). Triggered abilities use their own records. Travel item effects use the linked ability and destination or mount from the inspected game version.

Native descriptions expand the game's vocabulary and supported display rules, including linked item abilities. Unsupported display rules remain explicit. Imported text and formulas are never executed. Equipment categories, flat stats, class permissions, costs, and learn trees resolve from their source records rather than inherited wiki fields.

[`world-acquisition-v1.json`](../src/catalog/world-acquisition-v1.json) and reviewed condition facts supply acquisition routes, including chest rewards, shops, NPC trades, drops, steals, and world interactions. Loot availability and per-attempt steal success stay separate. A missing supported route does not prove an item unobtainable. Gardening, encounter conditions, and reviewed shop prices retain their own fingerprinted evidence.

Search and browser titles use a subset of the world acquisition data. The production build includes NPC offers and equipment grants in the startup catalog so Cmd-K can open immediately. Item details and the World Map load the complete set of routes. Both use the same source fingerprints and reviewed conditions.

The native `Recipe` name can refer to an item the shop takes. Reference names a verified NPC trade by the result of its top-level loot relationship and retains the original name for search. Matching the bundled catalog, the shop placement, and the linked items protects imported definitions with similar names or IDs. The source record and its link identity stay intact.

Class seal rewards require a matching mastery condition on the grant. The Boomer Treasury grants are loans because the [reviewed route facts](../src/catalog/acquisition-route-facts.json) also establish how to return each item. A grant alone cannot establish a loan or rule out other conditions.

The [world map](../src/catalog/world-map.json) uses native placements and authored world records. Coordinates establish placements rather than player progress or route recommendations. Mod previews follow exact enabled source layers and retain unresolved references when a record is unavailable.

The Quintar guide retains a compact attributed route and practical capture directions, with every pairing checked against native breeding rules. Native rules supply pairing outcomes, race requirements, readiness, nursery capacity, food, and Incubator behavior. Route choices and landmark directions retain their supplemental attribution rather than being presented as native mechanics. Existing completed-step records are preserved without assigning them to a different recipe.

In Crystal Project PC 1.7.0.1, `EntityNpc.Setup` uses the NPC's X, Y and Z coordinates. `PhysicsEntity.RefreshRegion` reads the biome at the world position through `VoxelWorld.GetBiome`. The exported biome field can be zero even when the NPC has a complete position. CryKit normally uses a known region's layer. For bundled placements with biome zero, it also checks the native terrain. A unique height match at the same X and Z identifies a display layer while the area remains unrecorded. This check cannot establish a modded terrain height or a biome name.

## Artwork

Native artwork uses explicit numeric database identities, texture paths, and crop regions. [`game-assets.json`](../src/catalog/game-assets.json) retains extraction evidence and coverage gaps; [`game-artwork.json`](../src/catalog/game-artwork.json) is its runtime projection. Local content-addressed PNGs are emitted with the application and prepared for offline use. No game installation, wiki, or CDN is contacted at runtime.

Class standing frames, creature images, equipment and status images, currency, mastery seals, and reviewed menu glyphs use exact native bindings. Class command icons use each job record's texture and cell. Weapon types and Unarmed Skill use the equipment and ability menu tables respectively. Learn trees use the PC 1.7.0.1 category order from `HAbility.GetCategory` and the artwork rules in `WindowHelper.DrawAbilityIcon`. Stances take precedence over weapon and magic categories. Only ordinary skills use the consumed item's icon. Passives share the game's enabled passive glyph. Unsupported keys remain readable text. A definition without artwork has an explicit placeholder. Names alone do not assign an image. Native artwork belongs to the game's rights holders and receives no application license grant.

Refresh and check artwork with:

```sh
npm run game-assets:update -- --input <game-content-directory>
npm run game-assets:check
```

Private imported mod artwork retains exact source ownership. [`mod-artwork.json`](../src/catalog/mod-artwork.json) and its runtime projection record source-specific bindings and gaps. Mod replacements do not silently inherit artwork from the replaced base record. An unverified image or missing texture remains unavailable. Runtime atlas checks compare crops pixel-for-pixel with the original factual snapshot.

## Mod imports and attribution

[GargoyleGuy's approved projects](../NOTICE.md#gargoyleguys-workshop-projects) ship separately from the native catalog. Their Workshop author and item links use reviewed metadata matched by project ID and file digest. The original JSON remains unchanged. Private Crystal Edit imports remain supported and retain their exact source revision, editor format, unknown fields, and project identity. Mod catalog browsing does not enable a mod. See [Crystal Edit imports](crystal-edit.md) and [Mod Inspector](mod-inspector.md).

Imported sources keep their own rights and attribution. A source or artwork match does not establish platform compatibility or a redistribution grant. The application's AGPL-3.0-only license applies to original application code; source-specific game data, artwork, fonts, and dependencies retain their separate rights.

## Verification

```sh
npm run sources:check
npm run certainty:check
npm run mods:index:check
```

The [source audit](source-audit.json) verifies that the packaged collection contains only native source claims, exact native mechanic definitions, and a canonical catalog checksum. The [certainty report](catalog-certainty.json) records source states and supported presentation gaps. Complete publication verification follows [development guidance](development.md#publication-verification); focused checks alone do not establish compatibility across consumers.
