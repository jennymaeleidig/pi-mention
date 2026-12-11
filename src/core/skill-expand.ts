import { isWhitespace, parse, triggerSpecs } from "./grammar.ts";
import { targetKey } from "./target.ts";
import type {
  ExpandOptions,
  ExpandedMessage,
  Range,
  ResolvedMention,
  Settings,
  SkillSource,
} from "./types.ts";

/** The opening marker of Pi's native skill block. */
export const SKILL_BLOCK_OPEN = '<skill name="';
const SKILL_CLOSE_TAG = "</skill>";
const SKILL_BLOCK_CLOSE = `\n${SKILL_CLOSE_TAG}`;
const CLOSING_TAG_LINE = new RegExp(`^${SKILL_CLOSE_TAG}$`, "m");

/**
 * The extent of the native skill block that opens `text`, ignoring leading
 * whitespace. `start` is present whenever the opening marker is; `end` is
 * present once the closing-tag line is found.
 */
export function skillBlockBounds(text: string): { start: number; end?: number } | undefined {
  const start = text.length - text.trimStart().length;
  if (!text.startsWith(SKILL_BLOCK_OPEN, start)) return undefined;
  const close = text.indexOf(SKILL_BLOCK_CLOSE, start + SKILL_BLOCK_OPEN.length);
  return close < 0 ? { start } : { start, end: close + SKILL_BLOCK_CLOSE.length };
}

/** The skill labels named by a leading native block, in order. */
export function skillBlockNames(text: string): string[] {
  const block = skillBlockBounds(text);
  if (!block) return [];
  const opening = text.slice(block.start);
  const match = /^<skill name="([^"]+)"/.exec(opening);
  if (!match?.[1]) return [];
  return match[1].split(", ").filter(Boolean);
}

/** Remove a mention and one adjacent whitespace run, so prose keeps single spacing. */
function removalRange(text: string, span: Range): Range {
  let start = span.start;
  let end = span.end;
  if (isWhitespace(text[end])) {
    while (isWhitespace(text[end])) end++;
  } else {
    while (start > 0 && isWhitespace(text[start - 1])) start--;
  }
  return { start, end };
}

/**
 * Remove resolved skill mentions from the prose after a native skill block.
 * The transcript keeps them; the model already has the block, so the context
 * seam cleans them out before tool and role expansion.
 */
export function stripSkillMentions(
  text: string,
  names: ReadonlySet<string>,
  settings: Settings,
): string {
  const blockEnd = skillBlockBounds(text)?.end;
  if (blockEnd === undefined || names.size === 0) return text;

  const { mentions } = parse(text, triggerSpecs(settings));
  const spans = mentions
    .filter(
      (mention) =>
        mention.class === "skill" && mention.span.start >= blockEnd && names.has(mention.label),
    )
    .map((mention) => mention.span)
    .sort((a, b) => b.start - a.start);
  if (spans.length === 0) return text;

  let out = text;
  for (const span of spans) {
    const range = removalRange(out, span);
    out = out.slice(0, range.start) + out.slice(range.end);
  }
  return out;
}

/**
 * The offset where prose begins, after any leading native skill block. An
 * unterminated skill block has no prose start.
 */
export function proseStart(text: string): number | undefined {
  const block = skillBlockBounds(text);
  if (!block) return 0;
  return block.end;
}

/** Normalise one skill body and reject content that would close the block early. */
function normalisedBody(source: SkillSource): string | undefined {
  const body = source.body.replace(/\r\n?/g, "\n").trim();
  if (CLOSING_TAG_LINE.test(body)) return undefined;
  return body;
}

function validSource(source: SkillSource): boolean {
  return !/["\n]/.test(source.name) && !/["\n]/.test(source.location);
}

/**
 * Build Pi's byte-exact skill block. One source produces the canonical block
 * unchanged; several sources share one block whose name lists them and whose
 * body carries one section per skill.
 *
 * The body is normalised to LF and trimmed. A quote or newline in the name or
 * path, or a line that would close the block early, makes the block
 * unrepresentable and returns undefined.
 */
export function buildSkillBlock(source: SkillSource | readonly SkillSource[]): string | undefined {
  const sources = Array.isArray(source) ? source : [source];
  if (sources.length === 0) return undefined;
  if (sources.some((candidate) => !validSource(candidate))) return undefined;

  const bodies = sources.map(normalisedBody);
  if (bodies.some((body) => body === undefined)) return undefined;

  const first = sources[0]!;
  const name = sources.map((candidate) => candidate.name).join(", ");
  const content =
    sources.length === 1
      ? `References are relative to ${first.baseDir}.\n\n${bodies[0]}`
      : `References are relative to ${first.baseDir}.\n\n` +
        sources
          .map((candidate, index) => {
            const references =
              index === 0 ? "" : `References are relative to ${candidate.baseDir}.\n\n`;
            return `## ${candidate.name}\n\n${references}${bodies[index]}`;
          })
          .join("\n\n");

  return (
    `${SKILL_BLOCK_OPEN}${name}" location="${first.location}">\n` + `${content}${SKILL_BLOCK_CLOSE}`
  );
}

/**
 * Every skill mention that resolved, in span order, with repeated targets
 * removed. Expansion attaches all of them; unresolved and excluded mentions
 * stay literal.
 */
export function resolvedSkills(resolved: readonly ResolvedMention[]): ResolvedMention[] {
  const seen = new Set<string>();
  const skills: ResolvedMention[] = [];
  for (const mention of [...resolved].sort((a, b) => a.mention.span.start - b.mention.span.start)) {
    if (mention.mention.class !== "skill" || mention.status !== "resolved" || !mention.target) {
      continue;
    }
    const key = targetKey(mention.target);
    if (seen.has(key)) continue;
    seen.add(key);
    skills.push(mention);
  }
  return skills;
}

/**
 * Expand a message at the pure input seam.
 *
 * Skills are the only class expanded here. Every distinct resolved skill joins
 * one native block, whose name lists them; the full typed message follows after
 * `\n\n` so the transcript keeps the `$skill` mentions in the user's message.
 * Unresolved or excluded skills, code ranges and unrepresentable blocks stay
 * literal. Escapes are left exactly as typed: this seam persists the
 * transcript, the context seam strips attached skill mentions from the model
 * prose, and it drops the backslashes for the model.
 */
export function expandSkill(
  message: string,
  resolved: readonly ResolvedMention[],
  options: ExpandOptions = {},
): ExpandedMessage {
  const skills = resolvedSkills(resolved);
  if (skills.length === 0) return { text: message };

  const sources: SkillSource[] = [];
  for (const skill of skills) {
    const source = options.skillSource?.(skill.target!);
    if (!source) {
      return { text: message, skillFailure: { name: skill.target!.label } };
    }
    sources.push(source);
  }

  const skillBlock = buildSkillBlock(sources);
  if (!skillBlock) {
    return { text: message, skillFailure: { name: skills[0]!.target!.label } };
  }

  // Keep the typed mention in the user message: pi renders the block as its
  // native skill row and the remaining text as the user's own message.
  const prose = message.trim();
  return {
    text: prose ? `${skillBlock}\n\n${prose}` : skillBlock,
    skillBlock,
  };
}
