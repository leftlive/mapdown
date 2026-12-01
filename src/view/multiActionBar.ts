// One desktop toolbar, opened by right click or shown above a multiple
// selection. On touch, this renders the long-press menus.
// Following pan and zoom never lays the map out again: the selection's box is
// taken from the last layout (world units) when the map is drawn, and a pan or
// zoom only maps that box to the screen and moves the bar, at most once a
// frame. The available area (spec 5.1) is measured when the map is drawn, not
// while it moves. While a box selection or a node drag is under way the map
// layer carries a class and styles.css hides the bar.

import { setIcon } from "obsidian";
import { t } from "../i18n.ts";
import type { Point } from "../core/types.ts";
import { DOM } from "./contract.ts";
import { isNode } from "./domSafe.ts";
import type { MapView } from "./MapView.ts";
import { setIconFrom } from "./icons.ts";
import { isMultiSelection, multiActionEnabled, MULTI_ACTIONS, SINGLE_ACTIONS } from "./multiActions.ts";
import { barPosition, intersects, screenArea, screenRect, type Rect } from "./viewport.ts";

/** Space between the bar and the selection, and between the bar and the edges of the available area. */
const GAP = 8;
const SHOWN = "is-shown";
const TOUCH_ACTIONS = ["add-child", "delete", "focus", "insert-image", "markers", "summary", "frame"];

/**
 * One button per multi-selection action in `parent`, in table order. A click runs the action's command
 * after `before` (which may close a menu). Pressing a button keeps the keyboard focus where it is.
 */
export function addMultiButtons(
	parent: HTMLElement,
	view: Pick<MapView, "run" | "openMarkers">,
	signal: AbortSignal,
	before?: () => boolean,
	actions = MULTI_ACTIONS,
): Map<string, HTMLButtonElement> {
	const out = new Map<string, HTMLButtonElement>();
	for (const a of actions) {
		const label = t(a.label);
		const b = parent.createEl("button", { cls: "clickable-icon", attr: { [DOM.actionAttr]: a.action, "aria-label": label } });
		setIconFrom(b, a.icon);
		if (a.icon === "smile-plus" && !b.querySelector("svg")) setIcon(b, "smile");
		b.addEventListener("pointerdown", (e) => e.preventDefault(), { signal });
		b.addEventListener("click", (e) => {
			e.preventDefault();
			// the palette goes below the bar (spec 5.14); read where it is before a menu closes
			const below = a.opensPalette && !parent.hasClass(DOM.nodeMenu) ? parent.getBoundingClientRect() : null;
			if (before?.() === false) return;
			if (below) view.openMarkers({ below });
			else view.run(a.command);
		}, { signal });
		out.set(a.action, b);
	}
	return out;
}

/** Greys the buttons that cannot apply to the selection now ("summary" off unless it is adjacent siblings, spec 5.15). */
export function enableMultiButtons(buttons: ReadonlyMap<string, HTMLButtonElement>, view: Pick<MapView, "summaryFits">): void {
	const siblings = view.summaryFits();
	for (const a of MULTI_ACTIONS) {
		const b = buttons.get(a.action);
		if (!b) continue;
		const ok = multiActionEnabled(a, siblings);
		b.disabled = !ok;
		b.toggleClass("is-disabled", !ok);
	}
}

export class MultiActionBar {
	private readonly parent: HTMLElement;
	private readonly view: MapView;
	private readonly floating: boolean;
	private readonly bar: HTMLElement;
	private context: { id: string; at: Point; ids: readonly string[] } | null = null;
	private readonly abort = new AbortController();
	private frame: number | null = null;
	/** Selection box in world units and the available area, from the last time the map was drawn. */
	private box: Rect | null = null;
	private area: Rect | null = null;
	private bounds = screenArea(0, 0);
	private covers: Rect[] = [];
	private size = { width: 0, height: 0 };
	private readonly buttons: Map<string, HTMLButtonElement>;

	constructor(parent: HTMLElement, view: MapView, floating: boolean) {
		this.parent = parent;
		this.view = view;
		this.floating = floating;
		this.bar = parent.createDiv({ cls: floating ? DOM.multiBar : DOM.nodeMenu });
		if (!floating) this.bar.hide();
		const actions = [...SINGLE_ACTIONS, ...MULTI_ACTIONS];
		this.buttons = addMultiButtons(this.bar, view, this.abort.signal, () => {
			const current = this.context;
			this.hideMenu();
			return !current || current.ids === this.view.session.view.selection.ids;
		}, actions);
	}

	get isMenuOpen(): boolean {
		return this.context !== null;
	}

	/** A press on the toolbar must not close it before its click handler runs. */
	ownsTarget(target: EventTarget | null): boolean {
		return isNode(target) && this.bar.contains(target);
	}

	update(): void {
		this.area = null;
		this.size.width = 0;
		const ids = this.view.session.view.selection.ids;
		if (this.context?.ids !== ids) this.context = null;
		const multi = isMultiSelection(ids);
		const shown = this.view.canEdit() && !this.view.isEditing() && (this.isMenuOpen || this.floating && multi);
		this.bar.toggleClass(SHOWN, shown);
		this.bar.toggleClass("is-contextual", this.isMenuOpen);
		if (!this.floating) {
			this.bar.toggleClass(DOM.nodeMenu, !multi);
			this.bar.toggleClass(DOM.multiMenu, multi);
			this.bar.toggle(shown);
		}
		if (!shown) return;
		for (const [action, button] of this.buttons) {
			const single = SINGLE_ACTIONS.some((a) => a.action === action);
			button.toggle(multi ? !single : this.floating || TOUCH_ACTIONS.includes(action));
		}
		enableMultiButtons(this.buttons, this.view);
		this.follow();
	}

	/** Pan or zoom: project the toolbar anchor through the current viewport. */
	follow(): void {
		if (this.frame !== null || !this.bar.hasClass(SHOWN)) return;
		this.frame = this.parent.win.requestAnimationFrame(() => {
			this.frame = null;
			this.place();
		});
	}

	showMenu(id: string, at: Point): void {
		const { left, top } = this.parent.getBoundingClientRect();
		this.context = { id, at: { x: at.x - left, y: at.y - top }, ids: this.view.session.view.selection.ids };
		this.update();
	}

	hideMenu(): void {
		if (this.context === null) return;
		this.context = null;
		this.update();
	}

	destroy(): void {
		this.abort.abort();
		if (this.frame !== null) this.parent.win.cancelAnimationFrame(this.frame);
		this.bar.remove();
	}

	private place(): void {
		const bar = this.bar;
		if (!bar.hasClass(SHOWN)) return;
		const context = this.context;
		if (!this.floating && context) {
			let { x, y } = context.at;
			if (bar.hasClass(DOM.nodeMenu)) {
				const id = context.id;
				const node = this.view.renderer?.nodeElement(id)?.getBoundingClientRect();
				if (node) {
					const pane = this.parent.getBoundingClientRect();
					x = (this.view.nodeSide(id) === "left" ? node.left - bar.offsetWidth - GAP : node.right + GAP) - pane.left;
					y = node.top - pane.top;
				}
			} else {
				x += 4;
				y += 4;
			}
			x = Math.max(0, Math.min(x, this.parent.clientWidth - bar.offsetWidth));
			y = Math.max(0, Math.min(y, this.parent.clientHeight - bar.offsetHeight));
			bar.setCssStyles({ left: `${x}px`, top: `${y}px` });
			return;
		}
		const r = this.view.renderer;
		if (!r) return;
		if (this.area === null) {
			this.box = context ? r.layoutSnapshot()?.nodes.get(context.id) ?? null : this.selectionBox();
			this.covers = [];
			this.area = r.usableArea(this.covers);
			this.bounds = screenArea(this.parent.clientWidth, this.parent.clientHeight);
		}
		if (!this.size.width) {
			bar.style.removeProperty("max-width");
			this.size = { width: bar.offsetWidth, height: bar.offsetHeight };
			if (!this.size.width) return; // CSS hides the bar during a gesture.
		}
		const box = this.box && screenRect(r.viewport, this.box);
		const offscreen = context && (!box || !intersects(box, this.bounds));
		bar.style.visibility = offscreen ? "hidden" : "";
		if (offscreen) return;
		let p = barPosition(box, this.size, this.bounds, GAP);
		let maxWidth = "";
		if (this.covers.some((cover) => intersects(cover, { ...p, ...this.size }))) {
			const width = Math.max(1, this.area.width - 2 * GAP);
			p = barPosition(box, { ...this.size, width: Math.min(width, this.size.width) }, this.area, GAP, this.bounds);
			maxWidth = `${width}px`;
		}
		bar.setCssStyles({ left: `${p.x}px`, top: `${p.y}px`, maxWidth });
	}

	/** Bounding box (world) of the selected nodes that are laid out; one lookup per selected node. */
	private selectionBox(): Rect | null {
		const nodes = this.view.renderer?.layoutSnapshot()?.nodes;
		if (!nodes) return null;
		let x0 = Infinity;
		let y0 = Infinity;
		let x1 = -Infinity;
		let y1 = -Infinity;
		for (const id of this.view.session.view.selection.ids) {
			const p = nodes.get(id);
			if (!p) continue;
			x0 = Math.min(x0, p.x);
			y0 = Math.min(y0, p.y);
			x1 = Math.max(x1, p.x + p.width);
			y1 = Math.max(y1, p.y + p.height);
		}
		return x1 < x0 ? null : { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
	}
}
