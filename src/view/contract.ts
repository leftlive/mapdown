// Interfaces between the renderer (src/view/renderer.ts and friends) and the
// controller (src/view/MapView.ts, commands, saving). Also the DOM contract
// the e2e tests rely on. Change only together with every user.

import type { LayoutResult } from '../core/layout.ts';
import type { PresentFrame, PresentLook } from '../core/presentation.ts';
import type { TaskCount } from '../core/tasks.ts';
import type { BranchStyle } from '../settings.ts';
import type { LayoutDirection, MapNode, Point } from '../core/types.ts';
import type { Rect, Viewport } from './viewport.ts';

/** CSS classes and attributes. e2e tests select by these; keep them stable. */
export const DOM = {
	/** On the view's contentEl. */
	view: 'mapdown-view',
	/**
	 * Root of a map embedded in a note (spec 5.10), appended to Obsidian's `.internal-embed`; never carries `view`.
	 * Its buttons carry data-action fit, open-map.
	 */
	embed: 'mapdown-embed',
	/** On the embed's root while it is active (spec 5.10): the plain wheel pans it. */
	embedActive: 'is-active',
	/** The hint inside an embed telling to click it first; `is-shown` while it shows. */
	embedHint: 'mapdown-embed-hint',
	/** The first-use tip inside an embed (spec 5.10); `is-shown` while visible; holds a close button (`mapdown-embed-tip-close`). */
	embedTip: 'mapdown-embed-tip',
	/**
	 * On the map layer (`.mapdown-map`, in map views and embeds alike) for the branch colour style (spec 5.12):
	 * `branchBorder` or `branchTint`; neither for `line`. Set by the renderer from `RenderModel.branchStyle`.
	 */
	branchBorder: 'mapdown-branch-border',
	branchTint: 'mapdown-branch-tint',
	/** The pannable, zoomable layer (CSS transform). */
	canvas: 'mapdown-canvas',
	/** One per rendered node; carries `data-node-id`, role="treeitem", tabindex. */
	node: 'mapdown-node',
	nodeIdAttr: 'data-node-id',
	selected: 'is-selected',
	primary: 'is-primary',
	collapsed: 'is-collapsed',
	editing: 'is-editing',
	/** The contenteditable element while a node is being edited. */
	editor: 'mapdown-node-editor',
	/** The single SVG holding every edge path. */
	edges: 'mapdown-edges',
	/** An edge path inside a summary's subtree (spec 5.15): drawn in the neutral colour. */
	mutedEdge: 'is-muted-edge',
	/**
	 * The SVG behind the edges (spec 5.15) holding the frames and summary braces; no edge paths. Each frame is a
	 * `frame` rect with `data-node-id` of the framed node; each brace a `summaryBrace` path plus a wider, invisible
	 * `summaryBraceHit` path, both with `summaryAttr` holding the summary's node id (clicking the brace selects it).
	 */
	decor: 'mapdown-decor',
	frame: 'mapdown-frame',
	summaryBrace: 'mapdown-summary-brace',
	summaryBraceHit: 'mapdown-summary-brace-hit',
	summaryAttr: 'data-summary-id',
	/** On a summary node that holds (spec 5.15): drawn outside its brace, with no edge from its parent. */
	summaryNode: 'is-summary',
	/** A frame's label pill, in the canvas above the frame's top edge; `data-node-id` of the framed node. Double-click edits the label. */
	frameLabel: 'mapdown-frame-label',
	/** Toolbar; each button has `data-action` (undo, redo, zoom-in, zoom-out, fit, present, new-map, search, export, markers, layout-direction). */
	toolbar: 'mapdown-toolbar',
	actionAttr: 'data-action',
	/** The node menu (spec 5.2, one node selected), rendered inside the view; items carry data-action add-child, delete, focus, insert-image, markers, summary, frame. */
	nodeMenu: 'mapdown-node-menu',
	/**
	 * Desktop toolbar, shown on right-click (`is-contextual`) or with multiple selected nodes.
	 * Buttons use data-action; add-child, focus and insert-image apply to a single node.
	 * `summary` is disabled unless the selection is adjacent siblings (spec 5.15).
	 */
	multiBar: 'mapdown-multi-bar',
	/** Touch long-press menu for a multiple selection. */
	multiMenu: 'mapdown-multi-menu',
	/** On the map layer (`.mapdown-map`) while a box selection is being dragged. */
	boxSelecting: 'is-box-selecting',
	/** Collapse dot on an expanded node with children (shown on hover); the count pill is `.mapdown-node-badge`. */
	collapseToggle: 'mapdown-node-toggle',
	collapseBadge: 'mapdown-node-badge',
	/** Task checkbox (spec 5.9): the click target inside a task node's content; holds an `input[type=checkbox]` with `data-task`. */
	taskCheckbox: 'mapdown-task-checkbox',
	/**
	 * A map embedded in a node's text (`![[Map]]`, spec 5.10), drawn as a card inside the node's content;
	 * `data-map-link` holds what is written between the brackets. Clicking it opens the map.
	 */
	mapCard: 'mapdown-map-card',
	mapCardLink: 'data-map-link',
	/** "done/total" after the text of a node with task descendants; `is-complete` when all are done. */
	taskProgress: 'mapdown-task-progress',
	/** On a task node whose task is done. */
	taskDone: 'is-task-done',
	/**
	 * Node markers (spec 5.14): the run of emoji drawn before a node's text (after a task checkbox), inside
	 * the node's content; one `nodeMarker` per emoji with `markerAttr` holding it. Clicking one opens the palette.
	 */
	nodeMarkers: 'mapdown-node-markers',
	nodeMarker: 'mapdown-node-marker',
	markerAttr: 'data-marker',
	/**
	 * The marker palette (spec 5.14) inside the view: preset buttons carry `markerAttr` (and `is-active`,
	 * aria-pressed="true" while every target has that marker); the clear button carries data-action clear-markers.
	 */
	markerPalette: 'mapdown-marker-palette',
	/** Line decoration in the Markdown editor, shown briefly after a map selection (spec 5.6). */
	syncLine: 'mapdown-sync-line',
	/** Summary and frame tags in the Markdown views (spec 5.16): `noteTags` holds the pills, `noteTag` is one (a labelled frame, spec 5.16). */
	noteTags: 'mapdown-note-tags',
	noteTag: 'mapdown-note-tag',
	/** A heading's comment line in the live preview that shows only tags: tight line height. */
	noteLine: 'mapdown-note-line',
	/** A line or reading-view section with nothing to show (a heading's comment line, a block id alone): no height. */
	noteHidden: 'mapdown-note-hidden',
	/** On a Markdown view of a map note: its `mindmap-plugin` and `mindmark-state` property rows are hidden (spec 5.16 item 4). */
	propsHidden: 'mapdown-props-hidden',
	/** The line that replaces them: icon and text, click opens the map. */
	noteInfo: 'mapdown-note-info',
	/**
	 * Range lines in the Markdown views (spec 5.16 item 3). Live preview: `rangeLine` on each covered line (it
	 * becomes `position: relative`); the `rangeDraw` element inside the line's widget draws the lines from its
	 * inline style (core/noteRanges.ts rangeStyle). Reading view: on a covered `li`
	 * `rangeSummary` / `rangeFrame`, on a section of a heading or paragraph range `rangeBlockSummary` /
	 * `rangeBlockFrame`; `rangeFirst` / `rangeLast` mark where a range starts and ends (the curled ends).
	 */
	rangeLine: 'mapdown-range-line',
	/** Live preview: the zero-width widget at the start of a covered line, and its child that draws the lines. */
	rangeMarks: 'mapdown-range-marks',
	rangeDraw: 'mapdown-range-draw',
	rangeSummary: 'mapdown-range-summary',
	rangeFrame: 'mapdown-range-frame',
	rangeBlockSummary: 'mapdown-range-block-summary',
	rangeBlockFrame: 'mapdown-range-block-frame',
	rangeSummaryFirst: 'mapdown-range-summary-first',
	rangeSummaryLast: 'mapdown-range-summary-last',
	rangeFrameFirst: 'mapdown-range-frame-first',
	rangeFrameLast: 'mapdown-range-frame-last',
	/**
	 * Node toolbar of the touch UI (spec 4.2); buttons carry data-action: add-child, add-sibling, edit, delete, promote,
	 * demote, move-up, move-down, toggle-collapse, insert-image, toggle-task, markers, summary, frame, bold, highlight, quote, undo, redo. With two or more nodes selected
	 * these hide (except undo, redo) and the multi-selection buttons (5.11, class `is-multi`, data-action as on the bar) show.
	 */
	mobileToolbar: 'mapdown-mobile-toolbar',
	/** Overview of a map above 300 nodes (plan 3.4); clicking it moves the view. */
	minimap: 'mapdown-minimap',
	/** The rectangle inside the minimap that marks the visible area. */
	minimapView: 'mapdown-minimap-view',
	/** Search bar (spec 5.4) on the view; buttons carry data-action search-prev, search-next, search-close. */
	search: 'mapdown-search',
	searchInput: 'mapdown-search-input',
	/** "current / total". */
	searchCount: 'mapdown-search-count',
	/** On nodes matching the search, and on the current match. */
	searchMatch: 'is-search-match',
	searchCurrent: 'is-search-current',
	/** On the view's contentEl while focus mode (spec 5.3) is on. */
	focusMode: 'is-focus-mode',
	/** On the focus node. */
	focusRoot: 'is-focus-root',
	/**
	 * On the view's contentEl while presenting (spec 5.13). The toolbar, minimap, search bar, node
	 * toolbar, multi-selection bar, grid dots and selection ring hide; collapse dots and badges stay.
	 */
	presenting: 'is-presenting',
	/** On node elements and edge paths (an edge as its child node) outside the current node's neighbourhood: faded to 15%. */
	presentDim: 'is-present-dim',
	/** Ring on the current node, and on a clicked leaf shown from its parent's step. */
	presentCurrent: 'is-present-current',
	presentLeaf: 'is-present-leaf',
	/**
	 * Progress bar at the bottom while presenting: buttons with data-action present-prev, present-next
	 * (disabled at the ends) and present-overview (`is-active` on the overview), the "3 / 12" or
	 * "Overview" text `presentCount`, the track's filled part `presentFill`, and the level select `presentLevel`
	 * (values all, 1, 2, 3).
	 */
	presentBar: 'mapdown-present-bar',
	presentCount: 'mapdown-present-count',
	presentFill: 'mapdown-present-fill',
	presentLevel: 'mapdown-present-level',
	/**
	 * Breadcrumb at the top while presenting: segments `presentCrumb` with `data-id` (the last one the
	 * current node, or the ringed leaf), "…" `presentCrumbMore`; on the overview a hint text instead.
	 */
	presentCrumbs: 'mapdown-present-crumbs',
	presentCrumb: 'mapdown-present-crumb',
	presentCrumbMore: 'mapdown-present-crumb-more',
	/** Top right while presenting: the "Esc to exit" hint (desktop), or a button with data-action present-exit (phones, tablets). */
	presentHint: 'mapdown-present-hint',
	/** The Mapdown button in a Markdown view's header (spec 5.5). */
	headerAction: 'mapdown-header-action',
	splitAction: 'mapdown-split-action',
	/** Dialog for opening a plain note as a map (spec 6.2); buttons carry data-action convert, save-as-new, cancel. */
	convertModal: 'mapdown-convert-modal',
	/** The "Boundary label" prompt (spec 5.15) and its text input; Enter or the `mod-cta` button confirms. */
	labelPrompt: 'mapdown-label-prompt',
	labelPromptInput: 'mapdown-label-prompt-input',
	/** Image picker (spec 5.8) on the modal; each item has this class and `data-action="choose-device"` or `data-path` (vault path). */
	imagePicker: 'mapdown-image-picker',
	imagePickerItem: 'mapdown-image-pick',
	/** Map picker of "Insert mind map…" (spec 5.10) on the modal; each item has this class and `data-action="new-map"` or `data-path` (vault path). */
	mapPicker: 'mapdown-map-picker',
	mapPickerItem: 'mapdown-map-pick',
} as const;

/** Everything the renderer needs to draw one frame. */
export interface RenderModel {
	root: MapNode;
	/** Ids of nodes whose children are hidden (collapsed and not temporarily expanded). */
	hidden: ReadonlySet<string>;
	/** When set, only this subtree is shown (focus mode). */
	focusId: string | null;
	selection: readonly string[];
	primary: string | null;
	direction: LayoutDirection;
	palette: readonly string[];
	fontSize: number;
	/** Every level at `fontSize` instead of scaled by level. */
	uniformFontSize: boolean;
	nodeMaxWidth: number;
	nodeGlowSize: number;
	/** Branch colour style (spec 5.12); absent means `line`. Switching it only changes classes, no layout. */
	branchStyle?: BranchStyle;
	/** Placeholder text for empty nodes (never written to the file). */
	placeholder: string;
	/** Search highlight (spec 5.4): matching ids and the current match. */
	searchMatches?: ReadonlySet<string>;
	searchCurrent?: string | null;
	/** Task progress by node id (spec 5.9); absent when `showTaskProgress` is off. */
	taskProgress?: ReadonlyMap<string, TaskCount>;
	/**
	 * Embedded map (spec 5.10): nothing changes the note. Task checkboxes show but do not toggle, there are
	 * no collapse dots, drags pan, a plain wheel and one finger are left to the page, no context menu, no
	 * tab stop, and the first view fits the drawing (never above 100%) instead of centring the root.
	 */
	readOnly?: boolean;
	/**
	 * Map embeds in node texts drawn as cards (spec 5.10): card label by what is written between the
	 * brackets of `![[…]]`. Embeds missing here (images, notes, missing files) render as before.
	 */
	mapCards?: ReadonlyMap<string, string>;
}

export interface Modifiers {
	mod: boolean;
	shift: boolean;
	alt: boolean;
	ctrl: boolean;
}

export type DropPlace = 'before' | 'after' | 'child';

/** Semantic input the renderer reports; the controller decides what it means. */
export interface RenderEvents {
	nodeClick(id: string, mods: Modifiers): void;
	nodeDoubleClick(id: string): void;
	backgroundClick(): void;
	/** Box selection finished (mouse drag on background, or long-press drag on touch). */
	boxSelect(ids: string[], additive: boolean): void;
	/** A node drag ended over a target. `copy` when Ctrl was held. */
	drop(ids: string[], targetId: string, place: DropPlace, copy: boolean): void;
	/** Right click or long press on a node. */
	contextMenu(id: string, at: Point): void;
	/** The text of the node being edited changed (every input event). */
	editInput(id: string, text: string): void;
	/** A link inside a node was clicked. */
	linkClick(href: string, evt: MouseEvent): void;
	/** Image files were pasted into the node editor without text (spec 5.8). */
	pasteFiles?(id: string, files: File[]): void;
	/** The pointer entered an internal link inside a node (for the page preview). */
	linkHover?(href: string, el: HTMLElement, evt: MouseEvent): void;
	/** The collapse dot or the hidden-count pill of a node was clicked: toggle that node. */
	toggleCollapse?(id: string): void;
	/** The task checkbox of a node was clicked or tapped (never in a read-only model): toggle that task. */
	taskToggle?(id: string): void;
	/** A marker of a node was clicked or tapped without Mod or Shift (never in a read-only model): select it and open the palette (spec 5.14). */
	markerClick?(id: string): void;
	/** The label pill of a frame was double-clicked (never in a read-only model or while presenting): edit that frame's label (spec 5.15). */
	frameLabelDoubleClick?(id: string): void;
	/** A map card was clicked (spec 5.10, also in read-only maps): open that map. `link` is the text inside `![[…]]`. */
	cardClick?(link: string, evt: MouseEvent): void;
	/** Viewport changed (pan/zoom), e.g. to update toolbar state. */
	viewportChange(): void;
	/** Nodes were laid out again (also after sizes settled on a later frame). */
	layoutChange?(): void;
	/** Presenting (spec 5.13): a one-finger horizontal swipe; left is the next step. */
	swipe?(dir: 'next' | 'prev'): void;
	/** Presenting (spec 5.13): a click or tap on a node, faded ones, links, cards and checkboxes included. */
	presentClick?(id: string): void;
}

/** What the presentation camera frames (spec 5.13): node ids (all laid-out nodes when null) and the zoom limits. */
export type PresentCamera = PresentFrame;

/** Services the renderer gets from Obsidian through the controller. */
export interface RenderHost {
	/** Render Markdown into `el` (wraps MarkdownRenderer.render with the right component and source path). */
	renderMarkdown(text: string, el: HTMLElement): Promise<void>;
	/** True if the user asked the OS to reduce motion. */
	reducedMotion(): boolean;
}

export interface EditorHandle {
	readonly element: HTMLElement;
	getText(): string;
	/** Selected range inside the text, in characters. */
	getSelection(): { from: number; to: number };
	insertText(text: string): void;
	/** Replace the whole text and put the caret at `caret` (character offset). Fires the same editInput as typing. */
	setText(text: string, caret: number): void;
	/** Wrap the selection with `marker` (e.g. `**`), or unwrap if already wrapped. */
	toggleWrap(marker: string): void;
	/** True while an IME composition is in progress; map keys must not fire then. */
	isComposing(): boolean;
}

export interface MapRenderer {
	/** Draw the model. Only changed nodes are re-rendered and re-measured. `anchorId` stays fixed on screen. */
	update(model: RenderModel, opts?: { anchorId?: string | null; animate?: boolean }): void;
	/** The DOM element of a rendered node (null when virtualized away or hidden). */
	nodeElement(id: string): HTMLElement | null;
	/** Ids of nodes currently rendered as DOM (for tests and virtualization checks). */
	renderedIds(): string[];
	/** The last layout (read-only; the export draws from it). Null before the first render. */
	layoutSnapshot(): LayoutResult | null;
	/**
	 * What the last layout used besides the node sizes (focus mode lays out on its branch's side, in its
	 * colour) and the node max width; the export lays out again with these (spec 2.3). Null before the first render.
	 */
	layoutParams(): { direction: LayoutDirection; palette: readonly string[]; nodeMaxWidth: number } | null;
	scrollIntoView(id: string): void;
	/**
	 * The part of the map not covered by floating UI (spec 5.1, available area), in map pixels. Appends
	 * the measured rectangles to `covers` when provided. Call it for one-off placements, not every frame.
	 */
	usableArea(covers?: Rect[]): Rect;
	/** Current pan and zoom (a copy). */
	readonly viewport: Viewport;
	/** Put back a viewport read from `viewport` (leaving focus mode, spec 5.3). */
	restoreViewport(vp: Viewport): void;
	/** Show the focused subtree on entering focus mode (spec 5.3); no-op before the first layout. */
	fitFocus(): void;
	/** Centre a node; `leaveFit` goes back to 100% when the map still shows its first fit (`fitOnOpen`). */
	centerOn(id: string | null, leaveFit?: boolean): void;
	/** Put the world point `p` in the middle of the view (minimap jump). */
	centerOnPoint(p: Point): void;
	zoomBy(factor: number, at?: Point): void;
	fit(maxZoom?: number): void;
	/**
	 * First view of a note just opened: the whole map fitted (never above 100%). Waits for a size when
	 * the view is hidden, and fits again while late content changes the layout, until the view or model changes.
	 */
	fitOnOpen(): void;
	/**
	 * Presentation mode (spec 5.13): the look around the current node, null to end it. Only classes
	 * change (no new nodes; nodes drawn later get them too). While set, selection and search highlights
	 * are not drawn; a click or tap on a node is `presentClick` (nothing selects, edits, drags, opens a
	 * link or card or ticks a task); collapse dots and badges still `toggleCollapse`; a drag pans, a
	 * one-finger touch swipe is `swipe`. Ending it puts pan and zoom back as they were when it began
	 * (kept centred if the view size changed meanwhile or changes later, e.g. leaving full screen).
	 * Call `update` after ending it to draw the selection again.
	 */
	setPresentation(look: PresentLook | null): void;
	/**
	 * Point the presentation camera at `camera.camera` (the whole map when null) inside the usable area with the "fit" margin: a
	 * 400 ms ease-in-out flight when `animate` (none with reduced motion), cutting short a flight
	 * in progress. Re-aimed without animation when the view resizes, until `setPresentation(null)`.
	 */
	presentCamera(camera: PresentCamera, animate: boolean): void;
	/** Read-only maps only: true lets the plain wheel pan the map (an active embed, spec 5.10) instead of scrolling the page. */
	wheelPan: boolean;
	readonly zoom: number;
	/** Turn a node into an inline editor; caret at end, or all text selected. */
	startEditing(id: string, text: string, caret: 'end' | 'all'): EditorHandle;
	stopEditing(): void;
	/** Move keyboard focus to the node element (for focus ring and screen readers). */
	focusNode(id: string): void;
	destroy(): void;
}

export type CreateRenderer = (container: HTMLElement, host: RenderHost, events: RenderEvents) => MapRenderer;
