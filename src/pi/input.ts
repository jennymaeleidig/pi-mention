import { readFile } from "node:fs/promises";
import {
  stripFrontmatter,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { expandSkill, resolvedSkills, skillBlockBounds } from "../core/skill-expand.ts";
import { parse, triggerSpecs } from "../core/grammar.ts";
import { resolve } from "../core/resolve.ts";
import { targetKey } from "../core/target.ts";
import type { Settings, SkillSource } from "../core/types.ts";
import type { SkillEntry } from "./catalogs/skills.ts";
import type { SessionCatalogs } from "./session-catalogs.ts";

async function readSkill(entry: SkillEntry): Promise<SkillSource | undefined> {
  try {
    const raw = await readFile(entry.location, "utf8");
    return {
      name: entry.target.label,
      location: entry.location,
      baseDir: entry.baseDir,
      body: stripFrontmatter(raw),
    };
  } catch {
    return undefined;
  }
}

function notifyFailure(ctx: ExtensionContext, name: string): void {
  if (!ctx.hasUI) return;
  try {
    ctx.ui.notify(`Could not expand $${name}`, "warning");
  } catch {
    // A notification failure must never block the prompt.
  }
}

/**
 * Register the `$skill` input seam.
 *
 * Skills come from the live command list at send time. The adapter asks the
 * session catalogs for the live entry behind every resolved target, reads each
 * SKILL.md and strips its frontmatter; the pure expander builds the canonical
 * block. Unresolved, excluded, missing or unrepresentable skills stay literal,
 * an existing native block is left untouched, and the handler never throws into
 * pi's input pipeline.
 */
export function installSkillInput(
  pi: ExtensionAPI,
  settings: Settings,
  session: SessionCatalogs,
): void {
  pi.on("input", async (event, ctx) => {
    const trigger = settings.triggers.skill;
    if (!event.text.includes(trigger)) return { action: "continue" };
    // Pi owns slash commands and prompt templates, and expands /skill: after
    // the input event. Leave their arguments untouched.
    if (event.text.trimStart().startsWith("/")) return { action: "continue" };
    // A restored message already carries a native block; never build a second
    // one or rewrite the block or its prose.
    if (skillBlockBounds(event.text)) return { action: "continue" };

    const { mentions } = parse(event.text, triggerSpecs(settings));
    const skills = mentions.filter((mention) => mention.class === "skill");
    if (skills.length === 0) return { action: "continue" };

    const resolved = resolve(skills, session.catalogs, settings);
    const selected = resolvedSkills(resolved);

    // A pathless skill stays in the colour and picker catalogs but has no
    // SKILL.md to expand. Drop it here so it stays literal silently.
    const entries = new Map<string, SkillEntry>();
    for (const mention of selected) {
      const target = mention.target!;
      const entry = session.skillEntry(target);
      if (entry) entries.set(targetKey(target), entry);
    }
    if (entries.size === 0) return { action: "continue" };

    const expandable = selected.filter((mention) => entries.has(targetKey(mention.target!)));
    const sources = new Map<string, SkillSource>();
    for (const [key, entry] of entries) {
      const source = await readSkill(entry);
      if (source) sources.set(key, source);
    }

    const expanded = expandSkill(event.text, expandable, {
      skillSource: (target) => sources.get(targetKey(target)),
    });
    if (!expanded.skillBlock) {
      if (expanded.skillFailure) notifyFailure(ctx, expanded.skillFailure.name);
      return { action: "continue" };
    }

    return { action: "transform", text: expanded.text };
  });
}
