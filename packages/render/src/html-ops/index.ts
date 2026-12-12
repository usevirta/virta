export { HtmlOpError, locate, TEXT_ONLY_ELEMENTS, VOID_ELEMENTS } from "./locate";
export type { HtmlOpErrorCode, LocatedElement, LocatedTree } from "./locate";
export {
  duplicate,
  insert,
  moveDown,
  moveTo,
  moveUp,
  remove,
  removeAttribute,
  setAttribute,
  setText,
  wrap,
} from "./ops";
export type { HtmlOpOptions, HtmlOpResult } from "./ops";
export { detach } from "./detach";
export type { DetachResult, ExpandInstance, InstanceExpansion } from "./detach";
