// The map renderer: draws a RenderModel as absolutely positioned node
// elements plus one SVG of edges inside a CSS-transformed canvas, and turns
// pointer input into RenderEvents (development plan 3.4, 3.5; behaviour
// spec 4). DOM is keyed by MapNode.id; an update only rewrites what changed.
//
// Frame order: write node contents, read every needed size in one pass,
// lay out, then write positions. Maps with more than VIRTUALIZE_THRESHOLD
// visible nodes only get DOM near the viewport; the rest use estimates.

import { Platform, setIcon } from "obsidian";
import type { LayoutDirection, MapNode, Point, Size } from "../core/types.ts";
import { taskOf } from "../core/tasks.ts";
import { presetOf, splitMarkers } from "../core/markers.ts";
import { t } from "../i18n.ts";
import { CARD_MARK, CARD_MARKS, cardSlots, type CardSlot } from "../core/mapCard.ts";
import { FRAME_RADIUS, bracePath, branchLook, createLayouter, edgePath, type FrameBox, type LayoutInput, type LayoutResult, type NodePlacement, type SummaryBrace } from "../core/layout.ts";
import type { PresentLook } from "../core/presentation.ts";
import {
	DOM,
	type CreateRenderer,
	type PresentCamera,
	type DropPlace,
	type EditorHandle,
	type MapRenderer,
	type Modifiers,
	type RenderEvents,
	type RenderHost,
	type RenderModel,
} from "./contract.ts";
import { detachedEl, isElement, isNode } from "./domSafe.ts";
import { insertAt, toggleWrap as toggleWrapText, type TextSel } from "./editText.ts";
import {
	MEASURE_SENTINEL,
	MeasureGate,
	SizeCache,
	boxSize,
	decorKey,
	decorWidths,
	domSize,
	estimateSize,
	fontFor,
	isPlainText,
	labelFont,
	labelSize,
	markdownSource,
	markerFont,
	progressFont,
	sizeKey,
	withCardMarks,
	type NodeDecor,
	type NodeFont,
} from "./measure.ts";
import { Minimap, shouldShowMinimap } from "./minimap.ts";
import { edgeScroll } from "./autoScroll.ts";
import { connectorEnds, isPhantom, phantomId, previewInput, realId, type PreviewSpec } from "./dragPreview.ts";
import { GestureRecognizer, wheelAction, type BoxRect, type GestureSink, type PointerInput, type Target } from "./pointer.ts";
import {
	anchorPoint,
	anchorShift,
	centerOnRect,
	topOnRect,
	clampZoom,
	focusViewport,
	fitBounds,
	flightViewport,
	presentViewport,
	revealRect,
	uncoveredArea,
	toWorld,
	visibleRect,
	zoomAt,
	type Rect,
	type Viewport,
} from "./viewport.ts";
import {
	REFRESH_MARGIN,
	VIRTUALIZE_THRESHOLD,
	WINDOW_MARGIN,
	MAX_DOM_NODES,
	boxHits,
	capWindow,
	dropPlace,
	edgeInWindow,
	hitTest,
	needsWindowRefresh,
	pickAnchor,
	selectWindow,
} from "./virtualize.ts";
import { isImageFile } from "../nodeImage.ts";

/** Keep in sync with the transition duration in styles.css. */
const ANIMATION_MS = 200;
const REVEAL_PAD = 40;
const FIT_PAD = 40;
/** Focus mode never zooms out further than this to show the subtree (spec 5.3). */
const FOCUS_MIN_ZOOM = 0.5;
/** Floating UI over the map; "show on screen" moves use only the area they leave free (spec 5.1, 5.13). */
const COVERING_UI = [DOM.toolbar, DOM.mobileToolbar, DOM.minimap, DOM.presentBar, DOM.presentCrumbs];
/** Camera flight between presentation steps (spec 5.13). */
const PRESENT_FLIGHT_MS = 400;
const EDGE_PAD = 20;

const CLS = {
	map: "mapdown-map",
	content: "mapdown-node-content",
	badge: "mapdown-node-badge",
	toggle: "mapdown-node-toggle",
	taskText: "mapdown-task-text",
	taskDecor: "has-task-decor",
	taskInput: "task-list-item-checkbox",
	complete: "is-complete",
	root: "is-root",
	level1: "is-level-1",
	level2: "is-level-2",
	deep: "is-level-deep",
	empty: "is-empty",
	rich: "is-rich",
	cardIcon: "mapdown-map-card-icon",
	cardName: "mapdown-map-card-name",
	cardArrow: "mapdown-map-card-arrow",
	left: "is-left",
	down: "is-down",
	entering: "is-entering",
	animating: "is-animating",
	dragging: "is-dragging",
	box: "mapdown-box-select",
	drop: "mapdown-drop-indicator",
	ghost: "mapdown-drag-ghost",
	ghostCard: "mapdown-drag-ghost-card",
	ghostCount: "mapdown-drag-ghost-count",
	connector: "mapdown-drag-connector",
	dragSource: "is-drag-source",
	dropParent: "is-drop-parent",
	dropEdge: "is-drop-edge",
	nodeDragging: "is-node-dragging",
	dropPreview: "has-drop-preview",
	rootEdge: "is-root-edge",
	panning: "is-panning",
} as const;

/** One visible node in the current model. */
interface Item {
	node: MapNode;
	depth: number;
	parent: string | null;
	plain: boolean;
	font: NodeFont;
	/** Size-cache key: content, decor, font and max width. */
	key: string;
	/** Text drawn in the node: a task without its marker, the placeholder for an empty node. */
	shown: string;
	/** Map cards in the text (spec 5.10), in order; null when there are none. */
	cards: CardSlot[] | null;
	/** `shown` with each card replaced by its mark (core/mapCard.ts); `shown` when there are no cards. */
	drawn: string;
	/** Checkbox and progress label beside the text (spec 5.9); null for a node with neither. */
	decor: NodeDecor | null;
	/** The task's bracket character; null when the node is no task. */
	taskChar: string | null;
	/** Markers drawn before the text (spec 5.14); null when there are none. */
	markers: string[] | null;
	/** What the decor looks like (done or open, all done, read-only); a change rewrites it, not the size. */
	decorSig: string;
	/** Every task below is done (the label takes the "complete" colour). */
	complete: boolean;
	/** Has children that are hidden. */
	collapsed: boolean;
	/** Visible children, in order. */
	kids: string[];
}

/** DOM of one rendered node and what was last written to it. */
interface NodeView {
	id: string;
	el: HTMLElement;
	content: HTMLElement;
	/** Where the text goes: the content itself, or a span beside the checkbox and progress label. */
	text: HTMLElement;
	/** The checkbox's click target and the theme-styled input inside it. */
	check: HTMLElement | null;
	checkInput: HTMLInputElement | null;
	/** The run of markers before the text (spec 5.14) and what it shows. */
	markers: HTMLElement | null;
	markersKey: string;
	progress: HTMLElement | null;
	/** Text currently written into `text`; null forces a rewrite. */
	textKey: string | null;
	decorSig: string | null;
	badge: HTMLElement | null;
	/** Collapse dot on the outer side (expanded nodes with children). */
	toggle: HTMLElement | null;
	/** Content key currently shown; null forces a rewrite. */
	key: string | null;
	rich: boolean;
	/** Rendered Markdown (or plain text) is in place and can be measured. */
	ready: boolean;
	token: number;
	x: number;
	y: number;
	w: number;
	h: number;
	fontPx: number;
	color: string;
	selected: boolean;
	primary: boolean;
	collapsed: boolean;
	count: number;
	level: number;
	side: string;
	expanded: string;
	tab: number;
}

interface PathView {
	el: SVGPathElement;
	d: string;
	color: string;
	fromRoot: boolean;
	/** Dashed edge from the drop parent to a placeholder. */
	drop: boolean;
	/** Inside a summary's subtree (spec 5.15). */
	muted: boolean;
}

/** A frame's rect and label pill (spec 5.15), keyed by the framed node. */
interface FrameView {
	rect: SVGRectElement;
	label: HTMLElement | null;
	key: string;
	labelKey: string;
}

/** A summary's brace: the drawn path and the wider hit path, keyed by the summary. */
interface BraceView {
	path: SVGPathElement;
	hit: SVGPathElement;
	d: string;
}

/** Border and edge colour inside a summary's subtree (spec 5.15). */
const MUTED_COLOR = "var(--text-muted)";

interface EditState {
	id: string;
	el: HTMLElement;
	abort: AbortController;
	composing: boolean;
	size: Size | null;
}

interface DragState {
	ids: string[];
	/** The node under the pointer at drag start; the ghost and the placeholder show it. */
	grabbed: string;
	/** Dragged nodes and their descendants: never drop targets, kept in place (faded) while dragging. */
	exclude: Set<string>;
	/** Layout at drag start. Hit-testing uses it, so the preview making room never moves the target. */
	frozen: LayoutResult;
	/** Grab point relative to the grabbed node's top-left corner, world units. */
	grab: Point;
	ghost: HTMLElement;
	/** The placeholder box (is-before / is-after / is-child, or is-hidden). */
	indicator: HTMLElement;
	connector: SVGSVGElement;
	line: SVGLineElement;
	target: { id: string; place: DropPlace } | null;
	copy: boolean;
	/** Drop the preview layout was made for ("" while there is none); re-laid out only when it changes. */
	key: string;
	preview: PreviewSpec | null;
	/** Highlighted parent of the placeholder. */
	parentId: string | null;
}

/** The moved node flies from the ghost to its new place in the next update (spec 4.1). */
interface DropFlight {
	id: string;
	/** World top-left of the ghost card at release. */
	from: Point;
}

interface RenderOpts {
	anchorId: string | null;
	/** Anchor position before the change (world); defaults to its last placement. */
	anchorBefore?: NodePlacement | null;
	animate: boolean;
}

export const createRenderer: CreateRenderer = (container, host, events) => new Renderer(container, host, events);

class Renderer implements MapRenderer {
	private readonly host: RenderHost;
	private readonly events: RenderEvents;
	private readonly container: HTMLElement;
	// Read on use: the leaf can move to a popout window after the renderer is built.
	private get doc(): Document {
		return this.container.ownerDocument;
	}
	private get win(): Window & { ResizeObserver: typeof ResizeObserver } {
		return this.doc.defaultView ?? window;
	}
	private readonly minimap: Minimap;
	private minimapSig = "";
	private readonly rootEl: HTMLElement;
	private readonly canvas: HTMLElement;
	private readonly svg: SVGSVGElement;
	private readonly abort = new AbortController();
	private readonly resizeObserver: ResizeObserver;
	private readonly richObserver: ResizeObserver;
	private readonly gestures: GestureRecognizer;
	private readonly layouter = createLayouter();
	private readonly sizes = new SizeCache();
	private readonly gate: MeasureGate;
	/** Frame of the poll that waits for styles.css (only while a read was skipped for it). */
	private cssPoll: number | null = null;
	private readonly cssD: boolean;
	private readonly timers = new Set<number>();

	private model: RenderModel | null = null;
	private items = new Map<string, Item>();
	private order: string[] = [];
	private layoutRoot: string | null = null;
	/** Depth in the whole tree of the root of what is drawn (focus mode); fonts follow the real depth. */
	private baseDepth = 0;
	/** Pointer that went down on a collapse handle; the click that follows toggles. */
	private toggleDown: number | null = null;
	/** Pointer that went down on a task checkbox; its click toggles the task. */
	private taskDown: number | null = null;
	/** Pointer that went down on a node's marker (spec 5.14); a click (not a drag) opens the palette. */
	private markerDown: number | null = null;
	/** Pointer that went down on a frame's label pill (spec 5.15); a double click there edits the label. */
	private labelDown: number | null = null;
	/** A map card was pressed (spec 5.10); its click opens the map. */
	private cardDown: number | null = null;
	/** Focus mode on a non-root node: the side and colour its branch has in the whole map. */
	private focusLook: { side: "left" | "right" | "down"; color: string } | null = null;
	private lay: LayoutResult | null = null;
	private colors = new Map<string, string>();
	private views = new Map<string, NodeView>();
	private paths = new Map<string, PathView>();
	private frameViews = new Map<string, FrameView>();
	private braceViews = new Map<string, BraceView>();
	/** SVG behind the edges holding frames and braces (spec 5.15). */
	private readonly decor: SVGSVGElement;
	private readonly frameGroup: SVGGElement;
	private readonly braceGroup: SVGGElement;
	private vp: Viewport = { x: 0, y: 0, scale: 1 };
	private width = 0;
	private height = 0;
	private covered: Rect | null = null;
	/** Zoom of the last window when it was capped at MAX_DOM_NODES; null when not capped. */
	private cappedScale: number | null = null;
	private virtual = false;
	private edit: EditState | null = null;
	/** Node being edited; set before the editor exists so the node stays pinned. */
	private editId: string | null = null;
	private drag: DragState | null = null;
	/** Last pointer position of a node drag, and the auto-scroll frame. */
	private dragAt: Point | null = null;
	private dragFrame: number | null = null;
	private dropFlight: DropFlight | null = null;
	private box: HTMLElement | null = null;
	private gestureRect: DOMRect | null = null;
	private lastEvent: PointerEvent | null = null;
	private linkDown: { pointerId: number; href: string } | null = null;
	private settleIds = new Set<string>();
	private frame: number | null = null;
	private windowCheck = false;
	private animTimer: number | null = null;
	private centered = false;
	private userMoved = false;
	/** A note opened with `fitOnOpen` and nothing has moved the view since. */
	private keepFitted = false;
	private destroyed = false;
	private measureCtx: CanvasRenderingContext2D | null = null;
	private measureFont = "";
	private fontFamily = "";
	private svgBox = "";
	/** Presentation mode (spec 5.13): the current step's look and camera, and the camera flight in progress. */
	private present: PresentLook | null = null;
	private presentCam: PresentCamera | null = null;
	private flight: number | null = null;
	/** Pan and zoom when presenting began, with the view size then; put back when it ends. */
	private presentRestore: { vp: Viewport; width: number; height: number } | null = null;

	constructor(container: HTMLElement, host: RenderHost, events: RenderEvents) {
		this.host = host;
		this.events = events;
		this.container = container;
		this.minimap = new Minimap(container, (p) => this.centerOnPoint(p));
		this.cssD = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("d", 'path("M 0 0")');

		this.rootEl = container.createDiv({ cls: CLS.map });
		this.rootEl.setAttr("role", "tree");
		this.rootEl.setAttr("aria-multiselectable", "true");
		this.canvas = this.rootEl.createDiv({ cls: DOM.canvas });
		this.decor = this.canvas.createSvg("svg", { cls: DOM.decor });
		this.decor.setAttr("aria-hidden", "true");
		this.frameGroup = this.decor.createSvg("g");
		this.braceGroup = this.decor.createSvg("g");
		this.svg = this.canvas.createSvg("svg", { cls: DOM.edges });
		this.svg.setAttr("aria-hidden", "true");
		this.gate = new MeasureGate(
			() => this.probeCss(),
			() => this.rootEl.offsetWidth > 0 && this.rootEl.offsetHeight > 0,
		);

		const isMac = Platform.isMacOS;
		const sink = this.gestureSink();
		this.gestures = new GestureRecognizer(
			sink,
			{
				setTimeout: (fn, ms) => this.setTimer(fn, ms),
				clearTimeout: (h) => this.clearTimer(h),
			},
			() => this.win.performance.now(),
			isMac,
		);

		const opts = { signal: this.abort.signal };
		const el = this.rootEl;
		el.addEventListener("pointerdown", (e) => this.onPointerDown(e), opts);
		el.addEventListener("pointermove", (e) => this.onPointer(e, "move"), opts);
		el.addEventListener("pointerup", (e) => this.onPointer(e, "up"), opts);
		el.addEventListener("pointercancel", (e) => this.onPointer(e, "cancel"), opts);
		// only a capture taken away from the map itself ends a gesture; the implicit
		// touch capture moving from a node to the map must not
		el.addEventListener("lostpointercapture", (e) => {
			if (e.target === el) this.onPointer(e, "cancel");
		}, opts);
		this.win.addEventListener("blur", () => this.gestures.abort(), opts);
		el.addEventListener("wheel", (e) => this.onWheel(e), { signal: this.abort.signal, passive: false });
		// read-only: one finger scrolls the page (touch-action), two fingers are ours
		el.addEventListener("touchmove", (e) => {
			if (this.model?.readOnly && e.touches.length > 1) e.preventDefault();
		}, { signal: this.abort.signal, passive: false });
		el.addEventListener("contextmenu", (e) => this.onContextMenu(e), opts);
		el.addEventListener("click", (e) => this.onNativeClick(e), opts);
		el.addEventListener("mouseover", (e) => this.onLinkHover(e), opts);
		el.addEventListener("auxclick", (e) => this.onNativeClick(e), opts);
		el.addEventListener("dragstart", (e) => {
			if (!this.inEditor(e.target)) e.preventDefault();
		}, opts);
		// the map never scrolls natively; a focus() or caret move must not shift it
		el.addEventListener("scroll", () => {
			el.scrollTop = 0;
			el.scrollLeft = 0;
		}, opts);

		this.resizeObserver = new this.win.ResizeObserver((entries) => {
			const oldW = this.width;
			const oldH = this.height;
			for (const entry of entries) {
				this.width = entry.contentRect.width;
				this.height = entry.contentRect.height;
			}
			if (!this.centered && !this.userMoved && this.width > 0 && this.lay) this.place();
			// presenting: the current step is framed again in the new size (spec 5.13)
			else if (this.presentCam && this.width > 0 && this.height > 0) this.aimPresentation(false);
			else if (this.keepFitted) this.refit();
			else if (oldW > 0 && oldH > 0 && this.width > 0 && this.height > 0) {
				// Keep the point at the middle of the view in the middle when the pane resizes (split, sidebar).
				const dx = (this.width - oldW) / 2;
				const dy = (this.height - oldH) / 2;
				if (dx !== 0 || dy !== 0) this.setViewport({ x: this.vp.x + dx, y: this.vp.y + dy, scale: this.vp.scale });
			}
			this.events.layoutChange?.();
			// a map laid out while hidden kept its estimates; measure them now that it shows
			if (this.gate.retry()) this.remeasure();
			this.scheduleWindowCheck();
		});
		this.resizeObserver.observe(el);
		this.richObserver = new this.win.ResizeObserver((entries) => {
			for (const entry of entries) {
				const id = entry.target.parentElement?.getAttribute(DOM.nodeIdAttr);
				if (id) this.settleIds.add(id);
			}
			this.scheduleFrame();
		});
		this.width = el.clientWidth;
		this.height = el.clientHeight;
		this.fontFamily = this.win.getComputedStyle(el).fontFamily;
	}

	// ---- public API ---------------------------------------------------------

	get zoom(): number {
		return this.vp.scale;
	}

	update(model: RenderModel, opts?: { anchorId?: string | null; animate?: boolean }): void {
		if (this.destroyed) return;
		// a map opened while hidden still waits for its first fit
		const waiting = this.keepFitted && !this.centered;
		this.keepFitted = false;
		const anchorId = opts?.anchorId ?? null;
		const anchorBefore = anchorId ? this.lay?.nodes.get(anchorId) ?? null : null;
		const settingsChanged =
			this.model === null ||
			this.model.nodeMaxWidth !== model.nodeMaxWidth ||
			this.model.nodeGlowSize !== model.nodeGlowSize;
		this.model = model;
		this.gestures.readOnly = model.readOnly === true;
		const flight = this.dropFlight;
		this.dropFlight = null;
		if (flight) this.startFlight(flight);
		if (settingsChanged) {
			// each level subtracts its own padding from this (styles.css)
			this.rootEl.style.setProperty("--mapdown-node-max-width", `${model.nodeMaxWidth}px`);
			this.rootEl.style.setProperty("--mapdown-glow-size", `${model.nodeGlowSize}px`);
		}
		this.rootEl.toggleClass(DOM.branchBorder, model.branchStyle === "border");
		this.rootEl.toggleClass(DOM.branchTint, model.branchStyle === "tint");
		this.buildItems(model);
		if (this.edit && !this.items.has(this.edit.id)) this.stopEditing();
		this.render({ anchorId, anchorBefore, animate: (opts?.animate ?? false) || flight !== null });
		this.keepFitted = waiting;
		if (!this.centered && !this.userMoved && this.width > 0) this.place();
	}

	/** First view: the root centred, or for a read-only map (embed, spec 5.10) the whole drawing fitted, never above 100%. */
	private place(): void {
		if (this.keepFitted) {
			this.refit();
		} else if (!this.model?.readOnly) {
			this.centerOn(null);
		} else if (this.lay) {
			this.fit();
			this.centered = true;
		}
	}

	nodeElement(id: string): HTMLElement | null {
		return this.views.get(id)?.el ?? null;
	}

	layoutSnapshot(): LayoutResult | null {
		return this.lay;
	}

	layoutParams(): { direction: LayoutDirection; palette: readonly string[]; nodeMaxWidth: number } | null {
		const model = this.model;
		if (!model) return null;
		const look = this.focusLook;
		return { direction: look ? look.side : model.direction, palette: look ? [look.color] : model.palette, nodeMaxWidth: model.nodeMaxWidth };
	}

	renderedIds(): string[] {
		return [...this.views.keys()];
	}

	scrollIntoView(id: string): void {
		const p = this.lay?.nodes.get(id);
		if (!p) return;
		const next = revealRect(this.vp, p, this.area(), REVEAL_PAD);
		if (next !== this.vp) this.setViewport(next);
		this.refreshWindowNow();
	}

	usableArea(covers?: Rect[]): Rect {
		return this.area(covers);
	}

	get viewport(): Viewport {
		return { ...this.vp };
	}

	restoreViewport(vp: Viewport): void {
		this.setViewport({ x: vp.x, y: vp.y, scale: clampZoom(vp.scale) });
		this.refreshWindowNow();
	}

	fitFocus(): void {
		const lay = this.lay;
		const focus = this.layoutRoot ? lay?.nodes.get(this.layoutRoot) : undefined;
		if (!lay || !focus || this.width <= 0 || this.height <= 0) return;
		this.centered = true;
		const side = this.focusLook?.side ?? (this.model?.direction === "down" ? "down" : "root");
		this.setViewport(focusViewport(this.vp, lay.bounds, focus, side, this.area(), FIT_PAD, FOCUS_MIN_ZOOM));
		this.refreshWindowNow();
	}

	centerOn(id: string | null, leaveFit = false): void {
		const lay = this.lay;
		if (!lay) return;
		const p = lay.nodes.get(id ?? this.layoutRoot ?? "") ?? (this.layoutRoot ? lay.nodes.get(this.layoutRoot) : undefined);
		if (!p) return;
		if (this.width > 0) this.centered = true;
		const area = this.area();
		const from = leaveFit && this.keepFitted ? { ...this.vp, scale: 1 } : this.vp;
		const isRoot = !!this.model && (id ?? this.model.root.id) === this.model.root.id && this.layoutRoot === this.model.root.id;
		// Downward layout (spec 9.1): the root goes to the top so the subtree has room below it.
		const top = isRoot && this.model?.direction === "down";
		this.setViewport(top ? topOnRect(from, p, area, Math.max(area.height * 0.1, FIT_PAD)) : centerOnRect(from, p, area));
		this.refreshWindowNow();
	}

	centerOnPoint(p: Point): void {
		if (!this.lay) return;
		this.userMoved = true;
		this.setViewport(centerOnRect(this.vp, { x: p.x, y: p.y, width: 0, height: 0 }, this.area()));
		this.refreshWindowNow();
	}

	zoomBy(factor: number, at?: Point): void {
		this.stopFlight();
		this.userMoved = true;
		this.setViewport(zoomAt(this.vp, factor, at ?? { x: this.width / 2, y: this.height / 2 }));
	}

	fit(maxZoom = 1): void {
		if (!this.lay) return;
		this.userMoved = true;
		this.setViewport(fitBounds(this.lay.bounds, this.area(), FIT_PAD, maxZoom));
		this.refreshWindowNow();
	}

	fitOnOpen(): void {
		this.keepFitted = true;
		this.centered = false;
		this.userMoved = false;
		this.refit();
	}

	/** Fit again after a resize or a late measurement, while `keepFitted` holds. */
	private refit(): void {
		if (!this.lay || this.present || this.width <= 0 || this.height <= 0) return;
		this.centered = true;
		this.setViewport(fitBounds(this.lay.bounds, this.area(), FIT_PAD, 1));
		this.refreshWindowNow();
		// setViewport ends it for every other move
		this.keepFitted = true;
	}

	setPresentation(look: PresentLook | null): void {
		const was = this.present !== null;
		this.present = look;
		this.gestures.presenting = look !== null;
		if (look && !was) {
			this.gestures.abort();
			this.clearBox();
			this.presentRestore = { vp: { ...this.vp }, width: this.width, height: this.height };
		}
		if (!look) {
			this.presentCam = null;
			this.stopFlight();
			const saved = this.presentRestore;
			this.presentRestore = null;
			// Measured against the size presenting began with: when leaving full screen resizes the view
			// later, the keep-the-middle shift on resize lands exactly on the saved pan (spec 5.13).
			if (saved) {
				this.restoreViewport({
					scale: saved.vp.scale,
					x: saved.vp.x + (this.width - saved.width) / 2,
					y: saved.vp.y + (this.height - saved.height) / 2,
				});
			}
		}
		for (const view of this.views.values()) {
			this.presentClass(view.el, view.id, true);
			if (look) {
				// selection and search are not drawn while presenting; the next update draws them again
				view.el.removeClass(DOM.selected, DOM.primary, DOM.searchMatch, DOM.searchCurrent);
				view.el.setAttr("aria-selected", "false");
				view.selected = false;
				view.primary = false;
			}
		}
		for (const [id, pv] of this.paths) {
			this.presentClass(pv.el, id, false);
		}
		for (const [id, fv] of this.frameViews) {
			this.presentClass(fv.rect, id, false);
			if (fv.label) this.presentClass(fv.label, id, false);
		}
		for (const [id, bv] of this.braceViews) this.presentClass(bv.path, id, false);
	}

	presentCamera(camera: PresentCamera, animate: boolean): void {
		this.presentCam = camera;
		this.aimPresentation(animate);
	}

	/** A node or edge (keyed by its child) while presenting: normal or faded; a node also its ring. */
	private presentClass(el: Element, id: string, node: boolean): void {
		const look = this.present;
		el.classList.toggle(DOM.presentDim, look !== null && look.normal !== null && !look.normal.has(id));
		el.classList.toggle(DOM.presentCurrent, node && look !== null && look.current === id);
		el.classList.toggle(DOM.presentLeaf, node && look !== null && look.leaf === id);
	}

	private aimPresentation(animate: boolean): void {
		const cam = this.presentCam;
		const lay = this.lay;
		if (!cam || !lay || this.width <= 0 || this.height <= 0) return;
		let box: Rect | null = cam.camera === null ? lay.bounds : null;
		for (const id of cam.camera ?? []) {
			const p = lay.nodes.get(id);
			if (!p) continue;
			if (!box) box = { x: p.x, y: p.y, width: p.width, height: p.height };
			else {
				const x = Math.min(box.x, p.x);
				const y = Math.min(box.y, p.y);
				box = { x, y, width: Math.max(box.x + box.width, p.x + p.width) - x, height: Math.max(box.y + box.height, p.y + p.height) - y };
			}
		}
		if (!box) return;
		this.centered = true;
		const target = presentViewport(box, this.area(), FIT_PAD, cam.minZoom, cam.maxZoom);
		// the last press wins: a flight in progress is cut short and the new one starts from here
		this.stopFlight();
		if (!animate || this.host.reducedMotion()) {
			this.setViewport(target);
			this.refreshWindowNow();
			return;
		}
		const from = this.vp;
		const centre = { x: this.width / 2, y: this.height / 2 };
		const start = this.win.performance.now();
		const frame = (now: number): void => {
			if (this.destroyed) return;
			const t = Math.min(1, (now - start) / PRESENT_FLIGHT_MS);
			this.setViewport(flightViewport(from, target, centre, t));
			if (t < 1) {
				this.flight = this.win.requestAnimationFrame(frame);
				return;
			}
			this.flight = null;
			this.refreshWindowNow();
		};
		this.flight = this.win.requestAnimationFrame(frame);
	}

	private stopFlight(): void {
		if (this.flight !== null) this.win.cancelAnimationFrame(this.flight);
		this.flight = null;
	}

	startEditing(id: string, text: string, caret: "end" | "all"): EditorHandle {
		this.stopEditing();
		// the view must not jump while the user types
		this.keepFitted = false;
		const item = this.items.get(id);
		if (!item) throw new Error(`Node ${id} is not visible`);
		this.editId = id;
		this.scrollIntoView(id); // pins the node and gives it DOM
		const view = this.views.get(id) ?? this.ensureView(id);
		const editor = view.el.createDiv({ cls: DOM.editor });
		try {
			editor.contentEditable = "plaintext-only";
		} catch {
			editor.contentEditable = "true";
		}
		if (editor.contentEditable !== "plaintext-only") editor.contentEditable = "true";
		editor.setAttr("role", "textbox");
		editor.setAttr("aria-multiline", "true");
		editor.textContent = text;
		view.el.addClass(DOM.editing);

		const state: EditState = { id, el: editor, abort: new AbortController(), composing: false, size: null };
		this.edit = state;
		const handle = this.makeHandle(state);
		const opts = { signal: state.abort.signal };
		editor.addEventListener("input", () => this.onEditInput(state), opts);
		editor.addEventListener("beforeinput", (e) => {
			// Enter belongs to the controller's key scope, which inserts line breaks through insertText("\n").
			// Fallback: with a Chinese IME on macOS, Shift+Enter can arrive without key === "Enter", so the
			// scope never matches and the browser fires insertLineBreak instead; insert the break ourselves.
			// No double insertion: when the scope handles the key, Obsidian calls preventDefault on keydown,
			// so no beforeinput fires. Plain Enter (insertParagraph) stays cancelled with nothing inserted.
			if (e.inputType !== "insertParagraph" && e.inputType !== "insertLineBreak") return;
			e.preventDefault();
			if (e.inputType === "insertLineBreak" && !state.composing && !e.isComposing) handle.insertText("\n");
		}, opts);
		editor.addEventListener("paste", (e) => {
			e.preventDefault();
			const pasted = e.clipboardData?.getData("text/plain") ?? "";
			// an image without text (spec 5.8): the controller saves it and inserts the embed at the caret
			const files = pasted ? [] : Array.from(e.clipboardData?.files ?? []).filter(isImageFile);
			if (files.length > 0 && this.events.pasteFiles) this.events.pasteFiles(id, files);
			else if (pasted) handle.insertText(pasted.replace(/\r\n?/g, "\n"));
		}, opts);
		editor.addEventListener("drop", (e) => {
			// an image drop was already taken by the view (spec 5.8)
			if (e.defaultPrevented) return;
			e.preventDefault();
			const dropped = e.dataTransfer?.getData("text/plain") ?? "";
			if (dropped) handle.insertText(dropped);
		}, opts);
		editor.addEventListener("compositionstart", () => {
			state.composing = true;
		}, opts);
		editor.addEventListener("compositionend", () => {
			state.composing = false;
		}, opts);

		editor.focus({ preventScroll: true });
		const len = text.length;
		this.setEditorSelection(editor, caret === "all" ? 0 : len, len);
		this.measureEditor(state);
		this.render({ anchorId: id, animate: false });
		return handle;
	}

	stopEditing(): void {
		const state = this.edit;
		this.editId = null;
		if (!state) return;
		this.edit = null;
		state.abort.abort();
		const hadFocus = state.el.contains(this.doc.activeElement);
		state.el.remove();
		const view = this.views.get(state.id);
		if (view) {
			view.el.removeClass(DOM.editing);
			if (hadFocus) view.el.focus({ preventScroll: true });
		}
		if (this.model && this.items.has(state.id)) this.render({ anchorId: state.id, animate: false });
	}

	focusNode(id: string): void {
		if (!this.views.has(id)) this.scrollIntoView(id);
		this.views.get(id)?.el.focus({ preventScroll: true });
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.edit?.abort.abort();
		this.edit = null;
		this.editId = null;
		this.stopFlight();
		this.present = null;
		this.presentCam = null;
		this.presentRestore = null;
		this.gestures.abort();
		this.abort.abort();
		this.resizeObserver.disconnect();
		this.richObserver.disconnect();
		this.minimap.destroy();
		if (this.frame !== null) this.win.cancelAnimationFrame(this.frame);
		this.frame = null;
		if (this.cssPoll !== null) this.win.cancelAnimationFrame(this.cssPoll);
		this.cssPoll = null;
		if (this.dragFrame !== null) this.win.cancelAnimationFrame(this.dragFrame);
		this.dragFrame = null;
		for (const t of this.timers) this.win.clearTimeout(t);
		this.timers.clear();
		this.rootEl.remove();
		this.views.clear();
		this.paths.clear();
		this.frameViews.clear();
		this.braceViews.clear();
		this.items.clear();
		this.order = [];
		this.settleIds.clear();
		this.layouter.clear();
		this.sizes.clear();
		this.lay = null;
		this.model = null;
		this.measureCtx = null;
	}

	// ---- model --------------------------------------------------------------

	private buildItems(model: RenderModel): void {
		const start = (model.focusId ? findNode(model.root, model.focusId) : null) ?? model.root;
		const items = new Map<string, Item>();
		const order: string[] = [];
		const stack: { node: MapNode; depth: number; parent: string | null }[] = [{ node: start, depth: 0, parent: null }];
		// depth of the real tree decides the font, so focus mode keeps sizes
		const baseDepth = start === model.root ? 0 : depthOf(model.root, start.id);
		while (stack.length > 0) {
			const { node, depth, parent } = stack.pop() as { node: MapNode; depth: number; parent: string | null };
			const font = fontFor(baseDepth + depth, model.fontSize, model.uniformFontSize);
			// a task's `[ ]` is drawn as a checkbox, the markers after it on their own (spec 5.9, 5.14);
			// plain or rich is decided on the rest
			const task = taskOf(node.text, node.kind);
			const split = splitMarkers(node.text, node === model.root ? "root" : node.kind); // the root has no markers (spec 5.14)
			const marks = split.markers.length > 0 ? split.markers.map((m) => m.emoji) : null;
			const count = model.taskProgress?.get(node.id);
			const own = split.rest;
			const decor: NodeDecor | null =
				task || count || marks
					? {
							task: task !== null,
							progress: count ? `${count.done}/${count.total}` : null,
							...(marks ? { markers: marks, markersOnly: own === "" } : {}),
						}
					: null;
			const shown = node.text === "" ? model.placeholder : own;
			// a map embed is drawn as a card, never rendered by Obsidian (spec 5.10)
			const slots = model.mapCards && node.text !== "" && node.kind !== "code" ? cardSlots(own, model.mapCards) : null;
			const plain = node.text === "" || (!slots && isPlainText(own, node.kind));
			const hidden = model.hidden.has(node.id) && node.children.length > 0;
			const item: Item = {
				node,
				depth,
				parent,
				plain,
				font,
				key: "",
				shown,
				cards: slots?.cards ?? null,
				drawn: slots?.text ?? shown,
				decor,
				taskChar: task ? task.char : null,
				markers: marks,
				decorSig: decor
					? `${task ? task.char : ""}|${count && count.done === count.total ? "c" : ""}|${model.readOnly ? "r" : ""}|${marks ? marks.join(" ") : ""}`
					: "",
				complete: count !== undefined && count.done === count.total,
				collapsed: hidden,
				kids: [],
			};
			item.key = contentKey(node, plain, drawnKey(item), decor, font, model.nodeMaxWidth);
			items.set(node.id, item);
			order.push(node.id);
			if (parent !== null) items.get(parent)?.kids.push(node.id);
			if (!hidden) {
				for (let i = node.children.length - 1; i >= 0; i--) {
					stack.push({ node: node.children[i], depth: depth + 1, parent: node.id });
				}
			}
		}
		this.items = items;
		this.order = order;
		this.layoutRoot = start.id;
		this.baseDepth = baseDepth;
		const top = start === model.root ? -1 : model.root.children.findIndex((c) => c === start || depthOf(c, start.id) > 0);
		this.focusLook =
			top < 0 ? null : branchLook(top, model.root.children.length, model.direction, model.palette, model.root.children.map((c) => c.summary));
	}

	private layoutInput(): LayoutInput | null {
		if (!this.layoutRoot) return null;
		const inputs = new Map<string, LayoutInput>();
		let root: LayoutInput | null = null;
		for (const id of this.order) {
			const item = this.items.get(id) as Item;
			const input: LayoutInput = { id, size: this.sizeOf(item), collapsed: item.collapsed, children: [] };
			// summary and frame comments (spec 5.15); the root of what is drawn has neither
			const node = item.node;
			if (item.parent !== null) {
				if (node.summary) input.summary = node.summary;
				if (node.frame) input.frame = node.frame.label ? { label: this.labelSizeOf(node.frame.label, item.font) } : {};
			}
			inputs.set(id, input);
			if (item.parent === null) root = input;
			else inputs.get(item.parent)?.children.push(input);
		}
		const d = this.drag;
		if (root && d?.preview) {
			// the map as it will be after the drop (spec 4.1, snap preview)
			const p = previewInput(root, { ...d.preview, sizeAt: (id, depth) => this.sizeAtDepth(id, depth) });
			d.parentId = p?.parentId ?? null;
			if (p) return p.input;
		}
		return root;
	}

	/** Size of the label pill of a frame on a node with `font`. */
	private labelSizeOf(label: string, font: NodeFont): Size {
		return labelSize(label, font, this.measureFn(labelFont(font)));
	}

	/** Size of a visible node if it sat at layout depth `depth` (a drop can change its level). */
	private sizeAtDepth(id: string, depth: number): Size {
		const item = this.items.get(id) as Item;
		const model = this.model as RenderModel;
		const font = fontFor(this.baseDepth + depth, model.fontSize, model.uniformFontSize);
		if (font.level === item.font.level) return this.sizeOf(item);
		const key = contentKey(item.node, item.plain, drawnKey(item), item.decor, font, model.nodeMaxWidth);
		return this.sizes.get(key) ?? this.estimate(item, font);
	}

	/** Canvas estimate of a node at `font`, checkbox and progress label included. */
	private estimate(item: Item, font: NodeFont): Size {
		const decor = item.decor ? decorWidths(item.decor, font, this.measureFn(progressFont(font)), this.measureFn(markerFont(font))) : undefined;
		const text = this.measureFn(font);
		const measure = item.cards ? withCardMarks(text, item.cards.map((c) => c.label), font.px, CARD_MARK) : text;
		return estimateSize(item.drawn, font, this.model?.nodeMaxWidth ?? 800, measure, decor);
	}

	private sizeOf(item: Item): Size {
		if (this.edit?.id === item.node.id && this.edit.size) return this.edit.size;
		const cached = this.sizes.get(item.key);
		if (cached) return cached;
		const est = this.estimate(item, item.font);
		this.sizes.setEstimate(item.key, est);
		return est;
	}

	private measureFn(font: NodeFont): (s: string) => number {
		if (!this.measureCtx) {
			const canvas = detachedEl(this.doc, "canvas"); // detached (not in the document), made by the view's own window
			this.measureCtx = canvas.getContext("2d");
			this.measureFont = "";
		}
		const ctx = this.measureCtx;
		if (!ctx) return (s) => s.length * font.px * 0.6;
		const spec = `${font.weight} ${font.px}px ${this.fontFamily || "sans-serif"}`;
		// measurers of several fonts share the context: each sets its own font when it is not the current one
		return (s) => {
			if (spec !== this.measureFont) {
				ctx.font = spec;
				this.measureFont = spec;
			}
			return ctx.measureText(s).width;
		};
	}

	// ---- frame --------------------------------------------------------------

	private render(opts: RenderOpts): void {
		const model = this.model;
		if (!model || this.destroyed) return;
		this.sizes.beginGeneration();
		this.virtual = this.order.length > VIRTUALIZE_THRESHOLD;
		const vp0 = this.vp;
		const before = opts.anchorId ? opts.anchorBefore ?? this.lay?.nodes.get(opts.anchorId) ?? null : null;
		const prevLay = this.lay;
		let lay: LayoutResult | null = null;
		let vp = vp0;
		let dom = new Set<string>();
		const created = new Set<string>();

		// at most three layouts: provisional sizes, real sizes, and once more if the window grew
		for (let pass = 0; ; pass++) {
			const input = this.layoutInput();
			if (!input) return;
			// focus mode keeps the subtree on its side, in its order and colour (spec 5.3)
			const look = this.focusLook;
			lay = this.layouter.layout(input, look ? look.side : model.direction, look ? [look.color] : model.palette);
			vp = vp0;
			const after = opts.anchorId ? lay.nodes.get(opts.anchorId) : undefined;
			if (before && after) vp = anchorShift(vp0, this.anchorOf(before), this.anchorOf(after));
			if (pass >= 2) break;

			const window = visibleRect(vp, this.width, this.height, WINDOW_MARGIN);
			const pinned = this.pinned(model);
			dom = selectWindow(lay.nodes, window, pinned);
			this.covered = this.virtual ? window : null;
			this.cappedScale = null;
			if (dom.size > MAX_DOM_NODES) {
				dom = capWindow(lay.nodes, dom, toWorld(vp, { x: this.width / 2, y: this.height / 2 }), MAX_DOM_NODES, pinned);
				// only the area around the screen is covered, and only at this zoom
				this.covered = visibleRect(vp, this.width, this.height, 0.25);
				this.cappedScale = vp.scale;
			}

			// placeholders of a drag preview have no DOM
			if (this.drag?.preview) for (const id of dom) if (isPhantom(id)) dom.delete(id);

			// write: create views and contents
			const measure: NodeView[] = [];
			for (const id of dom) {
				const item = this.items.get(id) as Item;
				let view = this.views.get(id);
				if (!view) {
					view = this.ensureView(id);
					created.add(id);
				}
				if (view.key !== item.key || view.decorSig !== item.decorSig) this.writeContent(view, item);
				if (view.ready && (!this.virtual || !item.plain) && !this.sizes.get(item.key)?.real && !this.isEditing(id)) {
					measure.push(view);
				}
			}
			// read: every size in one pass; none while the sizes would be bogus (no CSS, hidden)
			if (measure.length > 0 && !this.gate.canMeasure()) {
				this.awaitMeasure();
				break;
			}
			let changed = false;
			for (const view of measure) {
				const item = this.items.get(view.id) as Item;
				const size = this.readSize(view, item);
				if (!size) continue;
				const old = lay.nodes.get(view.id);
				this.sizes.setReal(item.key, size);
				if (!old || old.width !== size.width || old.height !== size.height) changed = true;
			}
			if (!changed) break;
		}
		if (!lay) return;

		// drop DOM that left the window or the tree
		for (const [id, view] of this.views) {
			// dragged nodes stay where they were (faded) while the preview leaves them out
			if (dom.has(id) || this.isEditing(id) || this.drag?.exclude.has(id)) continue;
			this.removeView(view);
		}

		const animate = opts.animate && prevLay !== null && !this.virtual && !this.host.reducedMotion();
		this.setAnimating(animate);
		this.lay = lay;
		this.updateMinimap(lay);
		this.colors.clear();
		for (const e of lay.edges) this.colors.set(e.childId, e.color);
		// a summary has no edge; it and its subtree use the neutral colour (spec 5.15)
		for (const p of lay.nodes.values()) if (p.muted) this.colors.set(p.id, MUTED_COLOR);
		if (this.focusLook && this.layoutRoot) this.colors.set(this.layoutRoot, this.focusLook.color);
		this.writeNodes(model, lay, dom, animate ? created : null);
		this.writeEdges(lay);
		this.writeMarks(lay);
		if (vp !== this.vp) this.setViewport(vp);
		else this.applyTransform();
		this.sizes.prune(Math.max(4 * this.order.length, 2000));
		this.events.layoutChange?.();
	}

	private pinned(model: RenderModel): string[] {
		const out: string[] = [];
		if (model.primary) out.push(model.primary);
		if (this.editId) out.push(this.editId);
		if (this.layoutRoot) out.push(this.layoutRoot);
		return out;
	}

	private isEditing(id: string): boolean {
		return this.editId === id;
	}

	private ensureView(id: string): NodeView {
		const existing = this.views.get(id);
		if (existing) return existing;
		const el = this.canvas.createDiv({ cls: DOM.node });
		el.setAttr(DOM.nodeIdAttr, id);
		el.setAttr("role", "treeitem");
		el.setAttr("aria-selected", "false");
		const content = el.createDiv({ cls: CLS.content });
		const view: NodeView = {
			id,
			el,
			content,
			text: content,
			check: null,
			checkInput: null,
			markers: null,
			markersKey: "",
			progress: null,
			textKey: null,
			decorSig: null,
			badge: null,
			toggle: null,
			key: null,
			rich: false,
			ready: false,
			token: 0,
			x: NaN,
			y: NaN,
			w: NaN,
			h: NaN,
			fontPx: 0,
			color: "",
			selected: false,
			primary: false,
			collapsed: false,
			count: -1,
			level: -1,
			side: "",
			expanded: "",
			tab: 2,
		};
		this.views.set(id, view);
		return view;
	}

	private removeView(view: NodeView): void {
		view.token++;
		if (view.rich) this.richObserver.unobserve(view.content);
		view.el.remove();
		this.views.delete(view.id);
	}

	private writeContent(view: NodeView, item: Item): void {
		view.key = item.key;
		if (view.fontPx !== item.font.px) {
			view.el.style.setProperty("font-size", `${item.font.px}px`);
			view.fontPx = item.font.px;
		}
		view.el.toggleClass(CLS.root, item.font.level === 0);
		view.el.toggleClass(CLS.level1, item.font.level === 1);
		view.el.toggleClass(CLS.level2, item.font.level === 2);
		view.el.toggleClass(CLS.deep, item.font.level >= 3);
		this.writeDecor(view, item);
		const text = item.node.text;
		const textKey = (item.plain ? "p" : "r") + (text === "" ? "\u0000" : "") + drawnKey(item);
		if (view.textKey === textKey) return;
		view.textKey = textKey;
		view.token++;
		const token = view.token;
		const cards = item.cards;
		// cards in plain text are written directly, like plain text (no Markdown rendering)
		const plain = item.plain || (cards !== null && isPlainText(item.drawn, item.node.kind));
		view.content.toggleClass(CLS.empty, text === "");
		view.content.toggleClass(CLS.rich, text !== "" && !plain);
		if (view.rich && plain) this.richObserver.unobserve(view.content);
		const target = view.text;
		if (cards) target.replaceChildren(...this.cardNodes(item.drawn, cards, target));
		else target.textContent = item.shown;
		if (text === "" || plain) {
			view.rich = false;
			view.ready = true;
			return;
		}
		// rich: raw text (cards drawn) until the Markdown is rendered
		view.ready = false;
		if (!view.rich) this.richObserver.observe(view.content);
		view.rich = true;
		const staging = detachedEl(this.doc, "div"); // detached (not in the document), made by the view's own window
		const done = (ok: boolean) => {
			if (this.destroyed || view.token !== token || this.views.get(view.id) !== view || view.text !== target) return;
			if (ok) {
				// foldable callouts are always shown expanded in a node (spec 1.1)
				for (const c of Array.from(staging.querySelectorAll(".callout.is-collapsed"))) {
					c.classList.remove("is-collapsed");
					for (const body of Array.from(c.children)) if (body.classList.contains("callout-content")) (body as HTMLElement).style.removeProperty("display");
				}
				if (cards) this.placeCards(staging, cards);
				target.replaceChildren(...Array.from(staging.childNodes));
			}
			view.ready = true;
			this.settleIds.add(view.id);
			this.scheduleFrame();
		};
		this.host.renderMarkdown(markdownSource(item.drawn, item.node.kind), staging).then(
			() => done(true),
			() => done(false),
		);
	}

	/** `text` (with card marks) as text nodes and card elements; the cards are made inside `parent` (its document), to be moved. */
	private cardNodes(text: string, cards: readonly CardSlot[], parent: HTMLElement): Node[] {
		const out: Node[] = [];
		let last = 0;
		for (let i = 0; i < text.length; i++) {
			const card = cards[text.charCodeAt(i) - CARD_MARK];
			if (!card) continue;
			if (i > last) out.push(this.doc.createTextNode(text.slice(last, i)));
			out.push(this.cardElement(card, parent));
			last = i + 1;
		}
		if (last < text.length) out.push(this.doc.createTextNode(text.slice(last)));
		return out;
	}

	/** Rendered Markdown: the card marks left in its text become card elements. */
	private placeCards(root: HTMLElement, cards: readonly CardSlot[]): void {
		const walker = this.doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		const hits: Text[] = [];
		for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) if (CARD_MARKS.test((n as Text).data)) hits.push(n as Text);
		for (const t of hits) t.replaceWith(...this.cardNodes(t.data, cards, root));
	}

	/** A map card (spec 5.10): icon, label, "open" arrow; the link it opens in `DOM.mapCardLink`. */
	private cardElement(card: CardSlot, parent: HTMLElement): HTMLElement {
		const el = parent.createSpan({ cls: DOM.mapCard, attr: { [DOM.mapCardLink]: card.raw } });
		setIcon(el.createSpan({ cls: CLS.cardIcon }), "mapdown");
		el.createSpan({ cls: CLS.cardName, text: card.label });
		setIcon(el.createSpan({ cls: CLS.cardArrow }), "arrow-up-right");
		return el;
	}

	/**
	 * Checkbox in front of the text and progress label after it (spec 5.9). A
	 * node with either gets a row: [checkbox][text][label]; others keep their
	 * text directly in the content element.
	 */
	private writeDecor(view: NodeView, item: Item): void {
		view.decorSig = item.decorSig;
		const decor = item.decor;
		const decorated = decor !== null;
		if (decorated !== (view.text !== view.content)) {
			// switch between plain content and the row; the text is written again
			view.token++;
			view.content.empty();
			view.check = null;
			view.checkInput = null;
			view.markers = null;
			view.markersKey = "";
			view.progress = null;
			view.text = decorated ? view.content.createSpan({ cls: CLS.taskText }) : view.content;
			view.textKey = null;
			view.content.toggleClass(CLS.taskDecor, decorated);
		}
		const char = item.taskChar;
		if (decor?.task && char !== null) {
			if (!view.check || !view.checkInput) {
				// created inside the node (its own document, popout windows), then moved to the front
				view.check = view.content.createSpan({ cls: DOM.taskCheckbox });
				view.checkInput = view.check.createEl("input", { cls: CLS.taskInput, type: "checkbox" });
				view.checkInput.tabIndex = -1;
				view.content.prepend(view.check);
			}
			view.checkInput.checked = char !== " ";
			view.checkInput.setAttr("data-task", char);
			view.check.toggleClass("is-readonly", this.model?.readOnly === true);
		} else if (view.check) {
			view.check.remove();
			view.check = null;
			view.checkInput = null;
		}
		view.el.toggleClass(DOM.taskDone, char !== null && char !== " ");
		this.writeMarkers(view, item);
		if (decor?.progress) {
			if (!view.progress) view.progress = view.content.createSpan({ cls: DOM.taskProgress });
			view.progress.textContent = decor.progress;
			view.progress.toggleClass(CLS.complete, item.complete);
		} else if (view.progress) {
			view.progress.remove();
			view.progress = null;
		}
	}

	/**
	 * The markers (spec 5.14) between the checkbox and the text: one span per emoji, the preset's name as
	 * its tooltip. Not bold in headings, not struck through in done tasks (styles.css).
	 */
	private writeMarkers(view: NodeView, item: Item): void {
		const marks = item.markers;
		if (!marks) {
			view.markers?.remove();
			view.markers = null;
			view.markersKey = "";
			return;
		}
		if (!view.markers) {
			// made inside the node (its own document, popout windows), then put before the text
			view.markers = view.content.createSpan({ cls: DOM.nodeMarkers });
			view.content.insertBefore(view.markers, view.text);
		}
		const readOnly = this.model?.readOnly === true;
		const key = `${marks.join(" ")}|${item.decor?.markersOnly ? "!" : ""}|${readOnly ? "r" : ""}`;
		if (key === view.markersKey) return;
		view.markersKey = key;
		const run = view.markers;
		run.empty();
		run.toggleClass("is-alone", item.decor?.markersOnly === true);
		run.toggleClass("is-readonly", readOnly);
		for (const m of marks) {
			const preset = presetOf(m);
			const label = preset ? (preset.arg === undefined ? t(preset.label) : t(preset.label, preset.arg)) : null;
			run.createSpan({ cls: DOM.nodeMarker, text: m, attr: label ? { [DOM.markerAttr]: m, "aria-label": label } : { [DOM.markerAttr]: m } });
		}
	}

	/** Border-box size of a node from its content box; integers like the estimate. */
	private readSize(view: NodeView, item: Item): Size | null {
		if (!view.content.isConnected) return null;
		const w = view.content.offsetWidth;
		const h = view.content.offsetHeight;
		return domSize(w, h, item.font, this.model?.nodeMaxWidth ?? 800);
	}

	/** True when styles.css applies to the map; probed by the gate until it does. */
	private probeCss(): boolean {
		const cs = this.win.getComputedStyle(this.rootEl);
		const ready = cs.getPropertyValue(MEASURE_SENTINEL).trim() !== "";
		if (ready) {
			// side effect on purpose: the stylesheet sets the map's font, so estimates made with the one before are off
			const family = cs.fontFamily;
			if (family !== this.fontFamily) {
				this.fontFamily = family;
				this.sizes.dropEstimates();
			}
		}
		return ready;
	}

	/** Polls once a frame for styles.css after a read was skipped for it; stops when it applies. */
	private awaitMeasure(): void {
		if (!this.gate.waitingForCss || this.cssPoll !== null || this.destroyed) return;
		this.cssPoll = this.win.requestAnimationFrame(() => {
			this.cssPoll = null;
			if (this.destroyed) return;
			if (this.gate.retry()) this.remeasure();
			else this.awaitMeasure();
		});
	}

	/** Lays out again; every node in the DOM without a real size is measured on the way. */
	private remeasure(): void {
		if (this.destroyed || !this.model) return;
		this.renderSettled();
	}

	/** Lay out again after late measurements; a map still in its first fit is fitted to the new size. */
	private renderSettled(): void {
		const fitted = this.keepFitted;
		this.render({ anchorId: this.settleAnchor(), animate: false });
		this.keepFitted = fitted;
		if (fitted) this.refit();
	}

	private writeNodes(model: RenderModel, lay: LayoutResult, dom: ReadonlySet<string>, entering: Set<string> | null): void {
		// presenting (spec 5.13): no selection or search highlight is drawn
		const presenting = this.present !== null;
		const selected = new Set(presenting ? [] : model.selection);
		const focusTarget = model.primary && dom.has(model.primary) ? model.primary : this.layoutRoot;
		for (const id of dom) {
			const view = this.views.get(id);
			const p = lay.nodes.get(id);
			const item = this.items.get(id);
			if (!view || !p || !item) continue;
			if (entering?.has(id)) view.el.addClass(CLS.entering);
			const x = Math.round(p.x);
			const y = Math.round(p.y);
			if (x !== view.x || y !== view.y) {
				view.el.style.setProperty("transform", `translate(${x}px, ${y}px)`);
				view.x = x;
				view.y = y;
			}
			if (p.width !== view.w || p.height !== view.h) {
				view.el.style.setProperty("width", `${p.width}px`);
				view.el.style.setProperty("height", `${p.height}px`);
				view.w = p.width;
				view.h = p.height;
			}
			const color = this.colors.get(id) ?? "";
			if (color !== view.color) {
				if (color) view.el.style.setProperty("--mapdown-branch-color", color);
				else view.el.style.removeProperty("--mapdown-branch-color");
				view.color = color;
			}
			const side = id === this.layoutRoot && this.focusLook ? this.focusLook.side : p.side;
			if (side !== view.side) {
				view.el.toggleClass(CLS.left, side === "left");
				view.el.toggleClass(CLS.down, side === "down");
				view.side = side;
			}
			const level = item.depth + 1;
			if (level !== view.level) {
				view.el.setAttr("aria-level", String(level));
				view.level = level;
			}
			const isSel = selected.has(id);
			if (isSel !== view.selected) {
				view.el.toggleClass(DOM.selected, isSel);
				view.el.setAttr("aria-selected", isSel ? "true" : "false");
				view.selected = isSel;
			}
			const isPrimary = !presenting && model.primary === id;
			if (isPrimary !== view.primary) {
				view.el.toggleClass(DOM.primary, isPrimary);
				view.primary = isPrimary;
			}
			// search highlight and focus node (classList.toggle with force is a no-op when unchanged)
			view.el.classList.toggle(DOM.searchMatch, !presenting && (model.searchMatches?.has(id) ?? false));
			view.el.classList.toggle(DOM.searchCurrent, !presenting && model.searchCurrent === id);
			this.presentClass(view.el, id, true);
			view.el.classList.toggle(DOM.focusRoot, model.focusId === id);
			view.el.classList.toggle(DOM.summaryNode, p.summary === true);
			const tab = id === focusTarget && !model.readOnly ? 0 : -1;
			if (tab !== view.tab) {
				view.el.tabIndex = tab;
				view.tab = tab;
			}
			const expanded = item.node.children.length === 0 ? "" : item.collapsed ? "false" : "true";
			if (expanded !== view.expanded) {
				if (expanded) view.el.setAttr("aria-expanded", expanded);
				else view.el.removeAttribute("aria-expanded");
				view.expanded = expanded;
			}
			const count = item.collapsed ? item.node.children.length : 0;
			if (item.collapsed !== view.collapsed || count !== view.count) {
				view.el.toggleClass(DOM.collapsed, item.collapsed);
				if (item.collapsed) {
					if (!view.badge) view.badge = view.el.createSpan({ cls: CLS.badge });
					view.badge.textContent = String(count);
				} else if (view.badge) {
					view.badge.remove();
					view.badge = null;
				}
				view.collapsed = item.collapsed;
				view.count = count;
			}
			// collapse dot: expanded nodes with children, not the root of what is drawn
			const canToggle = item.node.children.length > 0 && !item.collapsed && id !== this.layoutRoot && !model.readOnly;
			if (canToggle && !view.toggle) {
				view.toggle = view.el.createSpan({ cls: CLS.toggle });
				view.toggle.setAttr("aria-hidden", "true");
			} else if (!canToggle && view.toggle) {
				view.toggle.remove();
				view.toggle = null;
			}
		}
	}

	private writeEdges(lay: LayoutResult): void {
		const window = this.covered;
		const seen = new Set<string>();
		const root = this.layoutRoot;
		const preview = this.drag?.preview != null;
		for (const e of lay.edges) {
			if (window && !edgeInWindow(e.from, e.to, window)) continue;
			// a preview draws only the dashed edges into the placeholders, not inside the moved subtrees
			if (preview && isPhantom(e.parentId)) continue;
			seen.add(e.childId);
			const fromRoot = e.parentId === root;
			const drop = preview && isPhantom(e.childId);
			const d = edgePath(e);
			let pv = this.paths.get(e.childId);
			if (!pv) {
				pv = { el: this.svg.createSvg("path"), d: "", color: "", fromRoot: false, drop: false, muted: false };
				this.paths.set(e.childId, pv);
			}
			if (drop !== pv.drop) {
				pv.el.toggleClass(CLS.dropEdge, drop);
				pv.drop = drop;
			}
			if (fromRoot !== pv.fromRoot) {
				pv.el.toggleClass(CLS.rootEdge, fromRoot);
				pv.fromRoot = fromRoot;
			}
			if (pv.d !== d) {
				if (this.cssD) pv.el.style.setProperty("d", `path("${d}")`);
				else pv.el.setAttribute("d", d);
				pv.d = d;
			}
			if (pv.color !== e.color) {
				pv.el.setAttribute("stroke", e.color);
				pv.color = e.color;
			}
			const muted = e.muted === true;
			if (muted !== pv.muted) {
				pv.el.toggleClass(DOM.mutedEdge, muted);
				pv.muted = muted;
			}
			this.presentClass(pv.el, e.childId, false);
		}
		for (const [id, pv] of this.paths) {
			if (seen.has(id)) continue;
			pv.el.remove();
			this.paths.delete(id);
		}
		const b = lay.bounds;
		const box = `${r2(b.x - EDGE_PAD)} ${r2(b.y - EDGE_PAD)} ${r2(b.width + 2 * EDGE_PAD)} ${r2(b.height + 2 * EDGE_PAD)}`;
		if (box !== this.svgBox) {
			this.svgBox = box;
			this.svg.setAttribute("viewBox", box);
			this.svg.setAttribute("width", String(r2(b.width + 2 * EDGE_PAD)));
			this.svg.setAttribute("height", String(r2(b.height + 2 * EDGE_PAD)));
			this.svg.style.setProperty("transform", `translate(${r2(b.x - EDGE_PAD)}px, ${r2(b.y - EDGE_PAD)}px)`);
		}
	}

	/**
	 * Frames and summary braces (spec 5.15) in the SVG behind the edges, and the frames' label pills in the
	 * canvas. All of them are drawn, also outside the window: a map has few, and each is cheap.
	 */
	private writeMarks(lay: LayoutResult): void {
		const seenFrames = new Set<string>();
		let prev: Element | null = null;
		for (const f of lay.frames) {
			seenFrames.add(f.id);
			prev = this.writeFrame(f, prev);
		}
		for (const [id, fv] of this.frameViews) {
			if (seenFrames.has(id)) continue;
			fv.rect.remove();
			fv.label?.remove();
			this.frameViews.delete(id);
		}
		const seenBraces = new Set<string>();
		for (const b of lay.braces) {
			seenBraces.add(b.summaryId);
			this.writeBrace(b);
		}
		for (const [id, bv] of this.braceViews) {
			if (seenBraces.has(id)) continue;
			bv.path.remove();
			bv.hit.remove();
			this.braceViews.delete(id);
		}
		const b = lay.bounds;
		const box = `${r2(b.x - EDGE_PAD)} ${r2(b.y - EDGE_PAD)} ${r2(b.width + 2 * EDGE_PAD)} ${r2(b.height + 2 * EDGE_PAD)}`;
		if (this.decor.getAttribute("viewBox") !== box) {
			this.decor.setAttribute("viewBox", box);
			this.decor.setAttribute("width", String(r2(b.width + 2 * EDGE_PAD)));
			this.decor.setAttribute("height", String(r2(b.height + 2 * EDGE_PAD)));
			this.decor.style.setProperty("transform", `translate(${r2(b.x - EDGE_PAD)}px, ${r2(b.y - EDGE_PAD)}px)`);
		}
	}

	/** Writes frame `f`; its rect goes right after `prev` (layout order: outer frames under inner ones). */
	private writeFrame(f: FrameBox, prev: Element | null): SVGRectElement {
		let fv = this.frameViews.get(f.id);
		if (!fv) {
			const rect = this.frameGroup.createSvg("rect", { cls: DOM.frame });
			rect.setAttr(DOM.nodeIdAttr, f.id);
			fv = { rect, label: null, key: "", labelKey: "" };
			this.frameViews.set(f.id, fv);
		}
		const want = prev ? prev.nextSibling : this.frameGroup.firstChild;
		if (want !== fv.rect) this.frameGroup.insertBefore(fv.rect, want);
		const key = `${r2(f.x)} ${r2(f.y)} ${r2(f.width)} ${r2(f.height)} ${f.color}`;
		if (key !== fv.key) {
			const r = fv.rect;
			r.setAttribute("x", String(r2(f.x)));
			r.setAttribute("y", String(r2(f.y)));
			r.setAttribute("width", String(r2(f.width)));
			r.setAttribute("height", String(r2(f.height)));
			r.setAttribute("rx", String(FRAME_RADIUS));
			r.setAttribute("stroke", f.color);
			r.setAttribute("fill", f.color);
			fv.key = key;
		}
		this.presentClass(fv.rect, f.id, false);
		const item = this.items.get(f.id);
		const text = item?.node.frame?.label ?? "";
		if (!f.label || !item || !text) {
			if (fv.label) {
				fv.label.remove();
				fv.label = null;
				fv.labelKey = "";
			}
			return fv.rect;
		}
		if (!fv.label) {
			fv.label = this.canvas.createDiv({ cls: DOM.frameLabel });
			fv.label.setAttr(DOM.nodeIdAttr, f.id);
			fv.label.setAttr("aria-hidden", "true");
		}
		const el = fv.label;
		const l = f.label;
		const px = labelFont(item.font).px;
		const labelKey = `${text}|${r2(l.x)} ${r2(l.y)} ${l.width} ${l.height}|${px}|${f.color}`;
		if (labelKey !== fv.labelKey) {
			el.textContent = text;
			el.style.setProperty("transform", `translate(${r2(l.x)}px, ${r2(l.y)}px)`);
			el.style.setProperty("width", `${l.width}px`);
			el.style.setProperty("height", `${l.height}px`);
			el.style.setProperty("font-size", `${px}px`);
			el.style.setProperty("--mapdown-branch-color", f.color);
			fv.labelKey = labelKey;
		}
		this.presentClass(el, f.id, false);
		return fv.rect;
	}

	private writeBrace(b: SummaryBrace): void {
		let bv = this.braceViews.get(b.summaryId);
		if (!bv) {
			const path = this.braceGroup.createSvg("path", { cls: DOM.summaryBrace });
			const hit = this.braceGroup.createSvg("path", { cls: DOM.summaryBraceHit });
			path.setAttr(DOM.summaryAttr, b.summaryId);
			hit.setAttr(DOM.summaryAttr, b.summaryId);
			bv = { path, hit, d: "" };
			this.braceViews.set(b.summaryId, bv);
		}
		const d = bracePath(b);
		if (d !== bv.d) {
			bv.path.setAttribute("d", d);
			bv.hit.setAttribute("d", d);
			bv.d = d;
		}
		this.presentClass(bv.path, b.summaryId, false);
	}

	private setAnimating(on: boolean): void {
		if (this.animTimer !== null) {
			this.clearTimer(this.animTimer);
			this.animTimer = null;
		}
		if (!on) {
			this.endAnimation();
			return;
		}
		this.rootEl.addClass(CLS.animating);
		this.animTimer = this.setTimer(() => {
			this.animTimer = null;
			this.endAnimation();
		}, ANIMATION_MS + 50);
	}

	private endAnimation(): void {
		this.rootEl.removeClass(CLS.animating);
		for (const view of this.views.values()) view.el.removeClass(CLS.entering);
	}

	// ---- viewport -----------------------------------------------------------

	/**
	 * The screen area not covered by the floating UI (spec 5.1, available area): the map toolbar, the
	 * touch node toolbar and the minimap, where shown. Measured on each call, so only for one-off
	 * viewport moves, never from the render loop.
	 */
	private area(covers: Rect[] = []): Rect {
		const map = this.rootEl.getBoundingClientRect();
		for (const cls of COVERING_UI) {
			for (const el of Array.from(this.container.getElementsByClassName(cls))) {
				const r = el.getBoundingClientRect();
				if (r.width <= 0 || r.height <= 0) continue; // hidden
				covers.push({ x: r.left - map.left, y: r.top - map.top, width: r.width, height: r.height });
			}
		}
		return uncoveredArea(this.width, this.height, covers);
	}

	private setViewport(vp: Viewport): void {
		if (vp.x === this.vp.x && vp.y === this.vp.y && vp.scale === this.vp.scale) return;
		this.vp = vp;
		this.keepFitted = false;
		this.applyTransform();
		this.events.viewportChange();
		this.scheduleWindowCheck();
	}

	private applyTransform(): void {
		const { x, y, scale } = this.vp;
		this.canvas.style.setProperty("transform", `translate(${r2(x)}px, ${r2(y)}px) scale(${scale})`);
		if (this.minimap.visible) this.minimap.setView(visibleRect(this.vp, this.width, this.height, 0));
	}

	/** The overview follows the layout (repainted on the next frame) and shows only for large maps. */
	private updateMinimap(lay: LayoutResult): void {
		const on = shouldShowMinimap(this.order.length);
		this.minimap.setVisible(on);
		if (!on) {
			this.minimapSig = "";
			return;
		}
		// a window refresh after a pan lays out the same map again: repaint only when something moved
		let h = lay.nodes.size;
		for (const n of lay.nodes.values()) h = (Math.imul(h, 31) + Math.round(n.x) * 7 + Math.round(n.y) * 13 + Math.round(n.width) + Math.round(n.height) * 3) | 0;
		const b = lay.bounds;
		const sig = `${h}|${b.x}|${b.y}|${b.width}|${b.height}`;
		if (sig === this.minimapSig) return;
		this.minimapSig = sig;
		this.minimap.setLayout([...lay.nodes.values()], lay.bounds);
	}

	private panBy(dx: number, dy: number): void {
		if (dx === 0 && dy === 0) return;
		this.stopFlight();
		this.userMoved = true;
		this.setViewport({ x: this.vp.x + dx, y: this.vp.y + dy, scale: this.vp.scale });
	}

	private scheduleWindowCheck(): void {
		if (!this.virtual) return;
		this.windowCheck = true;
		this.scheduleFrame();
	}

	private refreshWindowNow(): void {
		if (!this.virtual || !this.model) return;
		const view = visibleRect(this.vp, this.width, this.height, this.cappedScale === null ? REFRESH_MARGIN : 0);
		const stale = this.cappedScale !== null && this.cappedScale !== this.vp.scale;
		if (stale || needsWindowRefresh(this.covered, view)) this.render({ anchorId: this.settleAnchor(), animate: false });
	}

	/** Anchor point of a placed node; the focus-mode root counts as a node on its branch's side. */
	private anchorOf(p: NodePlacement): Point {
		if (this.model?.direction === "down") return anchorPoint(p, "down");
		return anchorPoint(p, p.id === this.layoutRoot && this.focusLook ? this.focusLook.side : p.side);
	}

	/**
	 * The node that must not move on screen when sizes settle (plan 3.4): the selection while it is on
	 * screen, else the on-screen node nearest the middle. Anchoring on an off-screen selection would
	 * shift what the user is looking at.
	 */
	private settleAnchor(): string | null {
		const primary = this.model?.primary ?? null;
		const lay = this.lay;
		if (!lay) return primary;
		return pickAnchor(lay.nodes, this.views.keys(), primary, visibleRect(this.vp, this.width, this.height, 0)) ?? primary;
	}

	private scheduleFrame(): void {
		if (this.frame !== null || this.destroyed) return;
		this.frame = this.win.requestAnimationFrame(() => {
			this.frame = null;
			this.onFrame();
		});
	}

	/** Settle rich nodes whose rendering finished or resized, and move the DOM window after a pan. */
	private onFrame(): void {
		if (this.destroyed || !this.model) return;
		let changed = false;
		// whether sizes can be read this frame; asked once, at the first node to read
		let open: boolean | null = null;
		if (this.settleIds.size > 0) {
			const ids = [...this.settleIds];
			this.settleIds.clear();
			for (const id of ids) {
				const view = this.views.get(id);
				const item = this.items.get(id);
				if (!view || !item || !view.ready || view.key !== item.key || this.isEditing(id)) continue;
				open ??= this.gate.canMeasure();
				// the gate re-measures once it can; a rich node that resized also reports again
				if (!open) break;
				const size = this.readSize(view, item);
				if (!size) continue;
				const old = this.sizes.get(item.key);
				if (!old || !old.real || old.width !== size.width || old.height !== size.height) {
					this.sizes.setReal(item.key, size);
					const placed = this.lay?.nodes.get(id);
					if (!placed || placed.width !== size.width || placed.height !== size.height) changed = true;
				}
			}
		}
		if (open === false) this.awaitMeasure();
		const windowCheck = this.windowCheck;
		this.windowCheck = false;
		if (changed) {
			this.renderSettled();
		} else if (windowCheck) {
			this.refreshWindowNow();
		}
	}

	// ---- editing ------------------------------------------------------------

	private makeHandle(state: EditState): EditorHandle {
		const editor = state.el;
		const read = (): TextSel => {
			const sel = this.getEditorSelection(editor);
			return { text: editor.textContent ?? "", from: sel.from, to: sel.to };
		};
		const write = (s: TextSel) => {
			editor.textContent = s.text;
			this.setEditorSelection(editor, s.from, s.to);
			this.onEditInput(state);
		};
		return {
			element: editor,
			getText: () => editor.textContent ?? "",
			getSelection: () => this.getEditorSelection(editor),
			insertText: (text: string) => write(insertAt(read(), text)),
			setText: (text: string, caret: number) => {
				const at = Math.max(0, Math.min(caret, text.length));
				write({ text, from: at, to: at });
			},
			toggleWrap: (marker: string) => write(toggleWrapText(read(), marker)),
			isComposing: () => state.composing,
		};
	}

	private onEditInput(state: EditState): void {
		if (this.edit !== state || this.destroyed) return;
		this.measureEditor(state);
		this.render({ anchorId: state.id, animate: false });
		this.revealEditor(state);
		this.events.editInput(state.id, state.el.textContent ?? "");
	}

	/** Pan just enough to bring the edited node back on screen (spec 3.1). */
	private revealEditor(state: EditState): void {
		if (this.edit !== state || this.destroyed) return;
		const p = this.lay?.nodes.get(state.id);
		if (!p) return;
		const next = revealRect(this.vp, p, this.area(), REVEAL_PAD);
		if (next === this.vp) return;
		this.setViewport(next);
		this.refreshWindowNow();
	}

	private measureEditor(state: EditState): void {
		const item = this.items.get(state.id);
		if (!item) return;
		state.size = boxSize(state.el.offsetWidth, Math.max(state.el.offsetHeight, 1), item.font, this.model?.nodeMaxWidth ?? 800);
	}

	private getEditorSelection(editor: HTMLElement): { from: number; to: number } {
		const len = (editor.textContent ?? "").length;
		const sel = this.doc.getSelection();
		if (!sel || sel.rangeCount === 0) return { from: len, to: len };
		const range = sel.getRangeAt(0);
		if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return { from: len, to: len };
		const offset = (node: Node, off: number) => {
			const r = this.doc.createRange();
			r.setStart(editor, 0);
			r.setEnd(node, off);
			return r.toString().length;
		};
		return { from: offset(range.startContainer, range.startOffset), to: offset(range.endContainer, range.endOffset) };
	}

	private setEditorSelection(editor: HTMLElement, from: number, to: number): void {
		const sel = this.doc.getSelection();
		if (!sel) return;
		const locate = (target: number): [Node, number] => {
			const walker = this.doc.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
			let seen = 0;
			let last: Text | null = null;
			for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
				const t = n as Text;
				if (seen + t.length >= target) return [t, target - seen];
				seen += t.length;
				last = t;
			}
			return last ? [last, last.length] : [editor, 0];
		};
		const [a, ao] = locate(from);
		const [b, bo] = locate(to);
		const range = this.doc.createRange();
		range.setStart(a, ao);
		range.setEnd(b, bo);
		sel.removeAllRanges();
		sel.addRange(range);
	}

	// ---- input --------------------------------------------------------------

	private inEditor(target: EventTarget | null): boolean {
		return this.edit !== null && isNode(target) && this.edit.el.contains(target);
	}

	private targetOf(target: EventTarget | null): Target {
		if (isElement(target)) {
			const el = target.closest(`.${DOM.node}`);
			const id = el?.getAttribute(DOM.nodeIdAttr);
			if (el && id && this.canvas.contains(el) && this.items.has(id)) return { kind: "node", id };
			// a brace is its summary, a label pill its framed node (spec 5.15)
			const brace = target.closest(`.${DOM.summaryBraceHit}`)?.getAttribute(DOM.summaryAttr);
			if (brace && this.canvas.contains(target) && this.items.has(brace)) return { kind: "node", id: brace };
			const label = target.closest(`.${DOM.frameLabel}`)?.getAttribute(DOM.nodeIdAttr);
			if (label && this.canvas.contains(target) && this.items.has(label)) return { kind: "node", id: label };
		}
		return { kind: "background" };
	}

	private mods(e: MouseEvent): Modifiers {
		return {
			mod: Platform.isMacOS ? e.metaKey : e.ctrlKey,
			shift: e.shiftKey,
			alt: e.altKey,
			ctrl: e.ctrlKey,
		};
	}

	private input(e: PointerEvent, target: Target): PointerInput {
		const rect = this.gestureRect ?? this.rootEl.getBoundingClientRect();
		return {
			id: e.pointerId,
			type: e.pointerType === "touch" ? "touch" : e.pointerType === "pen" ? "pen" : "mouse",
			button: e.button,
			x: e.clientX - rect.left,
			y: e.clientY - rect.top,
			time: e.timeStamp,
			target,
			mods: this.mods(e),
			detail: e.detail,
		};
	}

	private onPointerDown(e: PointerEvent): void {
		if (this.inEditor(e.target)) return;
		this.taskDown = null;
		this.cardDown = null;
		this.markerDown = null;
		this.labelDown = null;
		// presenting (spec 5.13): collapse handles toggle the presentation's folds; everything else on a
		// node (links, cards, checkboxes) is a click on that node, and drags pan
		if (this.present) {
			this.stopFlight();
			if (this.collapseHandle(e.target) && e.button === 0 && !this.gestures.busy) {
				e.preventDefault();
				e.stopPropagation();
				this.toggleDown = e.pointerId;
				return;
			}
			if (!this.gestures.busy) this.gestureRect = this.rootEl.getBoundingClientRect();
			this.linkDown = null;
			this.lastEvent = e;
			if (e.button === 1) e.preventDefault();
			this.gestures.down(this.input(e, this.targetOf(e.target)));
			return;
		}
		// the collapse dot and the count pill toggle on click; they never select or drag
		if (this.collapseHandle(e.target) && e.button === 0 && !this.gestures.busy) {
			e.preventDefault();
			e.stopPropagation();
			this.toggleDown = e.pointerId;
			return;
		}
		// so does a task checkbox (spec 5.9): no selection, editing, drag or box select, mouse or touch
		if (this.taskHandle(e.target) && e.button === 0 && !this.gestures.busy) {
			e.preventDefault();
			e.stopPropagation();
			this.taskDown = e.pointerId;
			return;
		}
		// and a map card (spec 5.10), which opens its map on click, read-only maps included
		if (this.cardOf(e.target) && e.button === 0 && !this.gestures.busy) {
			e.preventDefault();
			e.stopPropagation();
			this.cardDown = e.pointerId;
			return;
		}
		if (!this.gestures.busy) {
			this.gestureRect = this.rootEl.getBoundingClientRect();
			this.setAnimating(false);
		}
		const target = this.targetOf(e.target);
		const link = isElement(e.target) ? e.target.closest("a") : null;
		this.linkDown = link && target.kind === "node" ? { pointerId: e.pointerId, href: link.getAttribute("data-href") ?? link.getAttribute("href") ?? "" } : null;
		// a marker (spec 5.14): a click opens the palette, a drag still moves the node; read-only maps click the node
		const onMarker = isElement(e.target) && e.target.closest(`.${DOM.nodeMarker}`) !== null;
		this.markerDown = onMarker && target.kind === "node" && this.model?.readOnly !== true && e.button === 0 ? e.pointerId : null;
		const onLabel = isElement(e.target) && e.target.closest(`.${DOM.frameLabel}`) !== null;
		this.labelDown = onLabel && target.kind === "node" && this.model?.readOnly !== true && e.button === 0 ? e.pointerId : null;
		this.lastEvent = e;
		// no middle-click autoscroll
		if (e.button === 1) e.preventDefault();
		this.gestures.down(this.input(e, target));
	}

	private onPointer(e: PointerEvent, kind: "move" | "up" | "cancel"): void {
		if (!this.gestures.busy) return;
		this.lastEvent = e;
		const p = this.input(e, this.targetOf(e.target));
		if (kind === "move") this.gestures.move(p);
		else if (kind === "up") this.gestures.up(p);
		else this.gestures.cancel(p);
		if (!this.gestures.busy) {
			this.gestureRect = null;
			this.rootEl.removeClass(CLS.panning);
		}
	}

	wheelPan = false;

	private onWheel(e: WheelEvent): void {
		const zoomKey = e.ctrlKey || (Platform.isMacOS && e.metaKey);
		// a read-only map leaves the plain wheel to the note around it (spec 5.10)
		if (!zoomKey && this.model?.readOnly && !this.wheelPan) return;
		e.preventDefault();
		const action = wheelAction(e.deltaX, e.deltaY, e.deltaMode, zoomKey, e.shiftKey);
		if ("zoom" in action) {
			const rect = this.rootEl.getBoundingClientRect();
			this.zoomBy(action.zoom, { x: e.clientX - rect.left, y: e.clientY - rect.top });
		} else {
			this.panBy(action.dx, action.dy);
		}
	}

	private onContextMenu(e: MouseEvent): void {
		if (this.present) {
			e.preventDefault();
			return;
		}
		if (this.inEditor(e.target) || this.model?.readOnly) return;
		e.preventDefault();
		const id = this.gestures.nativeContextMenu(this.targetOf(e.target));
		if (id) this.events.contextMenu(id, { x: e.clientX, y: e.clientY });
	}

	/** The pointer entered an internal link of a node: the controller hands it to the page preview. */
	private onLinkHover(e: MouseEvent): void {
		if (this.present || this.inEditor(e.target) || !isElement(e.target)) return;
		const link = e.target.closest<HTMLElement>("a.internal-link");
		if (!link || !this.canvas.contains(link) || !this.events.linkHover) return;
		const href = link.getAttribute("data-href") ?? link.getAttribute("href") ?? "";
		if (href) this.events.linkHover(href, link, e);
	}

	private collapseHandle(target: EventTarget | null): boolean {
		return isElement(target) && target.closest(`.${CLS.toggle}, .${CLS.badge}`) !== null;
	}

	private taskHandle(target: EventTarget | null): boolean {
		return isElement(target) && target.closest(`.${DOM.taskCheckbox}`) !== null;
	}

	/** The map card under `target`, if any. */
	private cardOf(target: EventTarget | null): HTMLElement | null {
		const el = isElement(target) ? target.closest<HTMLElement>(`.${DOM.mapCard}`) : null;
		return el && this.canvas.contains(el) ? el : null;
	}

	private onNativeClick(e: MouseEvent): void {
		if (this.inEditor(e.target)) return;
		// presenting (spec 5.13): links, cards and checkboxes do nothing natively; collapse handles toggle
		if (this.present) {
			if (isNode(e.target) && this.canvas.contains(e.target)) e.preventDefault();
			if (this.collapseHandle(e.target)) {
				const t = this.targetOf(e.target);
				if (this.toggleDown !== null && t.kind === "node" && e.button === 0) this.events.toggleCollapse?.(t.id);
				this.toggleDown = null;
			}
			return;
		}
		const card = this.cardOf(e.target);
		if (card) {
			e.preventDefault();
			const down = this.cardDown !== null;
			this.cardDown = null;
			const link = card.getAttribute(DOM.mapCardLink);
			if (down && e.button === 0 && link) this.events.cardClick?.(link, e);
			return;
		}
		if (this.taskHandle(e.target)) {
			e.preventDefault();
			const t = this.targetOf(e.target);
			const down = this.taskDown !== null;
			this.taskDown = null;
			if (down && t.kind === "node" && e.button === 0 && this.model?.readOnly !== true) this.events.taskToggle?.(t.id);
			return;
		}
		if (this.collapseHandle(e.target)) {
			e.preventDefault();
			const t = this.targetOf(e.target);
			if (this.toggleDown !== null && t.kind === "node") this.events.toggleCollapse?.(t.id);
			this.toggleDown = null;
			return;
		}
		const link = isElement(e.target) ? e.target.closest("a") : null;
		if (link && this.canvas.contains(link)) e.preventDefault();
	}

	private gestureSink(): GestureSink {
		const clientPoint = (p: Point): Point => {
			const rect = this.gestureRect ?? this.rootEl.getBoundingClientRect();
			return { x: p.x + rect.left, y: p.y + rect.top };
		};
		return {
			click: (target, mods) => {
				// presenting (spec 5.13): a node click jumps there, links included; the background does nothing
				if (this.present) {
					if (target.kind === "node") this.events.presentClick?.(target.id);
					return;
				}
				if (target.kind === "background") {
					this.events.backgroundClick();
					return;
				}
				const link = this.linkDown;
				const evt = this.lastEvent;
				if (link && evt && link.pointerId === evt.pointerId && link.href) {
					this.events.linkClick(link.href, evt);
					return;
				}
				const marker = this.markerDown;
				this.markerDown = null;
				if (marker !== null && evt && marker === evt.pointerId && !mods.mod && !mods.shift && this.events.markerClick) {
					this.events.markerClick(target.id);
					return;
				}
				this.events.nodeClick(target.id, mods);
			},
			doubleClick: (id) => {
				// on a frame's label pill: edit the label instead of the node (spec 5.15)
				const label = this.labelDown;
				const evt = this.lastEvent;
				if (label !== null && evt && label === evt.pointerId && this.events.frameLabelDoubleClick) {
					this.events.frameLabelDoubleClick(id);
					return;
				}
				this.events.nodeDoubleClick(id);
			},
			contextMenu: (id, at) => this.events.contextMenu(id, clientPoint(at)),
			panBy: (dx, dy) => {
				this.rootEl.addClass(CLS.panning);
				this.panBy(dx, dy);
			},
			zoomAt: (factor, at) => this.zoomBy(factor, at),
			capture: (pointerId) => {
				try {
					this.rootEl.setPointerCapture(pointerId);
				} catch {
					// the pointer is already gone
				}
			},
			boxUpdate: (r) => this.drawBox(r),
			boxEnd: (r, additive) => {
				this.clearBox();
				const lay = this.lay;
				if (!lay) return;
				const a = toWorld(this.vp, { x: r.x0, y: r.y0 });
				const b = toWorld(this.vp, { x: r.x1, y: r.y1 });
				this.events.boxSelect(boxHits(lay.nodes, { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y }), additive);
			},
			boxCancel: () => this.clearBox(),
			dragStart: (id, at) => this.dragStart(id, at),
			dragMove: (at, mods) => this.dragMove(at, mods),
			dragEnd: (at, mods) => {
				this.dragMove(at, mods);
				this.dragDrop(mods);
			},
			dragCancel: () => this.dragClear(),
			swipe: (dir) => this.events.swipe?.(dir),
		};
	}

	private drawBox(r: BoxRect): void {
		if (!this.box) {
			this.box = this.rootEl.createDiv({ cls: CLS.box });
			this.rootEl.addClass(DOM.boxSelecting);
		}
		this.box.style.setProperty("transform", `translate(${r.x0}px, ${r.y0}px)`);
		this.box.style.setProperty("width", `${r.x1 - r.x0}px`);
		this.box.style.setProperty("height", `${r.y1 - r.y0}px`);
	}

	private clearBox(): void {
		this.box?.remove();
		this.box = null;
		this.rootEl.removeClass(DOM.boxSelecting);
	}

	// ---- node drag (spec 4.1, drag feedback) ---------------------------------

	private dragStart(id: string, at: Point): void {
		const model = this.model;
		const frozen = this.lay;
		const p = frozen?.nodes.get(id);
		if (!model || !frozen || !p) return;
		const ids = model.selection.includes(id) ? model.selection.filter((s) => this.items.has(s)) : [id];
		const exclude = new Set<string>();
		const stack = [...ids];
		while (stack.length > 0) {
			const cur = stack.pop() as string;
			if (exclude.has(cur)) continue;
			exclude.add(cur);
			for (const k of this.items.get(cur)?.kids ?? []) stack.push(k);
		}
		const world = toWorld(this.vp, at);
		const ghost = this.makeGhost(id, p, ids.length);
		for (const s of ids) this.views.get(s)?.el.addClass(CLS.dragging);
		for (const s of exclude) this.views.get(s)?.el.addClass(CLS.dragSource);
		const indicator = this.canvas.createDiv({ cls: [CLS.drop, "is-hidden"] });
		const connector = this.rootEl.createSvg("svg", { cls: CLS.connector });
		connector.setAttr("aria-hidden", "true");
		const line = connector.createSvg("line");
		this.rootEl.addClass(CLS.nodeDragging);
		this.drag = {
			ids,
			grabbed: id,
			exclude,
			frozen,
			grab: { x: world.x - p.x, y: world.y - p.y },
			ghost,
			indicator,
			connector,
			line,
			target: null,
			copy: false,
			key: "",
			preview: null,
			parentId: null,
		};
	}

	/** A translucent copy of the grabbed node's card: same level look and branch colour (spec 4.1). */
	private makeGhost(id: string, p: NodePlacement, count: number): HTMLElement {
		const ghost = this.rootEl.createDiv({ cls: CLS.ghost });
		ghost.style.setProperty("width", `${p.width}px`);
		ghost.style.setProperty("height", `${p.height}px`);
		const card = ghost.createDiv({ cls: CLS.ghostCard });
		const view = this.views.get(id);
		if (view) {
			// computed styles: the card looks like the node without carrying the node's class (e2e counts nodes)
			const cs = this.win.getComputedStyle(view.el);
			for (const prop of GHOST_STYLE) card.style.setProperty(prop, cs.getPropertyValue(prop));
			card.appendChild(view.content.cloneNode(true));
		} else {
			const item = this.items.get(id);
			if (item?.cards) card.replaceChildren(...this.cardNodes(item.drawn, item.cards, card));
			else card.textContent = item?.shown ?? "";
		}
		if (count > 1) ghost.createSpan({ cls: CLS.ghostCount, text: String(count) });
		return ghost;
	}

	private dragMove(at: Point, mods?: Modifiers): void {
		const d = this.drag;
		if (!d) return;
		this.dragAt = at;
		// Ctrl at release copies (spec 4.1): show it while dragging.
		if (mods) {
			d.copy = mods.ctrl;
			d.ghost.toggleClass("is-copy", mods.ctrl);
		}
		this.dragTarget(at);
		this.dragScroll();
	}

	/** Pan while the pointer is near an edge of the map, one step per frame. */
	private dragScroll(): void {
		const step = (): { dx: number; dy: number } | null => {
			const at = this.dragAt;
			if (!this.drag || !at || this.destroyed) return null;
			const rect = this.gestureRect ?? this.rootEl.getBoundingClientRect();
			const d = edgeScroll(at, { width: rect.width, height: rect.height });
			return d.dx === 0 && d.dy === 0 ? null : d;
		};
		const tick = (): void => {
			this.dragFrame = null;
			const d = step();
			const at = this.dragAt;
			if (!d || !at) return;
			this.panBy(d.dx, d.dy);
			this.dragTarget(at);
			this.dragFrame = this.win.requestAnimationFrame(tick);
		};
		if (this.dragFrame === null && step()) this.dragFrame = this.win.requestAnimationFrame(tick);
	}

	/** Ghost position, drop target, snap preview, placeholder and connector for the pointer at `at`. */
	private dragTarget(at: Point): void {
		const d = this.drag;
		if (!d) return;
		const { scale } = this.vp;
		const gx = at.x - d.grab.x * scale;
		const gy = at.y - d.grab.y * scale;
		d.ghost.style.setProperty("transform", `translate(${r2(gx)}px, ${r2(gy)}px) scale(${scale})`);
		d.ghost.style.setProperty("--mapdown-ghost-scale", String(scale));

		// hit-test the layout from drag start: siblings making room never change the target
		const world = toWorld(this.vp, at);
		const hit = hitTest(d.frozen.nodes, world, d.exclude);
		const isDown = (this.focusLook?.side ?? this.model?.direction) === "down";
		const target = hit && this.items.has(hit.id) ? { id: hit.id, place: dropPlace(hit, world, hit.id === this.layoutRoot, isDown) } : null;
		const key = target ? `${target.id}|${target.place}|${d.copy ? "copy" : "move"}` : "";
		if (key !== d.key) {
			d.key = key;
			d.preview = target ? { ids: d.ids, targetId: target.id, place: target.place, copy: d.copy } : null;
			d.parentId = null;
			this.rootEl.toggleClass(CLS.dropPreview, d.preview !== null);
			this.render({ anchorId: null, animate: true });
			this.setDropParent(d.parentId);
		}
		const ph = d.preview ? this.lay?.nodes.get(phantomId(d.grabbed)) : undefined;
		d.target = ph ? target : null;
		d.ghost.toggleClass("is-invalid", !d.target);
		if (!d.target || !ph) {
			d.indicator.removeClass("is-before", "is-after", "is-child");
			d.indicator.addClass("is-hidden");
			d.connector.addClass("is-hidden");
			return;
		}
		const wasHidden = d.indicator.hasClass("is-hidden");
		d.indicator.removeClass("is-hidden", "is-before", "is-after", "is-child");
		d.indicator.addClass(`is-${d.target.place}`);
		const color = this.colors.get(phantomId(d.grabbed)) ?? "";
		if (color) d.indicator.style.setProperty("--mapdown-branch-color", color);
		else d.indicator.style.removeProperty("--mapdown-branch-color");
		// the placeholder is where the node lands: the grabbed node's place in the preview layout
		d.indicator.toggleClass("is-placing", wasHidden);
		d.indicator.style.setProperty("transform", `translate(${r2(ph.x)}px, ${r2(ph.y)}px)`);
		d.indicator.style.setProperty("width", `${r2(ph.width)}px`);
		d.indicator.style.setProperty("height", `${r2(ph.height)}px`);
		if (wasHidden) {
			void d.indicator.offsetWidth; // appear in place; glide only between drop places
			d.indicator.removeClass("is-placing");
		}
		// faint line from the ghost card to the placeholder (screen space)
		const ends = connectorEnds(
			{ x: gx, y: gy, width: ph.width * scale, height: ph.height * scale },
			{ x: ph.x * scale + this.vp.x, y: ph.y * scale + this.vp.y, width: ph.width * scale, height: ph.height * scale },
		);
		d.connector.toggleClass("is-hidden", ends === null);
		if (ends) {
			d.line.setAttribute("x1", String(r2(ends.from.x)));
			d.line.setAttribute("y1", String(r2(ends.from.y)));
			d.line.setAttribute("x2", String(r2(ends.to.x)));
			d.line.setAttribute("y2", String(r2(ends.to.y)));
			if (color) d.line.setAttribute("stroke", color);
			else d.line.removeAttribute("stroke");
		}
	}

	private setDropParent(id: string | null): void {
		for (const el of this.canvas.querySelectorAll(`.${CLS.dropParent}`)) el.removeClass(CLS.dropParent);
		if (id) this.views.get(id)?.el.addClass(CLS.dropParent);
	}

	/**
	 * Release: the moved node starts at the ghost and glides to the placeholder in the update the drop
	 * causes. The preview layout equals that update's layout, so nothing else moves.
	 */
	private dragDrop(mods: Modifiers): void {
		const d = this.drag;
		if (!d) return;
		const target = d.target;
		const { scale } = this.vp;
		const at = this.dragAt;
		const from = at ? toWorld(this.vp, { x: at.x - d.grab.x * scale, y: at.y - d.grab.y * scale }) : null;
		this.dragClear(false);
		this.dragAt = null;
		if (!target) {
			if (d.key !== "") this.render({ anchorId: null, animate: true });
			return;
		}
		// a copy gets new ids: it fades in at the placeholder instead
		this.dropFlight = from && !mods.ctrl ? { id: d.grabbed, from } : null;
		const before = this.lay;
		this.events.drop(d.ids, target.id, target.place, mods.ctrl);
		this.dropFlight = null;
		// nothing changed (read-only view, no-op move): slide back to the map without the preview
		if (this.lay === before && !this.destroyed) this.render({ anchorId: null, animate: true });
	}

	/** Before the update after a drop: put the moved node (and its subtree) at the ghost, without transition. */
	private startFlight(flight: DropFlight): void {
		const view = this.views.get(flight.id);
		if (!view || Number.isNaN(view.x)) return;
		// the dashed edges become the real ones (same curve: the preview is the final layout)
		for (const [key, pv] of [...this.paths]) {
			if (!isPhantom(key)) continue;
			this.paths.delete(key);
			const id = realId(key);
			const prev = this.paths.get(id);
			prev?.el.remove();
			pv.el.removeClass(CLS.dropEdge);
			pv.drop = false;
			this.paths.set(id, pv);
		}
		this.setAnimating(false);
		const dx = Math.round(flight.from.x) - view.x;
		const dy = Math.round(flight.from.y) - view.y;
		const stack = [flight.id];
		while (stack.length > 0) {
			const id = stack.pop() as string;
			const v = this.views.get(id);
			if (v && !Number.isNaN(v.x)) {
				v.x += dx;
				v.y += dy;
				v.el.style.setProperty("transform", `translate(${v.x}px, ${v.y}px)`);
			}
			for (const k of this.items.get(id)?.kids ?? []) stack.push(k);
		}
		void view.el.offsetWidth; // commit the start position before the transition starts
	}

	/** Ends a drag; `restore` lays the map out again without the preview. */
	private dragClear(restore = true): void {
		const d = this.drag;
		if (this.dragFrame !== null) this.win.cancelAnimationFrame(this.dragFrame);
		this.dragFrame = null;
		if (!d) {
			this.dragAt = null;
			return;
		}
		this.drag = null;
		d.ghost.remove();
		d.indicator.remove();
		d.connector.remove();
		this.rootEl.removeClass(CLS.nodeDragging, CLS.dropPreview);
		this.setDropParent(null);
		for (const s of d.ids) this.views.get(s)?.el.removeClass(CLS.dragging);
		for (const s of d.exclude) this.views.get(s)?.el.removeClass(CLS.dragSource);
		if (restore) {
			this.dragAt = null;
			if (d.key !== "") this.render({ anchorId: null, animate: true });
		}
	}

	// ---- timers -------------------------------------------------------------

	private setTimer(fn: () => void, ms: number): number {
		const h = this.win.setTimeout(() => {
			this.timers.delete(h);
			if (!this.destroyed) fn();
		}, ms);
		this.timers.add(h);
		return h;
	}

	private clearTimer(h: number): void {
		this.win.clearTimeout(h);
		this.timers.delete(h);
	}
}

/** Size-cache key of a node's content at `font`. */
/** What a node draws, cards and their labels included (part of its size key). */
function drawnKey(item: Item): string {
	return item.cards ? `${item.drawn}\u0001${item.cards.map((c) => c.label).join("\u0001")}` : item.shown;
}

function contentKey(node: MapNode, plain: boolean, shown: string, decor: NodeDecor | null, font: NodeFont, maxWidth: number): string {
	return sizeKey((plain ? "p" : "r") + node.kind[0] + (node.text === "" ? "\u0000" : "") + decorKey(decor) + shown, font, maxWidth);
}

/** What the ghost card copies from the grabbed node's computed style. */
const GHOST_STYLE = [
	"box-sizing",
	"padding-top",
	"padding-right",
	"padding-bottom",
	"padding-left",
	"border-top",
	"border-right",
	"border-bottom",
	"border-left",
	"border-radius",
	"background-color",
	"background-image",
	"box-shadow",
	"color",
	"font-family",
	"font-size",
	"font-weight",
	"font-style",
	"line-height",
	"text-align",
	"white-space",
	"overflow-wrap",
	"word-break",
] as const;

function r2(n: number): number {
	return Math.round(n * 100) / 100;
}

function findNode(root: MapNode, id: string): MapNode | null {
	const stack = [root];
	while (stack.length > 0) {
		const n = stack.pop() as MapNode;
		if (n.id === id) return n;
		for (const c of n.children) stack.push(c);
	}
	return null;
}

function depthOf(root: MapNode, id: string): number {
	const stack: { n: MapNode; d: number }[] = [{ n: root, d: 0 }];
	while (stack.length > 0) {
		const { n, d } = stack.pop() as { n: MapNode; d: number };
		if (n.id === id) return d;
		for (const c of n.children) stack.push({ n: c, d: d + 1 });
	}
	return 0;
}
