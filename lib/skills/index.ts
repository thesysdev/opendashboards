import "server-only";

import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Skills: how to do a kind of task here well, each a SKILL.md an agent reads
 * when it needs it. The Build chat and agents connected over MCP get the same
 * ones: their names and descriptions up front, the rest with `read_skill` in
 * the chat and as resources over MCP.
 */
export type Skill = {
  name: string;
  description: string;
  /** The guide itself, without its header. */
  content: string;
  /** The whole file, header included, as MCP serves it. */
  file: string;
};

/** In the order they're usually needed. */
const NAMES = ["explore-data", "build-dashboards", "connect-sources", "share-apps", "billing"] as const;

let skills: Skill[] | undefined;

export function listSkills(): Skill[] {
  // Read from the source tree: next.config.ts ships these files with the server.
  skills ??= NAMES.map((name) => parse(name, readFileSync(join(process.cwd(), "lib/skills", name, "SKILL.md"), "utf8")));
  return skills;
}

export const readSkill = (name: string): Skill | null => listSkills().find((skill) => skill.name === name) ?? null;

function parse(name: string, file: string): Skill {
  const [, header, content] = file.match(/^---\n([\s\S]*?)\n---\n+([\s\S]*)$/) ?? [];
  const field = (key: string) => header?.match(new RegExp(`^${key}: (.+)$`, "m"))?.[1].trim();
  const description = field("description");
  if (!content || !description || field("name") !== name) throw new Error(`lib/skills/${name}/SKILL.md needs a header with its name and a description`);
  return { name, description, content, file };
}
