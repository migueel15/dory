import type { CardPull } from "../../api/types.gen.js";

export type Checks = Pick<CardPull, "ci" | "ci_passed" | "ci_failed" | "ci_pending">;

// ciFlags is the one reading of the checks of a pull request, from their counts
// or from the aggregate state when GitHub sends no counts.
export function ciFlags(p?: Checks | null) {
  const cancelled = p?.ci === "CANCELLED";
  return {
    running: (p?.ci_pending ?? 0) > 0 || p?.ci === "PENDING" || p?.ci === "EXPECTED",
    cancelled,
    failed: cancelled || !!p?.ci_failed || p?.ci === "FAILURE" || p?.ci === "ERROR",
  };
}
