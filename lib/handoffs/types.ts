/** What an agent asks a person to do themselves, on a page of ours. Client-safe, and nothing in it is secret. */
export type HandoffRequest =
  /** Add a connection: `source` is a catalog entry's key ("postgres", "mcp:stripe"). */
  | { kind: "connect_source"; source: string }
  | { kind: "sign_in"; connectionId: string }
  | { kind: "replace_credential"; connectionId: string }
  /** Confirm something that can't be undone, or that lets someone in: an entry of lib/handoffs/confirmations. */
  | { kind: "confirm"; action: string; input: Record<string, unknown> };

export type HandoffStatus = "waiting" | "done" | "cancelled" | "expired";

export type Handoff = {
  id: string;
  /** null: its workspace was deleted. */
  orgId: string | null;
  request: HandoffRequest;
  status: HandoffStatus;
  /** What came of it, e.g. the new connection's id. */
  result: Record<string, unknown> | null;
  expiresAt: Date;
};
