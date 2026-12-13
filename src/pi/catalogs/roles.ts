import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import type { Target } from "../../core/types.ts";

/**
 * Mirror tinysubagent's `tools` parsing: a comma/whitespace separated string or
 * a YAML list, split again on commas and whitespace, trimmed, empties dropped.
 * An empty result means no restriction was declared.
 */
function normalizeTools(raw: unknown): string[] | undefined {
  let parts: string[];
  if (typeof raw === "string") {
    parts = raw.split(/[,\s]+/u);
  } else if (Array.isArray(raw)) {
    parts = raw
      .filter((entry): entry is string => typeof entry === "string")
      .flatMap((entry) => entry.split(/[,\s]+/u));
  } else {
    return undefined;
  }
  const tools = parts.map((part) => part.trim()).filter(Boolean);
  return tools.length > 0 ? tools : undefined;
}

function readRoles(dir: string, into: Map<string, Target>): void {
  let names: string[];
  try {
    names = readdirSync(dir)
      .filter((name) => name.endsWith(".md"))
      .sort();
  } catch {
    return;
  }

  for (const filename of names) {
    try {
      const content = readFileSync(join(dir, filename), "utf8");
      const { frontmatter } = parseFrontmatter(content);
      const name =
        typeof frontmatter.name === "string" && frontmatter.name.trim()
          ? frontmatter.name.trim()
          : filename.slice(0, -3);
      const description =
        typeof frontmatter.description === "string" ? frontmatter.description.trim() : "";
      const roleTools = normalizeTools(frontmatter.tools);
      into.set(name, {
        class: "role",
        label: name,
        name,
        description,
        ...(roleTools ? { roleTools } : {}),
      });
    } catch {
      // tinysubagent skips malformed roles too; a mention must not offer one.
    }
  }
}

/** Mirror tinysubagent: user roles first, project roles overwrite, sorted by name. */
export function roleCatalog(cwd: string, agentDir = getAgentDir()): Target[] {
  const byName = new Map<string, Target>();
  readRoles(join(agentDir, "agents"), byName);
  readRoles(join(cwd, CONFIG_DIR_NAME, "agents"), byName);
  return [...byName.values()].sort((a, b) => a.label.localeCompare(b.label));
}
