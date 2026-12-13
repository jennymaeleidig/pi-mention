import { findCodeRanges, inRanges, isWhitespace, parse, triggerSpecs } from "./grammar.ts";
import { resolve } from "./resolve.ts";
import { proseStart, skillBlockBounds, skillBlockNames } from "./skill-expand.ts";
import { liveTarget, targetKey, toolCountLabel } from "./target.ts";
import type { Catalogs, Mention, Range, ResolvedMention, Settings, Target } from "./types.ts";

/** One content part the context seam can carry. Extra fields pass through. */
export interface ContextPart {
  type: string;
  text?: string;
}

/** One message the context seam can rewrite. Extra fields pass through. */
export interface ContextMessage {
  role: string;
  content?: string | readonly ContextPart[];
}

interface TextPart extends ContextPart {
  type: "text";
  text: string;
}

function isTextPart(part: ContextPart): part is TextPart {
  return part.type === "text" && typeof part.text === "string";
}

interface ExpandedText {
  text: string;
  toolEntries: ToolEntry[];
  roleEntries: RoleEntry[];
}

/** One block entry: the label the prose used, and the target it names. */
interface BlockEntry {
  label: string;
  target: Target;
}

type ToolEntry = BlockEntry;
type RoleEntry = BlockEntry;

/** True when the text has prose after any leading native skill block. */
function hasProseAfterSkillBlock(text: string): boolean {
  const start = proseStart(text);
  return start !== undefined && text.slice(start).trim() !== "";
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

/** Drop escaped-trigger backslashes in a model-facing message, skill block untouched. */
function unescapeExpandedText(text: string, settings: Settings): string {
  const triggers = triggersFor(settings);
  const block = skillBlockBounds(text);
  if (!block) return unescapeProse(text, triggers);
  if (block.end === undefined) return text;
  return text.slice(0, block.end) + unescapeProse(text.slice(block.end), triggers);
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
  return liveTarget(target, catalogs.roles);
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

/** Collapse whitespace runs, including newlines, to one line. */
function oneLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** One role-block entry: its description and declared tool restriction. */
function roleBlockLine({ label, target }: RoleEntry): string {
  const description = oneLine(target.description ?? "");
  const tools = target.roleTools?.length ? `Tools: ${target.roleTools.join(", ")}.` : "All tools.";
  return description ? `- \`${label}\` — ${description} ${tools}` : `- \`${label}\` — ${tools}`;
}

/** The leading mention that dispatches, when it resolves to a live role. */
function leadingDispatch(
  message: string,
  resolved: readonly ResolvedMention[],
  catalogs: Catalogs,
): { mention: ResolvedMention; target: Target } | undefined {
  const mention = leadingRoleMention(message, resolved);
  if (!mention?.target || mention.status !== "resolved") return undefined;
  const target = liveRoleTarget(mention.target, catalogs);
  return target ? { mention, target } : undefined;
}

/**
 * Every resolved role mention that becomes a reference, in span order.
 * Out-of-catalog roles stay literal, matching the dispatch rule.
 */
function eligibleRoleMentions(
  message: string,
  resolved: readonly ResolvedMention[],
  catalogs: Catalogs,
): ResolvedMention[] {
  const prose = proseStart(message) ?? message.length;
  return resolved
    .filter(
      (candidate) =>
        candidate.mention.class === "role" &&
        candidate.status === "resolved" &&
        candidate.target !== undefined &&
        candidate.mention.span.start >= prose &&
        liveRoleTarget(candidate.target, catalogs) !== undefined,
    )
    .sort((a, b) => a.mention.span.start - b.mention.span.start);
}

function uniqueRoleEntries(mentions: readonly ResolvedMention[], catalogs: Catalogs): RoleEntry[] {
  return dedupeEntries(
    mentions.map((candidate) => ({
      label: candidate.mention.label,
      target: liveRoleTarget(candidate.target!, catalogs)!,
    })),
  );
}

/** Render the one `<role_mentions>` block that follows the prose. */
function roleBlockText(entries: readonly RoleEntry[]): string {
  return `<role_mentions>\n${entries.map(roleBlockLine).join("\n")}\n</role_mentions>`;
}

/** A reference replacement: the mention span and the label it becomes. */
interface Reference extends Range {
  label: string;
}

/** Apply every reference in place, back to front, so spans stay valid. */
function applyReferences(text: string, references: readonly Reference[]): string {
  let out = text;
  for (const reference of [...references].sort((a, b) => b.start - a.start)) {
    out = `${out.slice(0, reference.start)}\`${reference.label}\`${out.slice(reference.end)}`;
  }
  return out;
}

/** Collapse entries to their first occurrence, keyed by `targetKey`. */
function dedupeEntries(entries: readonly BlockEntry[]): BlockEntry[] {
  const seen = new Set<string>();
  const kept: BlockEntry[] = [];
  for (const entry of entries) {
    const key = targetKey(entry.target);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(entry);
  }
  return kept;
}

/** Prefer the live catalog entry, so the block always reads current metadata. */
function liveToolTarget(target: Target, catalogs: Catalogs): Target {
  return liveTarget(target, catalogs.tools) ?? target;
}

/** The signature line a tool block carries, with a generic fallback. */
function toolFallbackSignature(target: Target): string {
  return (
    target.signature ??
    `${target.identifier ?? targetKey(target)}(args: unknown): Promise<unknown>;`
  );
}

/** One server-root entry: its tool count, one route clause and its summary. */
function serverBlockLine(target: Target): string {
  const alias = targetKey(target);
  const count = toolCountLabel(target);
  const route =
    target.reach === "indirect"
      ? "not declared to you. Reach it inside a codemode script: " +
        `\`describeNamespace("${alias}")\` then \`await tools.<identifier>(...)\`.`
      : "call the declared ones directly; reach the rest inside a codemode script.";
  const summary = target.summary ? ` ${target.summary}` : "";
  return `- \`${alias}\` (${count}) — ${route}${summary}`;
}

/**
 * One tool-block entry: direct wording, or the codemode route when indirect.
 *
 * A label that differs from the registered name leads the bullet, so the model
 * never has to derive the callable name from the label the prose carried. When
 * the two are the same word the bullet is unchanged.
 */
function toolBlockLine({ label, target }: ToolEntry): string {
  if (target.serverRoot) return serverBlockLine(target);
  const name = targetKey(target);
  const referenceLead =
    label === name
      ? `\`${name}\``
      : `\`${label}\` → \`${name}\`${target.server ? ` (${target.server})` : ""}`;
  if (target.reach === "indirect") {
    const identifier = target.identifier ?? name;
    return (
      `- ${referenceLead} — not declared to you. ` +
      `Reach it inside a codemode script: \`await tools.${identifier}(...)\`. ` +
      `Signature: ${toolFallbackSignature(target)}`
    );
  }
  return `- ${referenceLead} — call it directly. Signature: ${toolFallbackSignature(target)}`;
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

function uniqueToolEntries(mentions: readonly ResolvedMention[], catalogs: Catalogs): ToolEntry[] {
  return dedupeEntries(
    mentions.map((candidate) => ({
      label: candidate.mention.label,
      target: liveToolTarget(candidate.target!, catalogs),
    })),
  );
}

/** Render the one `<tool_mentions>` block that follows the prose. */
function toolBlockText(entries: readonly ToolEntry[]): string {
  return `<tool_mentions>\n${entries.map(toolBlockLine).join("\n")}\n</tool_mentions>`;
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
 * The skill mentions a leading native block attaches, in span order. A mention
 * is attached when the message begins with a block and the block's case-sensitive
 * name list contains its label.
 */
function attachedSkillMentions(text: string, blockEnd: number, settings: Settings): Mention[] {
  const names = skillBlockNames(text);
  if (names.length === 0) return [];

  const { mentions } = parse(text, triggerSpecs(settings));
  return mentions.filter(
    (mention) =>
      mention.class === "skill" && mention.span.start >= blockEnd && names.includes(mention.label),
  );
}

/**
 * Turn attached skill mentions into their model-facing form. The transcript
 * keeps them. A leading run is deleted, because the block immediately above
 * names those skills; every later mention becomes a backticked skill reference
 * in place, so the prose keeps the pointer without repeating the body.
 */
function rewriteSkillMentions(text: string, settings: Settings): string {
  const blockEnd = skillBlockBounds(text)?.end;
  if (blockEnd === undefined) return text;
  const mentions = attachedSkillMentions(text, blockEnd, settings);
  if (mentions.length === 0) return text;

  let out = text;
  let removed = 0;
  let cursor = blockEnd;
  let index = 0;
  while (index < mentions.length) {
    while (isWhitespace(out[cursor])) cursor++;
    const span = mentions[index]!.span;
    const start = span.start - removed;
    if (start !== cursor) break;
    const range = removalRange(out, { start, end: span.end - removed });
    out = out.slice(0, range.start) + out.slice(range.end);
    removed += range.end - range.start;
    cursor = range.start;
    index++;
  }

  for (let i = mentions.length - 1; i >= index; i--) {
    const mention = mentions[i]!;
    const start = mention.span.start - removed;
    const end = mention.span.end - removed;
    out = `${out.slice(0, start)}\`${mention.label}\`${out.slice(end)}`;
  }
  return out;
}
/**
 * Expand one message's prose at the context seam.
 *
 * Every resolved tool mention, and every resolved role mention when no leading
 * role dispatches, becomes a backticked reference in place. A leading role
 * mention, after any native skill block, becomes the dispatch prefix instead;
 * in that case no role is substantiated. Escapes lose their backslash for the
 * model only. The returned entries are the distinct targets for each block.
 */
function expandText(
  text: string,
  catalogs: Catalogs,
  settings: Settings,
  allowRole = true,
): ExpandedText {
  const hasToolTrigger = text.includes(settings.triggers.tool);
  const hasRoleTrigger = text.includes(settings.triggers.role);
  if (!hasToolTrigger && !hasRoleTrigger) {
    return { text: unescapeExpandedText(text, settings), toolEntries: [], roleEntries: [] };
  }

  const { mentions } = parse(text, triggerSpecs(settings));
  const expandable = mentions.filter(
    (mention) => mention.class === "tool" || mention.class === "role",
  );
  if (expandable.length === 0) {
    return { text: unescapeExpandedText(text, settings), toolEntries: [], roleEntries: [] };
  }

  const resolved = resolve(expandable, catalogs, settings);
  const dispatch = allowRole ? leadingDispatch(text, resolved, catalogs) : undefined;
  const toolMentions = eligibleToolMentions(text, resolved);
  const roleMentions = dispatch ? [] : eligibleRoleMentions(text, resolved, catalogs);

  const references: Reference[] = [...toolMentions, ...roleMentions].map((candidate) => ({
    ...candidate.mention.span,
    label: candidate.mention.label,
  }));
  let expandedText = applyReferences(text, references);

  if (dispatch) {
    const { span } = dispatch.mention.mention;
    // Every reference starts after the dispatch span, so its offsets still land.
    const before = expandedText.slice(0, span.start);
    const task = roleTask(expandedText.slice(span.end));
    const name = targetKey(dispatch.target);
    expandedText = task
      ? `${before}${roleDispatchPrefix(name)}\n\n${task}`
      : `${before}${roleNoTaskText(name)}`;
  }

  return {
    text: unescapeExpandedText(expandedText, settings),
    toolEntries: uniqueToolEntries(toolMentions, catalogs),
    roleEntries: uniqueRoleEntries(roleMentions, catalogs),
  };
}
/**
 * Expand the user messages the model is about to receive.
 *
 * This is the context seam's one interface. It owns per-part expansion, the
 * leading-role rule, one tool block after the last text part of a message, the
 * deduplication of that block, model-facing unescaping and change detection.
 * Non-user messages, non-text parts, and a message with nothing to expand are
 * returned by reference. `undefined` means no message changed.
 */
export function expandContextMessages<T extends ContextMessage>(
  messages: readonly T[],
  catalogs: Catalogs,
  settings: Settings,
): T[] | undefined {
  let changed = false;

  const next = messages.map((message) => {
    if (message.role !== "user" || message.content === undefined) return message;

    if (typeof message.content === "string") {
      const base = rewriteSkillMentions(message.content, settings);
      const { text, toolEntries, roleEntries } = expandText(base, catalogs, settings);
      let rewritten = text;
      if (roleEntries.length > 0) rewritten += `\n\n${roleBlockText(roleEntries)}`;
      if (toolEntries.length > 0) rewritten += `\n\n${toolBlockText(toolEntries)}`;
      if (rewritten === message.content) return message;
      changed = true;
      return { ...message, content: rewritten } as T;
    }

    let messageChanged = false;
    const allToolEntries: ToolEntry[] = [];
    const allRoleEntries: RoleEntry[] = [];
    let proseSeen = false;
    const content = message.content.map((part) => {
      if (!isTextPart(part)) return part;
      const base = rewriteSkillMentions(part.text, settings);
      const allowRole = !proseSeen;
      if (hasProseAfterSkillBlock(base)) proseSeen = true;
      const { text, toolEntries, roleEntries } = expandText(base, catalogs, settings, allowRole);
      allToolEntries.push(...toolEntries);
      allRoleEntries.push(...roleEntries);
      if (text === part.text) return part;
      messageChanged = true;
      return { ...part, text };
    });

    const toolEntries = dedupeEntries(allToolEntries);
    const roleEntries = dedupeEntries(allRoleEntries);
    if (toolEntries.length > 0 || roleEntries.length > 0) {
      const blocks = [
        ...(roleEntries.length > 0 ? [roleBlockText(roleEntries)] : []),
        ...(toolEntries.length > 0 ? [toolBlockText(toolEntries)] : []),
      ].join("\n\n");
      const lastText = content.findLastIndex((part) => isTextPart(part));
      const part = content[lastText];
      if (part && isTextPart(part)) {
        content[lastText] = { ...part, text: `${part.text}\n\n${blocks}` };
        messageChanged = true;
      }
    }

    if (!messageChanged) return message;
    changed = true;
    return { ...message, content } as T;
  });

  return changed ? next : undefined;
}
