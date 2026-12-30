import type { z } from "zod";

/** Where to go next, for the agent: a skill to read, or a page of ours for the person. */
export type ToolErrorHelp = { skill?: string; open_url?: string };

/** A failure the caller should see (the agent reads it and can act on it). */
export class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly help: ToolErrorHelp = {},
  ) {
    super(message);
    this.name = "ToolError";
  }
}

/** A tool's arguments, checked. The first thing wrong with them is told in one line. */
export function parseArgs<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new ToolError("bad_args", `Invalid arguments: ${issue?.path.join(".") || "input"}: ${issue?.message}`);
}
