[中文说明](Readme-zh.md)

![Mapdown: Obsidian mind maps in plain Markdown](docs/screenshots/mapdown-banner.jpg)

# Mapdown

**One Markdown note, two views.** Write in text, think in a mind map, and keep the two in sync.

Mapdown is an Obsidian plugin that opens your Markdown notes as editable mind maps. There is no separate file format: headings and lists are the map, and every edit in the map is saved back to the same `.md` file. It works on desktop, phones and tablets.

![Mapdown launch film: Markdown turns into a mind map, Focus Mode, node details and the feature tour](docs/screenshots/mapdown-launch.gif)

<!-- Launch film with sound: put the user-attachments link GitHub gives for mapdown-launch-720p.mp4 on its own line here. -->

![Mapdown overview](docs/screenshots/mapdown-overview.png)

## Why Mapdown

- **Your notes stay Markdown.** The map is just another view of the note. Links, search, sync and version history keep working.
- **Text and map stay in sync.** One click on the split button opens the note side by side: select a node and the Markdown jumps to its line; move the cursor in the text and the map follows.
- **Maps inside your notes.** Write `![[My map]]`, or right-click and choose **Insert mind map…**, and the map shows up in the note as a live, zoomable map. Embed a whole map or just one branch.
- **Tasks in the map.** `- [ ]` nodes get a checkbox, and parent nodes show progress like `2/5`.
- **Summaries and boundaries.** Bracket a few nodes with a summary, or draw a dashed frame around a branch. Both are stored as `%%` comments, so the note still reads as plain Markdown.
- **Present your map.** Walk the map branch by branch in fullscreen, jump to any node when someone asks, and show the whole map at the end.
- **Focus Mode.** Press `F` and the map shows only the selected branch, with the rest faded away. Work through one idea at a time, then press `F` again to get the whole map back, right where you left it.
- **Phones and tablets too.** Touch gestures and a node toolbar let you build and edit maps without a keyboard.
- **Built for Obsidian.** Nodes render Markdown, images and `[[wikilinks]]`, with hover previews.
- **Fast with big maps.** 1,000 nodes open in under 0.2 s; 5,000 stay smooth to pan and zoom.

![Focus Mode: press F to keep only the selected branch, edit inside it, press F again to return to the whole map](docs/screenshots/mapdown-focus.gif)

![Click a node and the Markdown jumps to its line; click a line and the map selects its node](docs/screenshots/mapdown-sync.gif)

![A mind map embedded in an ordinary note, with task checkboxes and progress counts](docs/screenshots/mapdown-embed.png)

## Quick start

1. Install and enable Mapdown.
2. Click the Mapdown icon in the ribbon or run **Create new mindmap**. To use a note you already have, click the Mapdown button next to the reading/editing toggle in its header.
3. To see text and map together, click the split button in the map's header. The Markdown opens on the right with selection sync on; click again to close it.
4. To show a map inside another note, right-click in that note's editor and choose **Insert mind map…**.

A minimal mind map note:

```markdown
---
mindmap-plugin: basic
---

# Project plan

## Research
- Collect references
- Summarize findings

## Execution
- Draft outline
- Review milestones
```

When you open an ordinary note as a mind map, Mapdown asks first. You can convert the note, or save the map as a new note and leave the original untouched. Converting backs up the original text before the first save.

## Features

- **Keyboard-first editing:** `Tab`, `Enter`, arrow keys and `Space` build and edit the tree (see [Keys in the map](#keys-in-the-map)).
- **Drag and drop:** the map shows where a node will land before you let go. Hold `Ctrl` to copy.
- **Multiple selection:** `Cmd/Ctrl`-click, `Shift`-click or drag a box. A bar above the selection makes tasks, bolds, highlights, quotes, adds markers, summaries and boundaries, folds, copies, cuts or deletes them in one undo step.
- **Embedded maps:** in reading view and Live Preview, `![[map]]` shows a map; `![[map#Heading]]` shows one branch and `![[map|300]]` sets the height. Click it to pan and zoom, double-click a node to open the map there. Inside a node, an embedded map shows as a card that opens it.
- **Tasks:** click a checkbox, or press `Mod + Enter`, to tick a task. Parents count the tasks below them.
- **Markers:** put priorities, colors and symbols such as ⭐ or ❓ in front of a node from the marker palette (`M`). They are plain emoji in the text, and XMind import and export map them to XMind markers.
- **Summaries and boundaries:** `S` adds a summary after the selected siblings, drawn with a brace; `B` frames a node and its branch, with an optional label. They show in every export, on a Canvas and in XMind.
- **In Markdown view:** map notes show summary and boundary ranges as thin lines beside the list, boundary labels as small tags, and the map's properties as one line. Block ids are hidden.
- **Quotes and callouts** in nodes look as they do in reading view. **Toggle quote** turns nodes into quotes and back.
- **Math:** inline `$…$` and block `$$…$$` formulas render in nodes, including blocks over several lines.
- **Branch color styles:** besides the edges, branch colors can also go on node borders, or tint the nodes with a light fill that fades toward the outer levels.
- **Layout directions:** both sides, right, left, clockwise, or downward like an org chart. Each map keeps its own direction, set from the toolbar.
- **Paste an outline:** a multi-line list pasted into the map becomes a subtree.
- **Images:** paste, drag in, or run **Insert image…**.
- **Large maps:** collapse to any level with `Alt + 1…6`, search inside collapsed branches, and jump around with the overview on maps over 300 nodes.
- **XMind:** import `.xmind` files (XMind 2020+, Zen and XMind 8) as new notes, and export maps back to `.xmind`.
- **Export:** PNG and JPEG at 1x, 2x or 4x, SVG, PDF, or a self-contained HTML page. On desktop, Mapdown asks where to save by default, and tells you when the export is done.
- **Canvas:** export a map to an Obsidian Canvas, one card per node, and keep arranging it there.

![Several nodes selected with a box on the canvas](docs/screenshots/mapdown-multiselect.png)

## Keys in the map

These keys work only while the map has focus, so they never clash with your other hotkeys. `Mod` is `Cmd` on macOS and `Ctrl` elsewhere.

| Key | Action |
| --- | --- |
| `Tab` | Add a child node |
| `Enter` | Add a sibling node, or finish editing |
| `Shift + Enter` / `Mod + Enter` | New line inside the node while editing |
| `Shift + Tab` | Move the node up one level |
| `Space` / double-click | Edit the selected node |
| `Delete` / `Backspace` | Delete the selected nodes |
| `Mod + Enter` | Make the selected node a task, or tick / untick it |
| `M` | Open the marker palette |
| `S` | Add a summary after the selected nodes |
| `B` | Add or remove a boundary |
| Arrow keys | Move between nodes |
| `Alt + Shift` + arrow keys | Move the node up, down, left or right |
| `Home` | Select and center the root node |
| `F` | Toggle Focus Mode |
| `Esc` | Exit Focus Mode, cancel editing, or clear the selection |
| `Alt + 1…6` | Collapse the map to that level |
| `Mod + A` | Select all visible nodes |
| `Mod + C` / `X` / `V` | Copy, cut, paste nodes |
| `Mod + Z` / `Mod + Y` or `Mod + Shift + Z` | Undo / redo |
| `Alt + Shift + B` / `I` / `H` | Bold / italic / highlight |
| `Mod` + mouse wheel | Zoom |

Every action is also a command, so you can find it in the command palette and assign your own hotkey. Mapdown sets no global hotkeys.

## Settings

| Setting | What it does |
| --- | --- |
| **Layout and text** |  |
| Default layout direction | Both sides, right, left, clockwise or downward, for maps that have not set their own |
| Maximum node width | Where long text wraps |
| Font size | Base text size; each level scales from it |
| Same font size for all nodes | Show every level at the base size |
| Fit to window when opening | Show the whole map when a note opens, instead of the root at 100% |
| **Colors and appearance** |  |
| Branch colors, and where they show | Color preset, and whether it colors the lines only, node borders, or tinted nodes |
| Canvas background color | Follows the theme when empty |
| Node glow | Size of the branch-colored glow; 0 turns it off |
| Show task progress | Show `done/total` on nodes with tasks below them |
| Focus Mode: background dimming and node glow | How Focus Mode looks |
| **Actions and links** |  |
| Center a node after moving it | Recenter on a node after a move command |
| Internal links | Where clicked links open, and hover previews |
| **Working with Markdown** |  |
| Sync selection in split view | Selecting in the map or the text follows in the other |
| Simplify map notes in Markdown | Hide block ids, show range lines and boundary labels, and sum up the map properties in one line |
| Heading levels for new nodes | How many top levels are written as Markdown headings; deeper nodes become list items |
| Back up a note before converting it | Keep a copy of the original |
| **Embedding and export** |  |
| Embedded maps | Show `![[map]]` as a map, and how tall it is |
| Save exported files | Ask each time, or save next to the note |

Changes apply to open maps right away, and every setting can be found with Obsidian's settings search.

## Limitations

- Mapdown structures notes; it is not a diagram tool. There are no themes, relationship lines or free-form drawing.
- XMind import and export are one-off conversions. Images, styles, relationships and boundaries around several topics are not carried over.
- In exported PNG, JPEG, SVG and PDF files, formulas show as their source text. A PDF is one page holding a high-resolution image, so its text cannot be selected.
- On phones and tablets, exports are always saved next to the note.
- The interface is in English and Simplified Chinese.

## Privacy

Mapdown has no accounts, ads or telemetry, and never reads files outside your vault. It goes online only when you export a map that shows images from the web: those images are downloaded so they can be embedded in the exported file.

## Installation

### Community plugins

Once Mapdown is listed in the Obsidian community plugin directory:

1. Open **Settings → Community plugins**.
2. Search for `Mapdown`.
3. Install and enable it.

### BRAT

Add `leftlive/mapdown` in the BRAT plugin.

### Manual

1. Download `manifest.json`, `main.js` and `styles.css` from the latest GitHub release.
2. Put them in `.obsidian/plugins/mapdown` inside your vault.
3. Reload Obsidian and enable Mapdown under **Community plugins**.

Requires Obsidian 1.8.7 or later.

## Compatibility

- Mind maps saved by Enhancing Mindmap open in Mapdown unchanged: both use the `mindmap-plugin: basic` frontmatter.
- Mapdown was previously called MindMark. Maps made with MindMark open unchanged.
- Upgrading from Mapdown 0.3: your settings carry over. Save every open map before you upgrade, because unsaved recovery drafts from 0.3 are not read.

## Development

```bash
npm ci
npm run build
```

The build produces `main.js`; release files are `manifest.json`, `main.js` and `styles.css`.

## Acknowledgements

The idea of editing Markdown notes as mind maps in Obsidian was inspired by [Enhancing Mindmap](https://github.com/markmindckm/obsidian-enhancing-mindmap). Thanks to its author, Mark, for showing how well the two fit together.

## License

MIT. See [LICENSE.md](LICENSE.md).
