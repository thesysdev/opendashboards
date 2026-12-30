import type { Level } from "@/lib/tools/define";

/** What someone can let an agent do, from least to most. */
export const LEVEL_WORDS: Record<Level, { label: string; detail: string }> = {
  read: { label: "Look only", detail: "See your apps and dashboards, and query your data." },
  build: { label: "Look and build", detail: "Also make and change apps and dashboards." },
  manage: { label: "Everything you can do", detail: "Also manage connections, people and sharing, and delete. You confirm most of that yourself." },
};
