# User guide

Start with the [first-build walkthrough](../README.md#try-your-first-build) if you are new to Crystal Kit. This guide covers the details you can explore as you need them.

[Getting around](#getting-around) · [Builds](#create-and-save-builds) · [Teams](#check-a-team) · [Characters](#record-characters) · [Inventory and progress](#track-inventory-and-progress) · [World Map](#explore-the-world-map) · [Reference](#browse-reference-data) · [Save Editor](#edit-a-game-save) · [Backups](#imports-backups-and-privacy) · [Offline use](#use-the-app-offline)

## Getting around

The app opens to the build library. On first launch, choose **Continue without mods** for the base game or pick [optional projects](mods.md#choose-a-starting-set). You can change your choices under **Mods > Choose mods**. Toolkit groups Builds, Teams, Reference, World Map, Mods, and Save Editor in the main menu. Characters, Inventory, and Progress live under Tracking. Buildcrafting works without entering a Playthrough or characters. Tracking connects plans to your observed game state when you choose to use it. On mobile, **More** opens every destination without scrolling the bottom menu.

In the sidebar, expand **Mods** or **Progress** to choose a page. Opening a subsection directly expands its group. Choosing a different destination in the sidebar, bottom bar, or **More** starts at the top of that page. Browser Back and Forward restore your last position when returning to a destination in the same visit. Opening or closing a picker leaves the underlying page in place, and saving a progress tile keeps the board where you were working.

Press Tab to reveal **Skip to main content**, then Enter to jump into the current page. Choosing a different destination also moves keyboard focus into the page. Press Escape to dismiss Search or **More** and return focus to the control that opened it.

The first visit includes a labeled sample Playthrough with sample characters, their starting equipment, character sheets, four starting Builds matching the characters' spawn loadouts, a saved four-member Team using those Builds, and an active sample party plan. The Build Library also includes four sample nontrivial Builds with saved modded Game Setups. The Playthrough records are synthetic, and the additional Builds let you explore more complete plans. Start a new Build, create a blank Playthrough for your own tracked game, or replace all planner data with an import. Builds, Teams, and Game Setups are shared across Playthroughs. Reloading retains saved edits; clearing the browser's application data starts the sample again. Existing browser data is not reseeded when the app updates.

Use **Data & Settings > Choose mods** to search available versions or continue with the base game. Selected versions are added to Reference and enabled in the starting Game Setup; you can change them later. Import additional JSON through **Mods > Editor workspace**.

### Choose a Playthrough and Game Setup

**Game Setups** describe the game rules used for planning: base game version, difficulty, and enabled mods. Open **Builds > Game Setups** or **Data & Settings > Saved Setups** to create or edit a reusable setup. **Start a Build** uses the chosen setup as a starting point. New planning setups default to PC 1.7.1.3. Mods can require a minimum character level to equip gear or use an ability. Each saved checkpoint keeps its exact rules, so later edits do not change earlier plans.

The editor puts **Game version** and **Difficulty** first. **Enter exact version** accepts a version not listed. **Base game details** contains platform and mode. New starter setups and blank Playthroughs use CryKit's latest supported PC version. An older built-in starter receives a new preset revision, and its saved checkpoints retain their original version. New setups default to **Standard** mode and **Normal** difficulty, including the sample starter setup and fresh Build settings. Opening or copying a saved setup retains its recorded difficulty, including Unknown; imports and older setups with no recorded difficulty stay unknown. **Mods** contains ordered imported revisions, with named choices under **Mods without imported files** for cases where a mod file is unavailable. A mod name alone does not establish its calculation effects. **Rules from game data** shows supported changes and coverage gaps. PP budgets and equipment layouts are not arbitrary configuration controls.

Saving creates a new setup revision. Unchanged forms cannot create duplicate revisions. **Discard changes** restores the opened revision after confirmation. Closing with unsaved changes asks whether to discard or keep editing. A failed save retains the draft for **Retry save**.

A **Playthrough** represents one tracked game save and owns characters, inventory, progress, and party plans. Its selector appears on Tracking pages. Open **Data & Settings > Playthrough** to switch saves, or expand **New Playthrough** to create a blank one. A new Playthrough starts in Standard mode and Normal difficulty with the supported PC version and unknown platform and mods unless you explicitly choose an existing setup. This page displays the selected rules as a read-only summary. Choose a saved revision under **Game Setup to apply**, review its summary, then choose **Apply to** followed by the Playthrough's name. Create or edit version, difficulty, and mods under **Saved Setups**. Saving a setup never applies it to a Playthrough automatically.

**Party plan** selects the tracked party used for inventory and readiness checks. **None selected** clears the selection without deleting a plan. Finish open drafts or retry failed saves before switching.

## Manage mods

Open **Mods > Editor workspace**, choose a Crystal Edit JSON file, and inspect or edit its records. Apply edits to save the working draft, then choose **Save to CryKit** to add it to **Mod library**. Saved versions are grouped by project ID; changed contents create another revision. Each mod card offers **Edit mod JSON**, updated-version imports, and manual catalog maintenance directly. **Edit mod JSON** opens an exact saved source for further editing. Selecting a class, item, passive, or growth class whose mod is not enabled opens a confirmation dialog. Choose **Enable and select <definition>** to enable its exact source version and accept the selection. **Cancel**, Escape, or closing the dialog preserves the previous field value. **Version details** offers other bundled or saved versions. A bundled source is archived locally only after confirmation. **Game Setup** starts collapsed; expand **Game Setup > Mods** to manage sources, enabled state, and calculation support. An existing build with a disabled required mod offers **Enable <mod>** directly in its calculation message, opening the same dialog. **Save build** or **Save new revision** saves those rules and exact source pins with the checkpoint. Saved Game Setups supply starting templates; other builds and the Playthrough retain their own rules. **Add another mod** offers the rest of the library, and **Mod priority and replacement links** controls ordering and reviewed identity links.

Supported game and mod data supplies calculation constants and difficulty effects. The collapsed **Game Setup** summary names enabled source mods and distinguishes named-only settings. **Rules from game data** shows the selected bonus profile first; expand **All bonus profiles**, **Other rule changes**, or **Difficulty and engine rules** for more detail. Rule changes use plain-language effect labels, with the exact technical names available from info icons on hover, keyboard focus, or tap. Incomplete or unsupported changes remain explicit. The library is included in planner backups; editor drafts have separate downloads. See [Mods and the editor workspace](mod-inspector.md) for inspection, exports, and recovery.

## Create and save builds

Choose **Builds > New Build** to open a blank Build sheet. Type into class, sub-command, equipment, accessory, or passive fields and select a matching catalog or personal definition. Search text never becomes a saved selection or creates a definition. Sub-commands use **Command (Class)** labels. The sub-command supplies its command without granting that class's equipment permissions. No recorded inventory, character, or learned skills are required.

A new Build starts with the most recently edited personal Build's Game Setup, or the selected planning setup when no personal Build is available. Sample Builds are not used as the previous-Build default. The collapsed Game Setup summary identifies the saved rules. Creating a member within a Team reuses that Team's first assigned checkpoint setup. Open **Game Setup** to choose version, difficulty, and mods, or **Copy Game Setup** to use a saved setup. Changes save with the checkpoint and leave other builds and Playthroughs unchanged. Equipment uses the standard layout; passives form an ordered list. Named mod choices support Enabled, Disabled, and Unknown, while imported mods supply exact definitions and supported calculation constants.

Class, equipment, and passive controls appear before optional Build details and the collapsible **Stats** section. Successful loadout checks use a compact summary; conflicts remain visible. Section shortcuts jump directly to each group. The primary class's growth chart stays visible beneath the Class selector and names the class it describes. Selecting or inspecting a sub-command leaves the chart unchanged. Its ratings use the game's colored full and half stars. The same ratings appear in Reference, with source details and explicit unknown values. Class ratings describe base-stat scaling and growth; they are separate from a character's recorded stats. Build editing starts at level 60 with all growth in the primary class when no calculation inputs were saved. Adjust level and growth history under **Loadout > Stats > Calculated stats**. The totals summary stays visible; expand **Stat breakdown**, **Compare gender bonuses**, or **Calculation sources and coverage** when you need those details. Explicitly saved unknown levels remain unknown. If an input blocks totals, the page explains what needs attention and keeps available components visible; choose **Review Game Setup** for a setup blocker.

Class and sub-command details list their command abilities with icons and base costs. Hover or focus an ability for its description and effects; tap it on touch screens.

### Choose equipment and passives

Equipment searches exclude identified category articles. Search matches names, displayed stats, and effects, prioritizing exact names and identifying matches found in details. Press Enter to choose a sole result, or use the arrow keys to select among matches. In an optional field, press Up from the first match to reach **Leave empty**, then Enter to clear the field. Choices show catalog stats and effects, with full reference fields and attribution available beneath each selection. Native equipment records show their source identity and level to distinguish similarly named items. Native effects and numeric facts take precedence over reviewed older summaries. Readable descriptions, strategy, and directions remain visible under **Description**, with attribution and corrected historical claims in **Sources**. Similar spellings remain separate identities and are labeled when their relationship is unconfirmed; entries supported only by name evidence sort after detailed records.

Choose **Compare** beside a candidate to inspect it. After **View in Reference**, browser Back restores the comparison. **Back to results** returns to the candidate in the list.

Selected fields show definition artwork, and empty fields show their slot's role icon. Primary class summaries show the command and the weapon, shield, and armor permissions that distinguish classes. Hover or focus an icon for its name. Sub-command summaries omit those permission icons. Monetary cost appears last in detailed facts and is omitted from compact field summaries. PP remains visible for passive planning. On wide screens the selection inspector stays beside the loadout, showing a prompt until a definition is inspected. Narrow layouts stack the inspector below the fields. The library starts collapsed above the editor on every screen size.

Equipment searches assess candidates against the whole draft, including equipment permissions and occupied hands. **Search filters** holds category, ordering, compatibility, and broader-source controls. **Hide known equipment conflicts** is on by default. Hidden matches show their count and an action to reveal them. If every match is hidden, the picker explains the equipment requirements and recovery options. Unknown compatibility remains visible. Filter by **Equipment category** or order by a listed stat with **Sort results**. Unknown stat values follow known values. The order uses listed values before applying Build bonuses. A two-handed Mainhand explicitly occupies Offhand, with an action that clears Mainhand before choosing another Offhand. Slot-specific issues appear beside the selection and offer review links in Build validity.

With a Playthrough selected, check **Enough in stock** to narrow equipment choices to items with enough confirmed copies. The picker counts the other slots in this Build or Team, including unsaved changes, and keeps protected copies in reserve. Two members who use the same checkpoint each need a copy. Uncheck the filter to plan with missing or unrecorded items. Choosing equipment leaves your inventory unchanged.

Passive results show effects and PP costs, and both pointer hover and keyboard navigation update the inspector. A passive already selected in another row is excluded from new choices; clear its existing selection before moving it. The current row's selection remains visible, including in older builds with duplicates, which still show a validation conflict. The result count shows how much PP is available, including points freed by replacing the selected passive. Check **Fits budget** to show choices with a known affordable cost. An unresolved budget disables this filter. Search results show disabled or unconfirmed mod choices by default, with gray artwork and their Game Setup status. Selecting one opens the enable-mod confirmation flow. Under **Search filters**, uncheck **Include disabled or unconfirmed mods** to hide those choices, or include other source variants. Existing selections stay visible. Expand **Mod passive options** above the passive fields to include learnable innates. The innate toggle starts from the setup's enabled mod state and remembers an explicit browser preference across Builds; it does not change saved passives or rules.

A Build without a class displays draft guidance rather than a successful compatibility badge. Empty equipment slots are allowed and do not imply a compatibility conflict. Build validity sums the PP costs of every equipped passive against the pinned Game Setup's limit and reports unresolved costs separately. The PC 1.7.1.3 model uses the game's 10 PP budget. Imported mods can change individual passive costs; unsupported rule changes remain unresolved. The limit is a budget, not a count of passive positions or a character observation. Validation also checks documented class, equipment, slot, hand, and passive rules without depending on a character or inventory. These loadout checks are separate from stat calculation coverage. Stat views identify their resting or battle-scenario scope, with further details under **Calculation coverage** beside the totals.

### Save checkpoints and make copies

**Save build** in the page header creates the Build and its first checkpoint together. Give the draft a title or make a change to enable its first save. A Build with a class can use the class name as its title. **Checks & Notes** contains rotation notes, assumptions, and the checkpoint name. The sheet stays directly editable on desktop and mobile, and further passive rows appear as selections are added.

Click a saved Build's title or its pencil icon in the page header to rename it. **More > Rename** opens the same field. Press Enter or choose **Save details** to save the title and any pending tags without creating a checkpoint or saving unfinished loadout edits. Escape cancels the title edit while retaining pending tags. Closing More retains the draft. **Cancel details** discards both title and tag edits; leaving with either edited offers **Save and continue** or **Discard and continue**.

Tags are optional labels for organizing your Build Library, such as `healer` or `early game`. Open **More > Tags** in a saved Build's header to add or remove them. Type one tag at a time and press Enter or choose **Add tag**; suggestions reuse tags from your library. **Save details** also includes a tag still typed in the input. Spaces at the ends are trimmed, blank tags are ignored, and duplicate tags are combined without regard to letter case. New Builds offer **Tags** below the loadout, saving them with the first checkpoint.

Turn off **Show sample builds** to hide sample-tagged examples without deleting them. Library cards display saved tags, and both library search and Cmd+K / Ctrl+K search match them. Clones retain tags and complete backups preserve them; share links omit these library labels.

Choose **More > Clone Build** to make a separate Build within the same Game Setup. **Save new revision** in the header creates a new immutable checkpoint. The header's **Editor checkpoint** selector chooses the content base; saving from an older checkpoint creates a new latest revision. Builds from another Game Setup remain directly editable using their checkpoint's pinned behavior and catalog definitions.

Builds have no lifecycle classifications. Use optional tags such as `template` or `theorycraft` to organize them; any saved Build can be cloned as a starting point. Save status and checkpoint history describe the actual saved configuration, while tracked party plans retain their separate draft and hypothetical contexts.

Repeated equipment defaults to **Use a separate item**. Under **Item copies**, choose **Share one item with** another slot only when the game allows one physical item to occupy both. This is a planned allocation and does not record inventory. Selecting a Build collapses the library to leave room for the editor; library search and revision comparison remain inside its disclosure.

Optional tracking actions live under **Use with Tracking**, including character comparisons, recording, and party readiness. Readiness and recording actions follow the saved checkpoint displayed in the editor. Creating a party plan from readiness uses the saved checkpoint's Game Setup and catalog snapshot, even when the current Playthrough uses another Game Setup. Shared validation causes are grouped, with affected slots and links to the relevant records or settings.

### Explore stat estimates

On a phone, **More** contains checkpoint selection and sharing. Open **Class growth** to inspect ratings or use **Compare** beside a picker result to inspect it before choosing. Saving keeps the open Loadout or Checks & Notes view. To checkpoint an unchanged loadout, give it a checkpoint name in Checks & Notes.

The build editor also checks documented equipment permissions, hand occupancy, roles, and unique flags before a scenario exists. On **Loadout**, **Stats** saves the calculation level and growth allocation with each checkpoint, defaulting to level 60 and all growth in the primary class. Untouched allocations follow the primary class and level. Editing one preserves your manual allocation until explicitly reset. Numeric controls and fixed-scale sliders share one allowance. The selected gender determines the visible totals. Open **Stat contributions** for the base, equipment, level, and gender columns. **Compare gender bonuses** shows no-bonus, male, and female cases. **Growth and loadout breakdown** and **Sample damage calculations** provide supporting comparisons. **Export calculation package** shares the versioned formulas, constants and evidence without personal data. Model-less saved plans also use supported native numeric inputs. Missing levels and unsupported custom assumptions remain unknown.

If a **Stats** table shows a scroll hint, swipe sideways or press Tab to focus the table and use the left and right arrow keys. In **Growth and loadout breakdown**, the short stat labels stay in view when there is room beside the values.

**Checks & Notes > Ability and hit-chance preview** offers effective costs alongside coefficient-power and physical-hit-curve previews. The ability picker lists your Class and Subclass abilities first, followed by Other abilities. All abilities remain searchable, and changing classes keeps your selected preview ability. Choose **Add battle scenario** to supply current resources, active statuses, separate actor and target turn counts, and a self or monster target. The scenario calculates supported damage or healing, hit and critical thresholds, variance amplitudes, periodic effects, and status application chances and durations. Target difficulty uses the pinned Game Setup. Unknown inputs leave dependent results unknown while independent results remain available. Calculations do not alter recorded character data. See [build mechanics and calculation scope](planner-mechanics.md).

Battle scenarios are saved assumptions, separate from character observations. New scenarios explicitly start both actor and target at turn zero with no repeated actions, no selected statuses or prior applications, and a target that is not charging. Self-targeted calculations use the actor's turn count. Resource amounts and threat relationships start unknown. **Use full actor resources** and **Use full target resources** explicitly fill known maxima. Remaining status duration is a count, not a multiplier; 255 represents a permanent status. Guaranteed automatic battle-start statuses can be included, while uncertain status presence needs an explicit active selection. **Use resting stats** removes the scenario from the edited plan. Older retained statuses require explicit adoption.

**Status impact** shows how one selected active actor or target status changes the ability result. It recalculates the scenario with that status removed and every other input unchanged. The displayed difference includes interactions with the remaining statuses, equipment, and target, so differences from separate status comparisons should not be added together. Unknown results stay unknown. If automatic effects can restore the removed status, the comparison explains why its absence cannot be established.

Battle outcomes are snapshot previews before random rolls, survival effects, and resource clamping. They do not simulate action scheduling, reactions, target legality, encounter progression, or game-state inspection. Shares and saved copies preserve scenario inputs and show the same supported calculations.

Read-only Build and Team views also let you choose a preview ability and try battle conditions under **Checks & Notes > Ability and hit-chance preview**. These experiments use the viewed Build's matching sources and are not saved. **Reset preview** restores the shared inputs; leaving the checks view, changing members, or reloading clears the experiment. **Save a copy** copies the original shared inputs.

## Share a build or team

Choose **Share build** on a build card or an open saved checkpoint, or **Share team** on a saved Team overview, then choose **Copy portable link**. Build cards share the latest checkpoint. A recipient sees **Read-only snapshot**, can inspect its selections, and can choose **Save a copy**. A new unsaved Build or Team shows **Not yet saved**. Matching Game Setups are reused; a different setup gets a unique name if its name is already taken. Team copies save four build slots directly, without requiring tracked characters. **Include written notes** adds rotation notes, written assumptions, and checkpoint names. Build behavior and calculation inputs are always included, and character observations and inventory remain local. See [share links](share-links.md) for URL capacity, catalog requirements, and privacy.

## Check a team

Open **Teams > New Team**, name the Team and choose a shared Game Setup. Choose a saved checkpoint or **Create member** in each slot. Search checkpoints by name, class, command, equipment, setup or note. You can hide samples or use the same Build more than once.

When you select a Playthrough, the checkpoint picker previews the whole Team after each possible choice. It uses your pending slot choices and the Team's shared setup. **All Team gear in stock** shows only results with selected gear, every copy confirmed and no selections outside the setup. Leave it unchecked to plan with missing or uncertain gear.

Choose **Edit member** to change the member name and equipment for this Team. **Save member and return to Team** saves that member and all pending Team changes together. The source Build and other Teams keep their names and selections. If saving fails, the draft stays open. Canceling a member edit keeps your pending Team name and slot choices.

Open **Team gear** in the editor to check the selected loadout before saving. Choose **Needs attention** to see shortages and unknown counts. Use **Go to** beside a member to focus that equipment slot, then open it and choose **Edit this slot** to try a replacement. The editor keeps protected copies in reserve. Open a saved Team to change your inventory or look up missing items.

After saving, the Team opens with the equipment and passive selections visible for its pinned checkpoints. Use the layout icons for **4 across**, **2 by 2**, or **1 at a time** to change the layout. Four across uses compact equipment tiles with inspection available on each tile; the other layouts show equipment names. The one-member view has direct member pages. Each layout retains the full loadout, checkpoint details, Build warnings, and any notes or calculation inputs. A common Game Setup appears once above the Team; differing Game Setups appear on their member cards. Build checks apply to individual checkpoints. Select a Playthrough to check shared stock. Match characters in **Adopt Team** to review readiness before recording. **Edit Team** opens the name, checkpoint, and member controls; the Teams list previews each member's class, command, main hand, off hand, checkpoint, and passive count. Empty or partial Teams can still be saved. Optional empty equipment does not mark an otherwise filled Team as a draft.

In **Edit Team**, equipment names remain visible on member cards, with keyboard-accessible inspection and **Edit this slot** to open that member at the relevant field. **Edit member** starts at the editor introduction, and returning restores the Team position. Saving a member keeps Team editing open so the remaining slots can be filled. Saving another Build checkpoint leaves existing Team pins unchanged and displays a **Newer checkpoint available** notice. Expand **Compare checkpoints**, choose **Update this slot**, then **Save Team** to retain the change. Teams can be shared and copied independently of tracking.

**Delete Team** is available on the Teams list and the saved Team detail page. Confirming removes only that saved Team. Its Builds, Build checkpoints, tracked characters, and party plans remain available.

### Count and find gear

Open **Team gear** to see how many copies each member needs. Choose a different **Team checkpoint** under **Checkpoint history** to check an earlier loadout. For one saved Build, open **Use with Tracking > Build gear**. For assigned characters, open **Party plans > Party gear**. Each filled equipment slot needs a copy unless it explicitly shares a copy with another slot on that member. Two members using the same Build still need separate copies.

**Needs attention** shows items with a shortage, protected copies needed by the plan, or an unconfirmed count. If two members need Hemp Robe and you own at least one, check your count. Exactly one means one is missing. Two with one protected means you can cover both by allowing protected copies. **Include protected copies** changes the check on a saved Team or Build. A party plan follows its own stock settings.

On a saved list, choose **Count gear** to enter exact totals for the items in view. Include equipped copies. Enter **0** for none and leave unchecked items blank. Press Enter to advance through the fields. **Save counts** updates the Playthrough named on the sheet in one change. You can do this from **Team gear** before matching any characters. Every party plan in that Playthrough sees the same inventory. **Data & Settings > History > Undo latest** reverses the whole change.

Counts keep existing notes, dates and protected copies. Use **Edit stock** to change those details or record a minimum. If several versions of an item share a count, use **Record stock** to choose the first version to save.

When an exact count or **Not currently owned** confirms a shortage, choose **Find gear**. Check the shop estimate and select a location to open its World Map marker. Use the source picker beside an item to switch shops or choose **Find elsewhere**. Back from the map or Reference keeps your choices for this visit. Use **Edit stock** after checking what you own in game.

At a shop, choose **Review purchases**. Enter the totals you own after shopping. For example, if you needed two robes and bought one, enter **1** if that's your only robe. **Fill planned totals** fills the remaining blank fields as if you bought every listed copy. Check the amounts before saving. The estimate shows what you still need at that shop. **Save counts** updates inventory without recording spending or adding acquisition events.

The estimate uses base game shop prices for the displayed PC version and mode. Shops without listed requirements come first, followed by lower prices and sellers carrying more of the missing items. Check any access requirements in game. Mods and randomizers can change the sources. When the platform or mods are unknown, CryKit labels the base game estimate. Mixed modes, enabled mods and unsupported versions keep the missing items visible without prices.

Only the selected purchases count toward the estimate. A chest, drop, trade or recipe can give you another lead. Open the item for the full requirements, chances and directions where available. The list does not assume a chest is unopened, a drop will occur or a shop is accessible.

Open **Preview checklist** below a gear list to take it with you. **All items** gives you a packing list, **Needs attention** includes the counts to check, and **Find gear** groups missing copies by the shops you chose. Review any custom item names and choose **Copy checklist**. If clipboard access is unavailable, copy the selected text yourself. The checklist leaves out character names and notes. Changing stock or copying a checklist leaves your Team share link unchanged.

On a saved loadout, open an item name for its [Reference entry](#browse-reference-data) and use Back to return to the list. Use **Record stock** or **Edit stock** to update your [inventory](#track-inventory-and-progress) in place. Checking gear never reserves items, assigns characters, or changes a saved checkpoint.

Open **Shared stock** warnings to see which characters need an item. Choose **Record stock** or **Edit stock** there to correct your observation while keeping your place. If you need to check Inventory, **Review stock** searches for the saved label. When the party uses more than one version of an item, the first observation lets you choose the version to save.

### Match a Team to tracked characters

To use a Team in a tracked game, choose **Adopt Team** under **Use with Tracking** on the saved overview, or **Save and adopt Team** when Team edits are pending. Match the slots to four distinct characters in the selected Playthrough. **Match by name** fills empty slots where the saved member name appears exactly once in both lists, including capitalization. It keeps your manual choices. **Undo match** reverses that step until you change a selection.

Compare each character's recorded equipment, classes and passives with the proposed Build. Open **Check party readiness and shared equipment** to review learning and **Party gear** for these matches. This check includes protected copies because the recorded party counts them. Follow an item to Reference and use Back to resume the review. Changing a match clears confirmation. Check **I applied these builds in game** before recording.

For one character, open a saved Build's **Use with Tracking > Compare / record on a character**, or choose **Compare or apply a Build** on the character page. The comparison opens on the selected tracked character. The record button names the recipient, and switching characters requires fresh confirmation. Recording creates a new current snapshot and preserves history, learning, levels, and inventory. Displayed stats require recapture. No four-character party is required for a single build.

If the character belongs to the recorded party, review how the Build changes that party's gear needs, even when you have a different plan open. A Build with a different Game Setup moves the recorded party to drafts with its original assignments. Adopting a whole Team also keeps the previous recorded party as a draft. Check the roster number and appearance when characters share a name.

In either comparison, **Hide unchanged** keeps differences and rows marked **Check** in view. Check rows include missing observations, conflicting claims and selections outside the Game Setup. Two items can share a name or inventory count but use different saved definitions. The comparison uses the exact definitions and passive order that go into the character snapshot.

**Unrecorded** means there is no observation for that slot. **No selection** means the slot is explicitly empty in the snapshot. **Omitted from snapshot** means the old slot has no entry in the new loadout. A Build without a primary class records that class as unknown.

Tracking also provides **Characters > Party plans & readiness** for draft and hypothetical assignments. Alternative plans do not reserve stock. Validation distinguishes known conflicts from facts that still need confirmation. Recording a whole Team uses one transaction, so a failed save leaves every character unchanged. Each new character snapshot names the Team checkpoint, slot and saved member when available. Renaming a source Build leaves those records alone.

## Record characters

Characters opens a roster overview with stacked game-menu cards for every character in the active Playthrough. Each card shows its current snapshot's level, primary and secondary classes, recorded stats, equipment, equipped passives, and observation date, alongside character-specific LP, mastery, and learned-skill records.

Stat names and units stay as recorded; missing HP or MP stays unknown, and current and maximum values are never assumed to be interchangeable. A known empty passive list means none are equipped, while an unknown list means the equipped passives were not recorded.

The overview follows each snapshot's pinned Game Setup revision, even when the Playthrough now uses another revision, and includes characters outside the selected party plan. **Member**, **Learn**, and **History** open the selected character directly; **Overview** returns to the roster. New characters remain blank until observations are added.

### Update a character and review history

The compact **Member** screen shows recorded vitals, class and command, equipment, and a passive strip. Select a row to update it through an anchored searchable dropdown. Desktop selection details sit beside the menu; mobile details expand beneath the selected row.

**Save changes** saves a new character snapshot without changing inventory or shared Builds. For equipment, **Empty** means nothing is equipped in that slot and **Unknown** means its contents have not been recorded. Passives use a separate ordered list with known or unknown certainty. The calculated stat panel compares resting loadout totals with recorded in-game totals. It shares the Build level and growth controls, emphasizes the selected totals, and offers **Compare gender bonuses** for no-bonus, male, and female cases with their differences. Calculation assumptions are saved separately from observed level and stats; unknown equipment or passive observations keep totals unresolved. **Status** reveals recorded totals; **Capture snapshot** records a full observation.

Unsaved changes block navigation, and failed saves retain the draft with a retry action that persists the same observation.

History can inspect a saved snapshot or compare two exact snapshots, showing changed fields first. Numeric differences require two known values with matching stat names and units and do not imply a cause.

**Compare or apply a Build** opens a saved checkpoint for comparison with this character and lists its assignments in tracked party plans.

**Learn** combines class progress and learned-node observations, with a type filter for abilities, passives, innates, and Monster Magic. Earlier character-section links remain supported.

### Import learning screenshots

Characters also offers **Learn > Import skill screenshots** for full Learn-menu captures. It reads the character and selected class locally, skips identical decoded images, and separates gold learned squares from blue available and dim locked squares. Review each screenshot before saving.

Confirmed class position maps are available for their documented Switch mod setup. Partial maps fill only confirmed names and retain unresolved squares.

Other ability names require a reviewed position mapping for each class and Game Setup revision; the screenshots do not display those names, and the app does not guess them from catalog order. Mappings can be reused across characters. Unmapped squares remain saved observations, and conflicting learning remains explicit. See [screenshot learning imports](screenshot-learning.md) for supported images, mapping reuse, recovery, and offline behavior.

## Track inventory and progress

Open **Party gear** above the Inventory list to check the active party plan, including items you have yet to record. The list below it shows your saved observations. Items used by the active plan show how many copies it needs and who uses them. Other plans can reuse those copies.

On phones, use **Search inventory** above the list or open **Filters** for inventory state, linked categories, and sources. The Filters button shows the number of active selections while closed. Search and filters apply to saved observations. The party check always includes the whole plan.

Select a linked item name to open its saved definition in Reference. If the active plan uses the item, select the plan name to check the exact equipment versions. Stock can cover different revisions of the same item. Use Back to return to the filtered inventory list.

Open an item from your saved library in **Reference** to see its current stock for the selected Playthrough. If an archived link loads a version outside your library, open the item through **Inventory** or search **Reference** for a saved version to edit stock. Choose **Record stock** or **Edit stock** to update the observation without leaving the item. The form keeps any custom inventory name and the saved version of that item. You can also mark a favorite or wishlist item while ownership is unknown.

Count all copies, including equipped ones. Choose **At least** for a known minimum or **Exact count** for a confirmed total. Choose **Not currently owned** to record zero. If you protected any copies, set **Copies to keep** to zero too. A blank count is incomplete. **Current possession unknown** leaves ownership open.

The **Add item** form in Inventory starts with focus on the item picker and uses the selected item's name. Choose "Enter an unlisted item" to record something outside the list, or "Customize display name" to give a selected item a different inventory label. Clearing the optional display name or choosing "Use item name" restores the selected item's name without changing its definition.

If you select an item already in Inventory, choose another item to keep the draft or use **Discard draft and edit saved item** to open the existing observation. A different display name or another saved version of the same item still uses the same stock.

If you try to close an edited stock observation or historical event, the form keeps your entries and shows the save and discard actions. Back from the item picker returns to the draft. If a storage failure interrupts a save, use **Retry save** in the form or **Close form** to reach the planner's recovery options.

Inventory records what you have observed about your current stock. A historical acquisition is kept separately from current stock. Party-wide progress and character learning have separate editors; neither is inferred from the other.

Progress uses the vanilla catalog saved with the selected Playthrough's Game Setup. If you use mods, the checklists and Quintar guide link to the underlying vanilla definitions. An app update leaves your marks and their original references in place.

### Track class seals

Open **Progress > Class seals** to track each vanilla class from **Class not acquired** through **Class unlocked**, **Class mastered**, and **Seal acquired**. Click a tile to advance it; clicking an acquired seal resets it to not acquired. The class and seal links open their Reference entries without changing the mark. Use **Edit multiple** to select a group and set it to one state, or **Details** on a recorded tile to inspect its observations and notes.

Marks save automatically to the selected Playthrough and are included in backups. They record party-wide progress without marking any character's skills learned or changing inventory. Imported uncertainty remains available for review. If a save fails, finish recovery through the application's retry or backup controls before switching context.

### Track summons

Open **Progress > Summons** to mark Summoner skills available for the active Playthrough. The board follows the game's skill-tree layout, omits the passive nodes, and labels each summon with its deity title. Pinga is the starting summon and stays gold (unlocked); its tile cannot be toggled. The other tiles start gray; click a tile to turn it gold, then click again to undo. There is no intermediate blue stage and no record of which characters learned the skills. For the other summons, defeat the deity with a Summoner in your party before marking the skill available.

Follow **Skill** or **Deity** beneath a tile to open its matching Reference page without changing its unlock state. Marks save automatically, remain separate between Playthroughs, and are included in backups. Imported unknown or conflicting unlock values show **Needs confirmation** until you choose a state. If a save fails, the tile returns to its saved state and offers **Retry summon**. The board and bundled artwork work offline after preparing the app. See [summon reference evidence](summons.md) for the source scope.

### Track travel and capability unlocks

Open **Progress > Travel & unlocks** to mark mount instruments, reusable shrine stones, and capability items acquired or not acquired for the selected Playthrough. Each tile shows a game icon and links to its attributed location and requirements in Reference. Search and filter the checklist to review what remains. Imported values that are unknown or conflicting stay unconfirmed until you choose a state. These marks save automatically and remain separate from inventory quantities and character learning.

### Follow the Golden Quintar guide

Open **Progress > Quintar breeding** for an ordered guide through nursery access, wild eggs, both breeding branches, and the Golden Quintar. Unmarked tiles have gray symbols; clicking a tile marks it complete and restores its color. Click again to undo. **Go to next step** takes you to the first unmarked tile. **Class seals** returns to the mastery board.

The next unmarked breeding step opens its instructions. Expand another tile's **Step instructions** or **Pairing and breeding instructions** to review its parents, minimum first-place wins on different race tracks, and which parents to keep or release after hatching. Repeated wins on one track count once. Desert and Highland require one win from their partner, River two, Black three, Aqua four, and Gold five. Release advice follows the displayed route only; retain quintars you need for another purpose. **Breeding tips** explains readiness, food effects, nursery space, and Incubator use from Crystal Project 1.7.1.3 game facts. The Ocarina price comes from the bundled native shop data. The chosen route and capture landmarks retain their guide attribution. Switch and mod applicability remain unverified.

Completion marks belong to the selected Playthrough, save automatically, and survive reloads and native backups. You can mark steps in any order; missing prerequisite marks remain visible and are never filled in automatically. Marks record completed actions without changing your inventory, nursery roster, character learning, or class seals. A failed save restores the tile's saved state and offers **Retry step**. The guide works offline after preparing the application for offline use.

## Explore the world map

Open **World Map** to explore the bundled Crystal Project 1.7.1.3 map. Drag to pan, use the zoom controls or the mouse wheel to zoom, and choose **Fit map** to see the selected layer. Nearby markers group together at wider views; zooming reveals individual locations. Use **Map layer** to switch between the overworld and underground maps where places overlap.

Use **Search map** to find a place, NPC, boss, resource, chest, chest contents, or either side of a base-game NPC trade. Selecting a result reveals its marker and opens its details, even when it belongs to another map layer. Marker details retain source coordinates, contents, conditions, and available Reference links. Filters let you choose the kinds of locations and sources to show. **Resources** covers source-backed mining nodes, planting plots, and ground pickups; **Objects** keeps voxel props such as buttons and movable blocks separate from people. Mod markers have a separate outline and source label so their provenance remains visible without relying on color alone.

Select a **Game Setup** to preview its ordered mod layers. You can also preview mods separately from your saved setups, using available Crystal Edit projects. Preview choices affect this map view; they do not enable a mod in your game or rewrite saved builds. Import a project through **Mods > Editor workspace** and save it to CryKit to make its exact source available for preview.

**Copy location link** shares a place using the recipient's own map setup. For a missing mod location, a temporary pin shows the shared coordinates on the map. Your preview and selected Game Setup stay in this browser for guest use. In an account, they last until you reload or leave the account. See [map links](navigation.md#map-links) for examples.

The atlas depicts the inspected base game's terrain. Crystal Edit exports can supply added or overridden entity placements and definitions, but they do not supply replacement voxel world geometry. A mod that changes terrain may therefore have placements whose backdrop differs from the game. Unresolved entities, missing coordinates, and unsupported changes remain explicit. Map markers describe possible placements and interactions; they do not establish whether a chest is opened, an NPC is present, a boss is defeated, or an item belongs to your Playthrough. The map reveals locations and rewards and can contain spoilers. See [map sources and boundaries](catalog-sources.md#native-world-map).

To author placements, open **Mods > Editor workspace > Map editor**. **New map mod** starts a blank project. Choose a voxel material and biome, then click or tap visible faces with **Paint blocks**, or drag to paint a connected stroke. **Erase blocks** removes added stationary blocks; each stroke has one undo step. Left/right controls rotate the camera horizontally, and up/down controls tilt between side, angled and top views in 45-degree steps. Choose **Move / pan** to drag complete imported placements on X/Z or adjust height Y, and **Voxel platform** for exact coordinates and dimensions. The isometric view includes native walls, tree trunks, and surface-height comparison. Use the adjacent orientation map to find your bearings and navigate the camera; its Region and World scales keep wider terrain context visible. Zooming out expands the isometric workspace. Switch to the world map overview to choose a placement destination. Review and export ordinary Crystal Edit JSON. See [map placement editing](mod-inspector.md#edit-map-placements) for undo, draft recovery, and in-game verification limits.

## Browse reference data

Verified native game facts appear as ordinary content without citation markers. Uncertain values and external claims, including mod or imported records, use a small superscript quotation-mark **Sources** icon attached to the relevant text. Click or tap it for attribution and evidence in a compact popup. Escape closes the popup and returns focus to the icon; readable descriptions and gameplay requirements stay with the content. Original source records remain preserved even when their citations are not shown.

A searchable, revisioned reference combines native Crystal Project 1.7.1.3 game records, mod exports, and attributed community evidence for items, classes, abilities, passives, innates, Monster Magic, monsters, commands, statuses, NPC trades, and locations. Catalog presence never establishes ownership or learning. Documented facts, source conflicts, and missing details remain distinct, and Nintendo Switch or official mod-pack parity is not assumed; see [catalog sources](catalog-sources.md). Sample equipment follows the bundled class pages' initial equipment lists, while unverified rules and displayed stats remain unresolved. Additional reference files and personal records can be imported locally.

Open a class to see its innate effects, LP needed for mastery, and starting equipment. A class unavailable at a standard start shows a **Level 3 gear preview** instead. Select a passive or item to open its record in the same catalog revision. Crystal locations and class master directions describe different destinations.

### Search and filter

Start with a name, effect, or area. Exact names come first among equally available matches. Try **clerics hood** for **Cleric's Hood**, **Taunt Warrior** to combine a skill with its class, or **Woke Quintar Overpass** to pick the enemy in that area. Press Enter after typing to open the first result, or use the arrow keys to choose another. **Reference results** takes you back to the list.

Choose **Items**, **Classes**, **Abilities** or **Monsters** above the unfiltered results to jump straight to that list. The base game version appears beside the match count. Entries from mods and other versions carry their own labels.

Open **Filters** on a phone, then tap **View results** when ready. Choose **Type** to combine types or narrow the categories. Search inside **Category** for an equipment family, skill, combat effect or imported tag. **Axes** includes base and mod axes. Under **Additional reference**, turn on **Technical data** for enemy groups, overworld enemy behavior, game configuration and engine mechanics. You can include other game modes separately.

When mods are in your Reference library, use **Mod** to choose **Base game** or a particular mod. **Custom definitions & imports** appears when you have custom definitions or imported reference data such as a workbook. Open a definition to see citations for individual facts.

Choices in one group work together as alternatives. For example, select Warrior and Rogue to see either class, then select Abilities to narrow both. Counts show confirmed matches under the other filters. Missing or conflicting facts can produce **Possible match** results. **Equipment slot** uses recorded slots or equipment types. Class permissions and hand requirements still apply.

Remove a selection above the results, clear the search box to keep your filters, or use **Clear all** to start over. If a filter hides every match, **Clear filters and keep search** preserves what you typed. Filters survive navigation and reloads.

Opening a definition uses the full content width. For native equipment, battle-start bonuses appear with the status that grants them. Open the status to inspect its effects, or open **Sources** for the game description. **Equipment level** ranks gear for comparison. You can equip gear above your character's level. Expand **Classes with this proficiency** to open a class, or select **Show chest on map** for a recorded chest location. Short facts share columns, while tables and longer descriptions have their labels above them and span the page. On narrow screens, wide tables scroll within their own area. Select **Reference results** to reopen the list with the same search and filters. Catalog and personal definitions use the same layout. Gameplay facts and planning rules stay directly visible, including costs, slots, requirements, grants, and listed stat contributions. **Technical details** contains engine flags and raw modifier tables. **Sources** retains the exact evidence and provenance.

Vanilla classes all allow accessories, so **Equipment permissions** omits them on those class pages. For modded classes, **No accessory proficiency** means the class itself does not grant it. An equipped passive can still grant that proficiency.

Native **Ability details** shows targeting, use in battle or in the field, applicable weapon requirements, scaling stats, and resource costs. An ability with an assigned element shows its name. Expand **Technical details** for the underlying fields, including unset elements and raw modifiers.

### Find item acquisition routes

Open an item or equipment entry and look under **How to obtain** for shops, chests, monster drops, steals, NPC trades, rewards, loans, starting inventory, and Lost & Found recovery. Follow links to inspect a monster or find an item you need. **Game mode** selects Standard, Vanilla, or Chaos and stays in acquisition links and the address through reloads.

Search for either side of an **NPC trade** in Reference or quick search. The title names what you get. Open the trade to see what to give, the coin cost, and where to go. Select the location to see the NPC on the World Map. Choose **Craft** at the shop.

For example, master Warrior and speak to Master Warrior in Capital Sequoia for the **Warrior Seal**. Quizard in Jade Cavern takes that seal and 25 gold for **Warrior Mail**. The **Boomer Sword** and **Boomer Shield** are loans. Borrow one from Boomer Treasury in Boomer Society and return it to switch.

Routes retain their costs, quantities, conditions, and source limits. Steal availability and per-attempt success are separate values. An item with no known route may still be obtainable. Base-world routes do not establish Switch, modded, or randomized placement. See [acquisition sources and boundaries](catalog-sources.md#finding-acquisition-routes-from-an-item).

### Inspect enemy modes and difficulty

Native monster pages offer separate **Game mode** and **Difficulty** controls. Mode chooses the source record or its native override. Difficulty previews supported changes to HP, MP, attributes, and combat inputs. These choices stay in the address and leave saved Game Setups unchanged. Stat modifiers and battle effects can change final values. In The New World (Castle), the comparison link switches between the final battle and the team you face by revealing the Proof of Merit.

**Actions** lists moves in priority order. Each turn, the monster considers its **First choice** moves before its **Second choice** moves. It advances only if none of the earlier moves are usable. Equal weights give each eligible move the same chance. A move with twice the weight of another at that priority is twice as likely to be chosen when both qualify. Each move keeps its own use count and waiting period, even when several share a description. All listed requirements apply together unless a group says **Any of these**. A threat target is the party member the monster checks when choosing its action. Missing or unverified conditions stay explicit.

Open **Technical details** for immunities, other modifiers and monster setup. **Before difficulty adjustments** shows the original values for stats that differ from the preview. To check raw rewards in copper, priorities, weights, exact conditions or linked record IDs, open **Sources** beside the monster's name.

### Find weapon skills

To browse weapon skills, choose **Reference > Weapon skills > Weapon skills usable with > Dagger**, or press Cmd+K / Ctrl+K, type **dagger**, and open **Skills usable with Dagger**. On mobile, open **Filters** first. Results include multi-weapon and any-weapon skills, with class, listed weapon requirements, and cost visible. Spells and ordinary abilities are excluded. Unknown or conflicting requirements are available through an explicit checkbox. Filters survive details, reloads, and browser navigation. An explicitly enabled **Unrestricted Weapon Skills** mod broadens the list while retaining the original requirements. Other mod visibility follows the current Game Setup.

### Configure mods and import custom classes

Choose **Enabled**, **Disabled**, or **Unknown** for each named mod in the Game Setup editor. Open **Data & Settings > Saved Setups > Edit setup** for reusable planning rules, then **Playthrough > Game Setup to apply** to use the saved revision for a tracked game. The fixed Switch list is grouped by the two official packs. Known mod associations control definition searches and choices; unclassified entries stay visible. Character sheets retain their pinned Game Setup revision, including mod settings. See [playthrough mods](mods.md) for supported filtering and catalog gaps.

Mod badges follow exact source identity and recorded settings. A display name alone does not establish which mod supplies a definition. The Monk's base-game Brawler passive is a separate definition from a class with the same name.

Vanilla class ratings, equipment permissions, and learn trees ship with the app, extracted directly from the game's database. Class details include a growth calculator, and reviewed native mechanics have standalone reference entries. Crystal Edit `mod.json` imports support custom classes and vanilla edits without replacing personal records. See [Class data, Crystal Edit imports, and growth estimates](crystal-edit.md).

### Report reference data and create custom definitions

At the foot of a catalog entry, **Report a data issue** opens a GitHub issue draft. Bundled entries fill in the entry name and available game version and mode. Imported entries open a blank draft. Describe the discrepancy and add any supporting evidence. Native records establish facts for their recorded source version; community claims and unresolved platform differences keep their evidence. Catalog fixes go through source review and the extraction or interpretation pipeline.

Definition fields open compact searchable dropdowns beside the selected field. Choices include descriptions, source labels, and relevant stock or PP details. The surrounding form stays usable, and dropdowns fit the available space above or below their field. Search receives focus on opening; arrow keys browse choices, Enter selects, and Escape returns to the field.

Creation and editing use centered dialogs with a dim, unblurred backdrop. An outside click closes the dropdown first; unsaved-draft checks still apply to editing dialogs.

Catalog entries are read-only. Create a standalone **personal definition** from a picker or global search when an entry is missing from your reference data. These custom records are shared across your Playthroughs. **Edit custom definition** saves a new immutable revision; recorded ownership, learning, and Builds retain their exact references. Previously saved catalog versions remain readable and selectable, but cannot be cloned or edited. Reference can collect saved personal definitions into a new Game Setup revision without changing the Playthrough's current Game Setup or existing selections. Use imported Crystal Edit files and Game Setup mod layers for source-backed game modifications.

## Search, drafts, and bookmarks

Press **Cmd+K** on macOS or **Ctrl+K** elsewhere, or tap **Search**. Look up a definition, inventory item, character, Build, Team, party plan, or progress record. You can use Build tags and look up a renamed inventory item by either name.

Type a query and press **Enter** to open the first match. Use **Down** and **Up** to browse, or press the shortcut again to replace the query. **Escape** returns to the previous control. If an open form blocks navigation, choose **Return to editor** to resume it.

Choose **Filter in Reference** to search definitions with the same text and **Include mode variants and technical data** setting. This starts a fresh list so earlier filters stay out of the way. For same-name entries, check the type, location, or record number before opening one.

Build drafts can remain open while browsing Reference or World Map in the same tab; use **Return to build draft** or the Builds navigation button to resume selections, title, and notes. Save before reloading or closing the tab. Other navigation, context changes, and failed saves retain their draft guards. When open edits block navigation, the app brings the relevant warning and resolution actions into view while preserving your draft.

Pages, record details, settings sections, and modal workflows have semantic URLs. Copy the address bar to bookmark the selected view or reopen a dialog. Browser Back and Forward follow the same navigation, including nested definition pickers and editors. See [navigation and local links](navigation.md) for refresh, draft, and missing-data behavior.

Ordinary page and record links open a view without transferring your saved records. **Share build** and **Share team** instead encode a snapshot for another browser to preview and save; see [share links](share-links.md). Use a backup to move your complete planner data.

## Edit a game save

Choose **Save Editor** to open a supported Crystal Project `.sav` in your browser. Nonrandomized Standard, Vanilla, and Chaos saves use their matching PC 1.7.1.3 native definitions. Edit money and inventory, focus a party member in the shared Build-style loadout editor, or load a saved Build that resolves completely against that member and save. The searchable pickers include the save mode's native definitions and only exact active mod matches from the save; each proposed loadout reconciles unlocks, learned passives, PP, slots, and carried equipment before review. **Export edited save** stays in the page header. On phones, open **Save details and file actions** for save facts, **Download original**, and **Reset to original**. **Working copy** shows the applied-change review by default. The mod checklist matches available Crystal Edit definitions by exact project and revision; add JSON for an unmatched active revision or historical project. A disabled mod can retain its project ID and redirects without its version, so the checklist identifies the project while marking the saved revision unavailable. Supported disabled-mod residue can be reviewed and removed with **Remove mod state**, which preserves the selected game mode; historical rewards and other unattributable consequences remain. Download the edited copy and keep the original separately. Save editing uses its own workspace and does not create or update tracked Playthrough records.

The workspace keeps original bytes, working bytes, and unfinished input across reloads. Select a previously opened file under **Saved game saves**. Keep manually added mod definition files so you can select them again in another tab. Use Save Editor downloads to keep separate copies of game saves. See [save editing](save-editor.md) for supported versions, mod matching and conversion limits, preservation rules, and installation steps.

## Imports, backups, and privacy

Save open forms, then choose **Data & Settings > Import & Backup > Export backup**. The backup includes all Playthroughs, Game Setups, Builds, saved records, and retained history. Keep a copy outside your browser. If a save fails, use **Export recovery backup** directly from the error banner. It includes the retained failed-save transaction, while unsubmitted fields remain only in their open form. **Diagnostic details** preserves the error code and support identifier.

To restore on another browser or device, open **Data & Settings > Import & Backup** and select the backup under **Import or restore**. The preview puts content counts and the import action first. Review what will change before confirming; **File details and source notices** contains format metadata and source notices. A native restore replaces all local planner data in that browser; it does not merge two sets of records.

Use Data & Settings to preview a local reference workbook, supported research JSON/package, or native backup before importing it. Reference definitions do not establish ownership, learning, or mastery. A historical acquisition is preserved separately from current stock. Unsupported or conflicting mechanics remain unresolved.

The application makes no automatic requests for game data and has no login, telemetry, remote fonts, or cloud synchronization. Personal files stay in browser storage unless explicitly exported. Native backups can contain private notes and source records; handle them as personal files. A native restore replaces the local planner-data root after confirmation, while separate save lineages belong in Playthroughs inside that root.

See [local data and interchange](data-formats.md) for supported inputs, backup structure, planner-data replacement behavior, and recovery boundaries.

## Use the app offline

While connected, open **Data & Settings > Offline & Storage**. The core app includes the planner, calculations, reference data and editing tools. Select any optional **Artwork**, **Maps** or **Screenshot recognition**, then choose **Prepare for offline use**. Each option shows its app-file size and whether it has been downloaded. Progress reports files checked and downloaded; **Offline ready** means the core and your selected extras have all been checked successfully. You can keep using the app while it prepares.

Unselected extras may need a connection. Artwork uses placeholders without its download; maps and screenshot recognition need their selected files before you rely on them offline. Unchecking an extra keeps its downloaded files, while future app updates prepare only the selected extras. An existing complete offline installation keeps its selections when upgrading. If preparation fails, reconnect and retry; already prepared core files and personal records are preserved. Keep exporting backups for your personal records.

**Ask browser to keep data** requests protection against automatic removal when storage is low. It does not replace a backup or protect against clearing site data.

When an update is available, save open drafts and choose **Apply app update** in the same section. Updates wait for your approval.

If an update or artwork change does not appear, save your changes and choose **Refresh app** under **Data & Settings > Offline & Storage** while connected. This downloads the latest app files and reloads the current tab, keeping saved Playthroughs, Builds, imported references, browser preferences, and Mod Inspector originals and drafts. It also repairs cached files when the app version has not changed. If a download fails, the tab stays open and the existing cached files remain available; reconnect and retry. Clearing all site data in developer tools also deletes your saved records, so use **Refresh app** for app updates.

Updates retain the active and previous offline builds, pruning older caches from the same installation. An update never forces other tabs to reload. Reload older tabs after saving their drafts to pick up the active build; IndexedDB records are separate from these caches.

Offline use requires the hosted app or a [local production build](development.md#preview-the-production-app). Development mode does not install an offline service worker.
