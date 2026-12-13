import { targetKey } from "./target.ts";
import type { ExpandOptions, ExpandedMessage, ResolvedMention, SkillSource } from "./types.ts";

/** The opening marker of Pi's native skill block. */
export const SKILL_BLOCK_OPEN = '<skill name="';
/** The separator Pi uses when one block names several skills. */
export const SKILL_NAME_SEPARATOR = ", ";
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
  const opening = text.slice(block.start + SKILL_BLOCK_OPEN.length);
  const nameEnd = opening.search(/["\n]/u);
  const name = nameEnd < 0 ? opening : opening.slice(0, nameEnd);
  if (name === "") return [];
  return name.split(SKILL_NAME_SEPARATOR).filter(Boolean);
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
  const name = sources.map((candidate) => candidate.name).join(SKILL_NAME_SEPARATOR);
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

/** Every resolved skill mention, including repeats, in span order. */
function resolvedSkillMentions(resolved: readonly ResolvedMention[]): ResolvedMention[] {
  return resolved
    .filter(
      (mention) =>
        mention.mention.class === "skill" && mention.status === "resolved" && mention.target,
    )
    .sort((a, b) => a.mention.span.start - b.mention.span.start);
}

/**
 * Every skill mention that resolved, in span order, with repeated targets
 * removed. Expansion attaches all of them; unresolved and excluded mentions
 * stay literal.
 */
export function resolvedSkills(resolved: readonly ResolvedMention[]): ResolvedMention[] {
  const seen = new Set<string>();
  const skills: ResolvedMention[] = [];
  for (const mention of resolvedSkillMentions(resolved)) {
    const key = targetKey(mention.target!);
    if (seen.has(key)) continue;
    seen.add(key);
    skills.push(mention);
  }
  return skills;
}

/**
 * The message left after deleting every attached skill mention's span. Used to
 * tell a message that is only mentions from one that carries prose, a
 * punctuation mark, an unresolved mention or another token class.
 */
function withoutAttachedSkills(message: string, resolved: readonly ResolvedMention[]): string {
  let out = message;
  for (const mention of [...resolvedSkillMentions(resolved)].reverse()) {
    const { start, end } = mention.mention.span;
    out = out.slice(0, start) + out.slice(end);
  }
  return out;
}
/**
 * Expand a message at the pure input seam.
 *
 * Skills are the only class expanded here. Every distinct resolved skill joins
 * one native block, whose name lists them. The typed message follows after
 * `\n\n` so the transcript keeps the user's prose and the context seam can
 * delete a leading run and write later mentions as references. A message that
 * is only attached skill mentions and whitespace produces the block alone: the
 * native row already names them, so there is no tail to repeat.
 *
 * Unresolved or excluded skills, code ranges and unrepresentable blocks stay
 * literal. Escapes are left exactly as typed: this seam persists the
 * transcript, and the context seam drops the backslashes for the model.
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

  if (withoutAttachedSkills(message, resolved).trim() === "") {
    return { text: skillBlock, skillBlock };
  }

  return {
    text: `${skillBlock}\n\n${message.trim()}`,
    skillBlock,
  };
}
