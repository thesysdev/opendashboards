import "server-only";

import { z } from "zod";

import { listSkills, readSkill } from "@/lib/skills";

import { defineTool } from "./define";
import { ToolError } from "./error";

export const skillTools = [
  defineTool({
    name: "read_skill",
    title: "Read a skill",
    description: "Reads one of OpenDashboards' skills: how to do a kind of task here well. Read the one that fits before you start.",
    input: z.object({ skill: z.string().max(60).describe(`One of: ${listSkills().map((skill) => skill.name).join(", ")}.`) }),
    readOnly: true,
    run: async ({ skill: name }) => {
      const skill = readSkill(name);
      if (!skill) throw new ToolError("not_found", `There's no skill "${name}". There are: ${listSkills().map((each) => each.name).join(", ")}.`);
      return { skill: skill.name, content: skill.content };
    },
  }),
];
