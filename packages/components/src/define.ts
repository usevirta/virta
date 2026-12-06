import { isValidVid, VID_ATTRIBUTE } from "@virta/schema/vid";
import { compileComponents } from "./definition";
import {
  admitExpansion,
  canAfford,
  charge,
  expansionCost,
  innerContext,
  newBudget,
  renderTemplate,
} from "./expand";
import { readPropValues } from "./props";
import { ensureShadowRoot, fillShadowRoot } from "./shadow";
import { assignSlots, isBlankText } from "./slots";
import { installLightStyles } from "./styles";
import type { CompiledComponent } from "./definition";
import type { Diagnostic, DiagnosticReporter } from "./diagnostics";
import type { ExpansionContext, ExpansionCost, RenderBackend, RenderOptions } from "./expand";
import type { PropValue } from "./props";
import type { SlotNodeAdapter } from "./slots";

/**
 * Component behavior (the optional component `js`, 07), run with the host after it is expanded
 * and connected. Internals are replaced when props change, so listeners belong on the host
 * (event delegation). The returned function, if any, runs when the host is disconnected.
 */
export type SetupHook = (
  element: HTMLElement,
  context: { root: HTMLElement | ShadowRoot },
) => void | (() => void);

export interface DefineComponentsOptions extends RenderOptions {
  /** Setup hooks by component tag. */
  setup?: Readonly<Record<string, SetupHook>>;
  /** Receives compile and runtime problems (user errors are reported, never thrown). */
  onDiagnostic?: DiagnosticReporter;
}

export interface DefineComponentsResult {
  /** Tags registered by this call. */
  defined: string[];
  /** Problems found while validating and compiling the definitions. */
  diagnostics: Diagnostic[];
}

interface InstanceState {
  context: ExpansionContext;
  /** Cost of the current render, reserved in the budget while connected. */
  cost: ExpansionCost;
  reserved: boolean;
  /** Incremented on every connect and disconnect: a setup result from an older one is stale. */
  connection: number;
  /** Light children no slot shows, kept so a later re-render can place them. */
  unassigned: Node[];
  cleanup: (() => void) | null;
}

interface Environment extends RenderOptions {
  setup: Readonly<Record<string, SetupHook>>;
  report: DiagnosticReporter;
}

/** Instance host that created each internal node. */
const owners = new WeakMap<Node, Element>();
/** Expansion context of the nodes a template created (their chain includes that component). */
const contexts = new WeakMap<Node, ExpansionContext>();
const states = new WeakMap<Element, InstanceState>();
/** Hosts waiting for the document to finish parsing their children. */
const waiting = new WeakSet<Element>();

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

/** The instance host whose template created `node`; `null` for page (or slotted) nodes. */
export function getInstanceHost(node: Node): Element | null {
  return owners.get(node) ?? null;
}

/** Whether `node` was created by `host`'s expansion, directly or through nested instances. */
function isInternalTo(node: Node, host: Element): boolean {
  let owner = owners.get(node);
  while (owner) {
    if (owner === host) return true;
    owner = owners.get(owner);
  }
  return false;
}

const domSlotAdapter: SlotNodeAdapter<Node> = {
  slotAttribute: (node) =>
    node.nodeType === ELEMENT_NODE ? (node as Element).getAttribute("slot") : null,
  hasContent: (node) =>
    node.nodeType === ELEMENT_NODE ||
    (node.nodeType === TEXT_NODE && !isBlankText(node.nodeValue ?? "")),
};

function domBackend(
  document: Document,
  host: Element,
  context: ExpansionContext,
): RenderBackend<Node, Element> {
  return {
    createElement(tag, namespace, attrs) {
      const element = document.createElementNS(namespace, tag);
      for (const attr of attrs) {
        if (attr.namespace) {
          const name = attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name;
          element.setAttributeNS(attr.namespace, name, attr.value);
        } else {
          element.setAttribute(attr.name, attr.value);
        }
      }
      // Registered before insertion: nested instances read their context when connected.
      owners.set(element, host);
      contexts.set(element, context);
      return element;
    },
    createText(value) {
      const text = document.createTextNode(value);
      owners.set(text, host);
      return text;
    },
    append(parent, child, isTemplate) {
      const target = isTemplate ? (parent as HTMLTemplateElement).content : parent;
      target.appendChild(child);
    },
  };
}

/** The host's light children: every node under it that no expansion inside it created. */
function collectLightChildren(host: Element, state: InstanceState): Node[] {
  const light: Node[] = [];
  const stack: Node[] = [];
  const pushChildren = (parent: Node) => {
    for (let child = parent.lastChild; child; child = child.previousSibling) stack.push(child);
  };
  pushChildren(host);
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (isInternalTo(node, host)) pushChildren(node);
    else light.push(node);
  }
  for (const node of state.unassigned) {
    if (node.parentNode === null) light.push(node);
  }
  return light;
}

function readValues(
  host: HTMLElement,
  component: CompiledComponent,
  env: Environment,
): Map<string, PropValue> {
  return readPropValues(component, (name) => host.getAttribute(name), env.report, component.tag);
}

function renderLight(
  host: HTMLElement,
  component: CompiledComponent,
  state: InstanceState,
  env: Environment,
  values: ReadonlyMap<string, PropValue>,
): void {
  const light = collectLightChildren(host, state);
  const { assigned, unassigned } = assignSlots(light, component.template.slotNames, domSlotAdapter);
  const vid = host.getAttribute(VID_ATTRIBUTE);
  const rendered = renderTemplate(
    {
      ...env,
      component,
      values,
      hostVid: vid !== null && isValidVid(vid) ? vid : null,
      slots: assigned,
    },
    domBackend(host.ownerDocument, host, innerContext(state.context, component.tag)),
  );
  host.replaceChildren(...rendered.nodes);
  // Children no rendered slot shows (unknown name, or a slot inside an unused fallback) stay
  // with the instance, detached, so a later render can place them.
  const kept = [...unassigned];
  for (const [name, nodes] of assigned) {
    if (!rendered.usedSlots.has(name)) kept.push(...nodes);
  }
  for (const node of kept) node.parentNode?.removeChild(node);
  state.unassigned = kept;
}

function renderShadow(
  host: HTMLElement,
  component: CompiledComponent,
  state: InstanceState,
  env: Environment,
  values: ReadonlyMap<string, PropValue>,
): void {
  const root = ensureShadowRoot(host, component.tag, env.report);
  if (!root) return;
  const vid = host.getAttribute(VID_ATTRIBUTE);
  const rendered = renderTemplate(
    {
      ...env,
      component,
      values,
      hostVid: vid !== null && isValidVid(vid) ? vid : null,
      slots: null,
    },
    domBackend(host.ownerDocument, host, innerContext(state.context, component.tag)),
  );
  fillShadowRoot(root, component, rendered.nodes);
}

function render(
  host: HTMLElement,
  component: CompiledComponent,
  state: InstanceState,
  env: Environment,
  values: ReadonlyMap<string, PropValue>,
): void {
  if (component.encapsulation === "shadow") renderShadow(host, component, state, env, values);
  else renderLight(host, component, state, env, values);
}

/** Reverts a host to its light children, as if it had never been expanded. */
function unexpand(host: HTMLElement, component: CompiledComponent, state: InstanceState): void {
  if (component.encapsulation === "shadow") host.shadowRoot?.replaceChildren();
  else host.replaceChildren(...collectLightChildren(host, state));
  states.delete(host);
}

function runSetup(host: HTMLElement, state: InstanceState, env: Environment, tag: string): void {
  const hook = env.setup[tag];
  if (!hook) return;
  const connection = state.connection;
  let cleanup: void | (() => void);
  try {
    cleanup = hook(host, { root: host.shadowRoot ?? host });
  } catch (error) {
    env.report({ code: "setup_error", tag, message: errorMessage(error) });
    return;
  }
  if (typeof cleanup !== "function") return;
  if (host.isConnected && state.connection === connection) {
    state.cleanup = cleanup;
    return;
  }
  // The hook disconnected or moved its own host: this result belongs to a connection that is
  // over (a reconnect during the hook stored its own cleanup), so it is cleaned up at once.
  callCleanup(cleanup, env, tag);
}

function runCleanup(state: InstanceState, env: Environment, tag: string): void {
  const cleanup = state.cleanup;
  state.cleanup = null;
  if (cleanup) callCleanup(cleanup, env, tag);
}

function callCleanup(cleanup: () => void, env: Environment, tag: string): void {
  try {
    cleanup();
  } catch (error) {
    env.report({ code: "setup_error", tag, message: errorMessage(error) });
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function connect(host: HTMLElement, component: CompiledComponent, env: Environment): void {
  const document = host.ownerDocument;
  if (document.readyState === "loading") {
    // Defined before the parser reached the children: expand once they are all there.
    if (waiting.has(host)) return;
    waiting.add(host);
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        waiting.delete(host);
        if (host.isConnected) connect(host, component, env);
      },
      { once: true },
    );
    return;
  }
  if (component.encapsulation === "light") {
    // In the document or in the shadow root the host lives in: CSS cannot cross that boundary.
    installLightStyles(host, component.tag, component.css);
  }
  const existing = states.get(host);
  if (existing) {
    // Moved in the document: keep the expansion and its node identities, if the budget allows.
    if (!existing.reserved) {
      if (!canAfford(existing.context.budget, existing.cost)) {
        env.report({
          code: "budget_exceeded",
          tag: component.tag,
          message: "Expansion exceeds the budget",
        });
        unexpand(host, component, existing);
        return;
      }
      charge(existing.context.budget, existing.cost, 1);
      existing.reserved = true;
    }
    existing.connection++;
    runSetup(host, existing, env, component.tag);
    return;
  }
  const context = contexts.get(host) ?? { chain: [], budget: newBudget() };
  const values = readValues(host, component, env);
  const cost = expansionCost(component, values);
  if (!admitExpansion(component, context, cost, env.report)) return;
  const state: InstanceState = {
    context,
    cost,
    reserved: true,
    connection: 0,
    unassigned: [],
    cleanup: null,
  };
  states.set(host, state);
  render(host, component, state, env, values);
  runSetup(host, state, env, component.tag);
}

function disconnect(host: HTMLElement, component: CompiledComponent, env: Environment): void {
  const state = states.get(host);
  if (!state) return;
  state.connection++;
  if (state.reserved) {
    charge(state.context.budget, state.cost, -1);
    state.reserved = false;
  }
  runCleanup(state, env, component.tag);
}

function attributeChanged(host: HTMLElement, component: CompiledComponent, env: Environment): void {
  const state = states.get(host);
  if (!state) return;
  const values = readValues(host, component, env);
  const cost = expansionCost(component, values);
  if (state.reserved) {
    const { budget } = state.context;
    charge(budget, state.cost, -1);
    if (!canAfford(budget, cost)) {
      charge(budget, state.cost, 1);
      env.report({
        code: "budget_exceeded",
        tag: component.tag,
        message: "Expansion exceeds the budget",
      });
      return;
    }
    charge(budget, cost, 1);
  }
  state.cost = cost;
  render(host, component, state, env, values);
}

function elementClass(component: CompiledComponent, env: Environment): CustomElementConstructor {
  return class extends globalThis.HTMLElement {
    static get observedAttributes(): readonly string[] {
      return component.observedAttributes;
    }

    connectedCallback(): void {
      connect(this, component, env);
    }

    disconnectedCallback(): void {
      disconnect(this, component, env);
    }

    attributeChangedCallback(_name: string, previous: string | null, next: string | null): void {
      if (previous !== next) attributeChanged(this, component, env);
    }
  };
}

/**
 * Registers one custom element per valid definition in the current window. Light DOM components
 * expand their template into their own children when connected, with slots filled by the
 * children marked `slot="..."` (the default slot takes the others) and placeholders filled from
 * prop and variant attributes; any prop or variant change re-renders while slotted children
 * keep their identity. Shadow DOM components render into an open shadow root with native slots
 * and a shared constructable stylesheet; light DOM component CSS is added once per document (or
 * per shadow root holding instances). Must be called in a browser realm; the module itself
 * touches no DOM globals so it can be imported anywhere.
 */
export function defineComponents(
  definitions: readonly unknown[],
  options: DefineComponentsOptions = {},
): DefineComponentsResult {
  const { setup = {}, onDiagnostic, ...renderOptions } = options;
  const report: DiagnosticReporter = (diagnostic) => onDiagnostic?.(diagnostic);
  const { components, diagnostics } = compileComponents(definitions);
  const env: Environment = { ...renderOptions, setup, report };
  const registry = globalThis.customElements;
  const defined: string[] = [];
  for (const component of components.values()) {
    if (registry.get(component.tag)) {
      diagnostics.push({
        code: "already_defined",
        tag: component.tag,
        message: "Tag already registered in this document",
      });
      continue;
    }
    registry.define(component.tag, elementClass(component, env));
    defined.push(component.tag);
  }
  for (const diagnostic of diagnostics) report(diagnostic);
  return { defined, diagnostics };
}
