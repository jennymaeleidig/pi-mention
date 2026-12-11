import { isPunctuationOnly, unescapePath } from "./grammar.ts";
import type { Catalogs, Mention, ResolvedMention, Settings, Target } from "./types.ts";

function entriesFor(mention: Mention, catalogs: Catalogs): readonly Target[] {
  switch (mention.class) {
    case "skill":
      return catalogs.skills;
    case "tool":
      return catalogs.tools;
    case "role":
      return catalogs.roles;
    default:
      return [];
  }
}

function exclusionsFor(target: Target, settings: Settings): readonly string[] {
  switch (target.class) {
    case "skill":
      return settings.exclude.skills;
    case "tool":
      return settings.exclude.tools;
    case "role":
      return settings.exclude.roles;
    default:
      return [];
  }
}

/** True when configuration removed this target from its catalog. */
export function isExcluded(target: Target, settings: Settings): boolean {
  const exclusions = exclusionsFor(target, settings);
  if (exclusions.includes(target.label)) return true;
  return target.class === "tool" && target.name !== undefined && exclusions.includes(target.name);
}

function longestEntry(label: string, entries: readonly Target[]): Target | undefined {
  let best: Target | undefined;
  for (const entry of entries) {
    if (!label.startsWith(entry.label)) continue;
    if (!isPunctuationOnly(label.slice(entry.label.length))) continue;
    if (!best || entry.label.length > best.label.length) best = entry;
  }
  return best;
}

/**
 * The labels a path mention may resolve to, longest first: the whole label,
 * then every prefix whose remainder is punctuation only.
 *
 * This is the one search order. Resolution picks the first hit; the colour
 * adapter probes the same list.
 */
export function pathCandidates(label: string): string[] {
  const candidates = [label];
  for (let end = label.length - 1; end > 0; end--) {
    if (!isPunctuationOnly(label.slice(end))) continue;
    candidates.push(label.slice(0, end));
  }
  return candidates;
}

function longestPath(
  label: string,
  paths: Catalogs["paths"],
): { label: string; target: Target } | undefined {
  for (const candidate of pathCandidates(label)) {
    if (paths.has(candidate)) {
      return { label: candidate, target: { class: "path", label: candidate } };
    }
  }
  return undefined;
}

/** The number of raw characters that unescape to `length` code units. */
function rawPrefixLength(raw: string, length: number): number | undefined {
  let index = 0;
  let out = 0;
  while (index < raw.length && out < length) {
    index += raw[index] === "\\" && index + 1 < raw.length ? 2 : 1;
    out += 1;
  }
  return out === length ? index : undefined;
}

function resolvedMention(
  mention: Mention,
  target: Target,
  status: ResolvedMention["status"],
  label: string,
): ResolvedMention {
  const end = mention.quoted
    ? mention.span.end
    : mention.span.start + mention.trigger.length + label.length;
  return {
    mention: { ...mention, label, span: { start: mention.span.start, end } },
    status,
    target,
  };
}

function resolveOne(mention: Mention, catalogs: Catalogs, settings: Settings): ResolvedMention {
  if (mention.class === "url") {
    return {
      mention,
      status: "resolved",
      target: { class: "url", label: mention.label },
    };
  }

  if (mention.class === "path") {
    const label = mention.quoted ? mention.label : unescapePath(mention.label);
    const hit = longestPath(label, catalogs.paths);
    if (!hit) return { mention, status: "unresolved" };
    if (mention.quoted) {
      return resolvedMention(mention, hit.target, "resolved", hit.label);
    }
    const rawLength = rawPrefixLength(mention.label, hit.label.length);
    if (rawLength === undefined) return { mention, status: "unresolved" };
    return {
      mention: {
        ...mention,
        label: mention.label.slice(0, rawLength),
        span: {
          start: mention.span.start,
          end: mention.span.start + mention.trigger.length + rawLength,
        },
      },
      status: "resolved",
      target: hit.target,
    };
  }

  if (mention.class === "tool" && mention.label.endsWith(":")) {
    return { mention, status: "unresolved" };
  }

  const entry = longestEntry(mention.label, entriesFor(mention, catalogs));
  if (!entry) return { mention, status: "unresolved" };

  const excluded = isExcluded(entry, settings);
  return resolvedMention(mention, entry, excluded ? "excluded" : "resolved", entry.label);
}

/** Resolve labels against the live catalogs. Pure: reads the path cache only. */
export function resolve(
  mentions: readonly Mention[],
  catalogs: Catalogs,
  settings: Settings,
): ResolvedMention[] {
  return mentions.map((mention) => resolveOne(mention, catalogs, settings));
}
