import { findCodeRanges, inRanges, parse, triggerSpecs } from "./grammar.ts";
import type {
  Catalogs,
  ExpandOptions,
  ExpandedMessage,
  Range,
  ResolvedMention,
  Settings,
  SkillSource,
  Target,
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

function isWhitespace(character: string | undefined): boolean {
  return character !== undefined && /\s/u.test(character);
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

function triggersFor(settings: Settings): Set<string> {
  return new Set([settings.triggers.skill, settings.triggers.tool, settings.triggers.role]);
}

/**
 * Drop escaped-trigger backslashes in model-facing prose, leaving code inert.
 * A skill block body never passes through here.
 */
function unescapeProse(text: string, triggers: ReadonlySet<string>): string {
  const codeRanges = findCodeRanges(text);
  let out = "";
  let i = 0;
  while (i < text.length) {
    const next = text[i + 1];
    if (
      text[i] === "\\" &&
      next !== undefined &&
      triggers.has(next) &&
      !inRanges(i, codeRanges) &&
      !inRanges(i + 1, codeRanges)
    ) {
      out += next;
      i += 2;
      continue;
    }
    out += text[i];
    i++;
  }
  return out;
}

/**
 * Drop escaped-trigger backslashes in a message the model is about to receive,
 * without touching a leading native skill block. The context seam uses this so
 * the transcript keeps the escape while the expanded message does not.
 */
export function unescapeExpandedText(text: string, settings: Settings): string {
  const triggers = triggersFor(settings);
  const block = skillBlockBounds(text);
  if (!block) return unescapeProse(text, triggers);
  if (block.end === undefined) return text;
  return text.slice(0, block.end) + unescapeProse(text.slice(block.end), triggers);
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
export function expand(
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

/** The first non-whitespace prose token, skipping a leading native skill block. */
function leadingRoleMention(
  message: string,
  resolved: readonly ResolvedMention[],
): ResolvedMention | undefined {
  const prose = proseStart(message);
  if (prose === undefined) return undefined;

  let start = prose;
  while (isWhitespace(message[start])) start++;

  return resolved.find(
    (candidate) => candidate.mention.class === "role" && candidate.mention.span.start === start,
  );
}

/**
 * Prefer the live catalog entry, so expansion names the role the spawner knows.
 * An out-of-catalog role stays literal by design: the role must still be live to
 * dispatch.
 */
function liveRoleTarget(target: Target, catalogs: Catalogs): Target | undefined {
  return catalogs.roles.find(
    (candidate) => candidate.label === target.label && targetKey(candidate) === targetKey(target),
  );
}

/** Leading whitespace and punctuation that do not count as a task. */
const TASK_PUNCTUATION = /^[\s,.;:!?)\]}]+/u;

/** The task after a role mention, or undefined when it carries only punctuation. */
function roleTask(text: string): string | undefined {
  const task = text.trim().replace(TASK_PUNCTUATION, "");
  return task === "" ? undefined : task;
}

/** The leading-only dispatch prefix from the expansion contract. */
function roleDispatchPrefix(name: string): string {
  return (
    `[subagent dispatch: role ${JSON.stringify(name)}]\n` +
    `Call the \`subagent\` tool now and delegate the rest of this message to the \`${name}\` role. ` +
    `Call it with \`tasks: [{ "agent": ${JSON.stringify(name)}, "task": "<the rest of this message>" }]\`, ` +
    "using the text after this line as the `task` brief. " +
    "Make the brief self-contained: if it refers to earlier conversation, restate what the subagent needs, " +
    "but keep the user's intent and wording. " +
    "Do not do the task yourself."
  );
}

/** The no-task text from the expansion contract: ask, never dispatch. */
function roleNoTaskText(name: string): string {
  return (
    `[subagent dispatch: role ${JSON.stringify(name)}]\n` +
    `The user selected the \`${name}\` role but gave no task. ` +
    `Do not call the \`subagent\` tool. Ask the user what to delegate to \`${name}\`.`
  );
}

/**
 * Expand a leading `&role` mention for the model-facing message.
 *
 * Only the first non-whitespace prose token, after any native skill block, is
 * eligible. A resolved role is replaced in place by the dispatch prefix and the
 * rest of the message becomes the task after a blank line; with no task the
 * mention becomes the no-task instruction instead. A task that is only
 * whitespace and punctuation is no task, and leading punctuation is stripped
 * from a real task. Unresolved, excluded, mid-sentence, later and code mentions
 * stay literal. The role body is never inlined, and this function performs no
 * I/O.
 */
export function expandRoles(
  message: string,
  resolved: readonly ResolvedMention[],
  catalogs: Catalogs,
): ExpandedMessage {
  const mention = leadingRoleMention(message, resolved);
  if (!mention?.target || mention.status !== "resolved") return { text: message };

  const target = liveRoleTarget(mention.target, catalogs);
  if (!target) return { text: message };

  const name = targetKey(target);
  const before = message.slice(0, mention.mention.span.start);
  const task = roleTask(message.slice(mention.mention.span.end));
  return {
    text: task
      ? `${before}${roleDispatchPrefix(name)}\n\n${task}`
      : `${before}${roleNoTaskText(name)}`,
  };
}

/** The registered name, falling back to the label a user typed. */
export function targetKey(target: Target): string {
  return target.name ?? target.label;
}

/**
 * Collapse targets to their first occurrence, keyed by `targetKey`.
 *
 * Both the single-message block and the multi-part context adapter use this,
 * so a repeated target is listed once.
 */
export function dedupeToolTargets(targets: readonly Target[]): Target[] {
  const seen = new Set<string>();
  const entries: Target[] = [];
  for (const target of targets) {
    const key = targetKey(target);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(target);
  }
  return entries;
}

/** Prefer the live catalog entry, so the block always reads current metadata. */
function liveToolTarget(target: Target, catalogs: Catalogs): Target {
  const key = targetKey(target);
  return catalogs.tools.find((candidate) => targetKey(candidate) === key) ?? target;
}

/** The signature line a tool block carries, with a generic fallback. */
function toolFallbackSignature(target: Target): string {
  return (
    target.signature ??
    `${target.identifier ?? targetKey(target)}(args: unknown): Promise<unknown>;`
  );
}

/** One tool-block entry: direct wording, or the codemode route when indirect. */
function toolBlockLine(target: Target): string {
  const name = targetKey(target);
  if (target.reach === "indirect") {
    const identifier = target.identifier ?? name;
    const server = target.server ? ` (${target.server})` : "";
    return (
      `- \`${name}\`${server} — not declared to you. ` +
      `Reach it inside a codemode script: \`await tools.${identifier}(...)\`. ` +
      `Signature: ${toolFallbackSignature(target)}`
    );
  }
  return `- \`${name}\` — call it directly. Signature: ${toolFallbackSignature(target)}`;
}

export interface ExpandToolsOptions {
  /** False when the caller joins several text parts into one block. */
  appendBlock?: boolean;
}

function eligibleToolMentions(
  message: string,
  resolved: readonly ResolvedMention[],
): ResolvedMention[] {
  const prose = proseStart(message) ?? message.length;
  return resolved
    .filter(
      (candidate) =>
        candidate.mention.class === "tool" &&
        candidate.status === "resolved" &&
        candidate.target !== undefined &&
        candidate.mention.span.start >= prose,
    )
    .sort((a, b) => a.mention.span.start - b.mention.span.start);
}

function uniqueToolTargets(mentions: readonly ResolvedMention[], catalogs: Catalogs): Target[] {
  return dedupeToolTargets(
    mentions.map((candidate) => liveToolTarget(candidate.target!, catalogs)),
  );
}

/**
 * The distinct targets one message's tool block lists, in first-occurrence
 * order. Mentions inside the leading skill block, unresolved mentions and
 * excluded mentions are skipped.
 */
export function toolBlockEntries(
  message: string,
  resolved: readonly ResolvedMention[],
  catalogs: Catalogs,
): Target[] {
  return uniqueToolTargets(eligibleToolMentions(message, resolved), catalogs);
}

/** Render the one `<tool_mentions>` block that follows the prose. */
export function toolBlockText(entries: readonly Target[]): string {
  return `<tool_mentions>\n${entries.map(toolBlockLine).join("\n")}\n</tool_mentions>`;
}

/**
 * Expand eligible `%tool` mentions for the model-facing message.
 *
 * Every resolved mention is replaced inline by its registered name. One
 * `<tool_mentions>` block follows the prose, with one entry per distinct target
 * in first-occurrence order. The leading native skill block and code ranges are
 * opaque. Unresolved, excluded and out-of-catalog mentions stay literal, and
 * this function activates and declares nothing.
 */
export function expandTools(
  message: string,
  resolved: readonly ResolvedMention[],
  catalogs: Catalogs,
  options: ExpandToolsOptions = {},
): ExpandedMessage {
  const mentions = eligibleToolMentions(message, resolved);
  if (mentions.length === 0) return { text: message };

  let text = message;
  for (const candidate of [...mentions].reverse()) {
    const target = liveToolTarget(candidate.target!, catalogs);
    const { start, end } = candidate.mention.span;
    text = `${text.slice(0, start)}\`${targetKey(target)}\`${text.slice(end)}`;
  }
  if (options.appendBlock === false) return { text };

  const entries = uniqueToolTargets(mentions, catalogs);
  return { text: `${text}\n\n${toolBlockText(entries)}` };
}
