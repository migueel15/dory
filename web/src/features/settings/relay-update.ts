import type { RelaySetup, RelayView } from "../../api/types.gen.js";

type Setup = Pick<RelaySetup, "action" | "node">;
type Owner = Pick<RelayView, "owner_node" | "is_owner">;

// takesOwnership tells an update that moves the relay to another node from one
// that runs on its owner. Without a node, it runs on the open one.
export const takesOwnership = (setup: Setup, view: Owner) =>
  setup.action === "update" && (setup.node ? setup.node !== view.owner_node : !view.is_owner);

// retryNode is where a failed operation runs again: a plain update follows the
// owner, so it never moves the relay.
export const retryNode = (setup: Setup, view: Owner, taking: boolean) =>
  setup.action === "update" && !taking ? view.owner_node : setup.node;
