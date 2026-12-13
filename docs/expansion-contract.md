# Expansion contract

What the model receives for each expandable mention class, and what the transcript
shows. Settled in [#10](https://github.com/jennymaeleidig/pi-mention/issues/10).

Grammar is in [mention-grammar.md](./mention-grammar.md); vocabulary is in
[GLOSSARY.md](../GLOSSARY.md).

## Two seams

- **`$skill` expands at input.** It rewrites the message, because Pi renders the
  native skill row only when the whole message is the canonical skill block.
  The typed message, including its mentions, follows the block; the context
  seam later deletes a leading run of attached mentions and writes later ones as
  skill references.
- **`%tool` and `&role` expand at context.** They rewrite the expanded message
  only; the transcript keeps what was typed.

Both seams skip fenced and inline code. The transcript keeps every escape
exactly as typed. The model-facing expanded message drops the backslash in the
user's prose — never inside a skill block body — and the context seam performs
that unescaping.

Expansion is all-or-nothing per mention: an unresolved or excluded mention stays
literal everywhere, and no partial block is emitted.

## Order

1. Parse code ranges and mentions with the grammar.
2. If any `$skill` mention resolves, build one block naming every distinct
   resolved skill, and append the full typed message after `\n\n`. A message
   that is only attached skill mentions and whitespace gets the block alone.
3. At the context seam, delete a leading run of attached skill mentions and
   write later ones as skill references.
4. If the prose begins with a `&role`, replace it with the dispatch prefix and
   leave the task text after a blank line. No role then becomes a reference.
5. Otherwise, turn every resolved `&role` mention into a role reference and
   append one role block.
6. Turn `%tool` mentions in the remaining prose into tool references, then
   append one tool block after the role block.
7. Unescape `\%`, `\$`, `\&` for the model only. The input seam persists the
   escape in the transcript, and the skill block body is opaque.

A skill block is opaque: `%` and `&` inside it are never expanded. "Leading"
for a role mention means the first non-whitespace token of the **prose**, after
any skill block and after a leading run of attached skill mentions is deleted.

## Skill

One source produces the canonical block byte-exact:

```text
<skill name="tdd" location="/abs/path/to/tdd/SKILL.md">
References are relative to /abs/path/to/tdd.

<SKILL.md body with frontmatter stripped and trimmed>
</skill>
```

Every distinct resolved `$skill` mention is attached. Several skills share one
block whose `name` lists them in first-occurrence order and whose body carries
one `## <name>` section per skill; each later section has its own
`References are relative to …` line.

When the message carries anything beyond attached skill mentions and whitespace
— prose, punctuation, an unresolved mention, or another token class — the full
typed message follows after `\n\n`, with the mention kept rather than removed.
A message that is only attached skill mentions and whitespace produces the
block alone: the native row already names them, so no tail is written and
nothing is left to rewrite later. At the context seam, a leading run of attached
skill mentions is deleted, because the block immediately above names those
skills. Every later attached mention becomes a skill reference: its label in
backticks, in place, with no adjacent whitespace removed. The model therefore
keeps the pointer without receiving the token twice, and a leading `&role` still
expands.

- Every distinct resolved `$skill` mention is eligible. Unresolved and
  excluded skills stay literal, and a repeated target is attached once.
- If the message already begins with a canonical block, the input seam leaves
  it untouched: it never builds a second block or rewrites the restored one.
- Normalize CRLF, strip frontmatter, trim.
- If any skill name or path contains a `"` or a newline, or any body contains a
  line `</skill>`, do not build the block: leave every mention literal and
  notify once when there is a UI.
- A pathless skill stays in the color and picker catalogs but has no SKILL.md to
  read. The input seam treats it as unresolved and leaves it literal without a
  notice.
- The transcript shows Pi's collapsed `[skill] name (ctrl+o to expand)` row,
  then the typed user message with the mentions still visible.

## Tool

A resolved tool mention becomes a **tool reference**: its label in backticks, in
place. One `<tool_mentions>` block is appended after the prose. An entry leads
with the label only when the label differs from the registered name, so the
model never derives one from the other.

```text
<tool_mentions>
- `bash` — call it directly. Signature: bash(args: { command: string; timeout?: number; }): Promise<unknown>;
- `kagi:kagi_search_fetch` → `mcp__kagi__kagi_search_fetch` (kagi) — not declared to you. Reach it inside a codemode script: `await tools.mcp__kagi__kagi_search_fetch(...)`. Signature: mcp__kagi__kagi_search_fetch(args: { limit?: number; query: string; }): Promise<unknown>;
</tool_mentions>
```

- One entry per distinct target, in first-occurrence order. A repeated mention
  is referenced every time and listed once. An entry's label is the first one
  the user wrote for that target. When the label equals the registered name the
  bullet is exactly `label`; otherwise it reads
  `label` → `registered name` (server).
- Direct means the tool is active and declared, including active `codemode` or
  `deferred` tools: "call it directly."
- Indirect means an inactive `codemode` or `deferred` tool while `codemode` is
  active: "not declared to you. Reach it inside a codemode script:
  `await tools.<identifier>(...)`."
- A tool reachable only through `tool_search` is **omitted from the catalog**.
  That route activates the tool, and a mention never activates.
- Signatures come from `@earendil-works/pi-codemode@1.5.2/declarations`, rendered
  with `inputMaxChars: 240`, flattened to one line, `//` comment lines dropped,
  and capped at 280 characters with an ellipsis. Output is `Promise<unknown>`
  because pi exposes no output schema.
- The block is appended after the prose. If a skill block is present, the model
  sees `skill block\n\nprose\n\ntool block`.
- The transcript keeps the typed `%tool` tokens; only the expanded message has
  the tool references and the block.

## Server

A resolved server mention becomes a tool reference: its backticked alias, in
place. It contributes one entry to the same `<tool_mentions>` block, rendered by
the tool-block renderer.

```text
<tool_mentions>
- `kagi` (2 tools) — call the declared ones directly; reach the rest inside a codemode script. Search the web and fetch pages.
- `other` (3 tools) — not declared to you. Reach it inside a codemode script: `describeNamespace("other")` then `await tools.<identifier>(...)`.
</tool_mentions>
```

- A server root exists for a namespace with at least one catalog-visible tool.
  Its alias is the label; the raw namespace id is never mentionable.
- The bullet carries the alias, the reachable tool count, one route clause and
  the namespace summary when present. The summary is the namespace's
  instructions collapsed to one line, else its description, else nothing.
- `direct` means at least one reachable tool is direct: "call the declared ones
  directly; reach the rest inside a codemode script." Otherwise the server is
  `indirect`: the codemode route, with `describeNamespace("<alias>")` then
  `await tools.<identifier>(...)`.
- No tool names, identifiers or signatures are enumerated.
- A server root and its tools are distinct targets: mentioning both yields both
  bullets, in first-occurrence order.
- The transcript keeps the typed `%server`; only the expanded message has the
  alias reference and the block.

## Agent role

Only a leading role mention dispatches: the first non-whitespace token of the
prose. Every other resolved role mention becomes a role reference — its label in
backticks, in place — and one `<role_mentions>` block follows the prose. A
leading dispatch suppresses the block, and every later role mention then stays
literal: a message either dispatches or becomes role references. The role body is never
inlined.

With a task, replace the mention in place with:

```text
[subagent dispatch: role "general"]
Call the `subagent` tool now and delegate the rest of this message to the `general` role. Call it with `tasks: [{ "agent": "general", "task": "<the rest of this message>" }]`, using the text after this line as the `task` brief. Make the brief self-contained: if it refers to earlier conversation, restate what the subagent needs, but keep the user's intent and wording. Do not do the task yourself.

<task text>
```

With no task text, replace the mention with:

```text
[subagent dispatch: role "general"]
The user selected the `general` role but gave no task. Do not call the `subagent` tool. Ask the user what to delegate to `general`.
```

- The transcript keeps the typed `&role` token; only the expanded message has
  the dispatch prefix.
- A task that is only whitespace and `,.;:!?)]}` is no task. Leading whitespace
  and that punctuation are stripped from a real task, so `&general, do it`
  dispatches the task `do it`.
- A role that resolves to a profile-only name is unresolved and stays literal.

### Role block

One `<role_mentions>` block follows the prose, with one entry per distinct
role target in first-occurrence order. Its description is collapsed to one
line, and the declared tool restriction is shown verbatim; globs are never
resolved.

```text
<role_mentions>
- `general` — General-purpose subagent. All tools.
- `reviewer` — Code review specialist. Tools: read, grep, codegraph_*.
</role_mentions>
```

- A role with no declared `tools` says `All tools.`; one with a restriction
  says `Tools: <patterns, comma-joined>.`. `undefined` never means "no tools".
- A role with no description keeps only the tools clause.
- A repeated role mention is referenced every time and listed once. The label
  is the one the user wrote.
- The block sits after the prose and before the `<tool_mentions>` block.
- Unresolved, excluded and out-of-catalog roles stay literal, in code and in a
  skill block alike.
- The transcript keeps the typed `&role` token; only the expanded message has
  the reference and the block.

## Table

`M` is the expanded message; `T` is the transcript.

| Input                            | Target                | M                                                      | T                                               |
| -------------------------------- | --------------------- | ------------------------------------------------------ | ----------------------------------------------- |
| `$tdd please review this`        | skill `tdd`           | skill block + `\n\nplease review this`                 | `[skill] tdd` row + `$tdd please review this`   |
| `please $tdd this`               | skill `tdd`           | skill block + \`\n\nplease \`tdd\` this\`              | `[skill] tdd` row + `please $tdd this`          |
| `$tdd please $tdd this`          | skill `tdd`           | skill block + \`\n\nplease \`tdd\` this\`              | `[skill] tdd` row + `$tdd please $tdd this`     |
| `$tdd`                           | skill `tdd`           | skill block                                            | `[skill] tdd` row + `$tdd`                      |
| `$tdd $other do it`              | skills `tdd`, `other` | combined skill block + `\n\ndo it`                     | `[skill] tdd, other` row + `$tdd $other do it`  |
| `$tdd $other`                    | skills `tdd`, `other` | combined skill block                                   | `[skill] tdd, other` row + `$tdd $other`        |
| `$tdd $other, do it`             | skills `tdd`, `other` | combined skill block + `, do it`                       | `[skill] tdd, other` row + `$tdd $other, do it` |
| `$tdd, do it`                    | skill `tdd`           | skill block + `, do it`                                | `[skill] tdd` row + `$tdd, do it`               |
| `$nope $tdd`                     | skill `tdd`           | skill block + \`\n\n$nope \`tdd\`\`                    | `[skill] tdd` row + `$nope $tdd`                |
| `$nope`                          | none                  | `$nope`                                                | `$nope`                                         |
| `$tdd please \$PATH`             | skill `tdd`           | skill block + `\n\nplease $PATH`                       | `[skill] tdd` row + `$tdd please \$PATH`        |
| `%bash list files`               | tool `bash`, direct   | `` `bash` list files `` + tool block                   | `%bash list files`                              |
| `%kagi:kagi_search_fetch cats`   | tool, indirect        | `` `kagi:kagi_search_fetch` cats `` + tool block       | `%kagi:kagi_search_fetch cats`                  |
| `%kagi list`                     | server `kagi`, direct | `` `kagi` list `` + tool block                         | `%kagi list`                                    |
| `%kagi %kagi:kagi_search_fetch`  | server + tool         | `` `kagi` `kagi:kagi_search_fetch` `` + block          | `%kagi %kagi:kagi_search_fetch`                 |
| `%bash %bash`                    | tool `bash`           | `` `bash` `bash` `` + one tool block entry             | `%bash %bash`                                   |
| `%bash, please`                  | tool `bash`           | `` `bash`, please `` + tool block                      | `%bash, please`                                 |
| `&general summarise this`        | role `general`        | dispatch prefix + `\n\nsummarise this`                 | `&general summarise this`                       |
| `please &general summarise this` | role `general`        | ``please `general` summarise this`` + role block       | `please &general summarise this`                |
| `&general`                       | role `general`        | no-task dispatch text                                  | `&general`                                      |
| `please &general then &general`  | role `general`        | `` please `general` then `general` `` + one role entry | `please &general then &general`                 |
| `&general,`                      | role `general`        | no-task dispatch text                                  | `&general,`                                     |
| `&general, do it`                | role `general`        | dispatch prefix + `\n\ndo it`                          | `&general, do it`                               |
| `&general x &general y`          | role `general`        | dispatch prefix + `\n\nx &general y`                   | unchanged                                       |
| `\$PATH`                         | none                  | `$PATH`                                                | `\$PATH`                                        |
| fenced `%bash`                   | none                  | unchanged                                              | unchanged                                       |
| `$tdd %read this`                | skill + tool          | skill block + `\n\n` + `` `read` this `` + tool block  | `[skill] tdd` row + `$tdd %read this`           |
| `$tdd &general do it`            | skill + role          | skill block + `\n\n` + dispatch prefix + `\n\ndo it`   | `[skill] tdd` row + `$tdd &general do it`       |

## Seam

There are two pure expansion seams:

```ts
expandSkill(
  message: string,
  resolved: ResolvedMention[],
  options?: ExpandOptions,
): ExpandedMessage

expandContextMessages(
  messages: ContextMessage[],
  catalogs: Catalogs,
  settings: Settings,
): ContextMessage[] | undefined
```

`expandSkill` takes the message text, the already-resolved mentions and optional
adapter-supplied skill sources. It returns the expanded text plus the skill
block to use at input and, when a resolved skill cannot become a block, the
failure for the adapter's one notice. The `pi` adapter supplies a `SkillSource`
(location, base directory and frontmatter-stripped body) through
`options.skillSource`, so expansion never reads a file itself.

`expandContextMessages` takes the user messages and the plain-data catalogs. It
owns per-part expansion, the leading-role rule, the role and tool blocks after
the last text part of a message, deduplication, unescaping and change detection.
It returns `undefined` when nothing changed, keeping a no-op context event free
of an event result. Tool mentions become tool references and share one block.
Only the first non-whitespace prose token, after any native skill block, may
become the role dispatch prefix; every other resolved role mention becomes a
role reference and a `<role_mentions>` block entry, unless a dispatch already
fired. The role body is never read or inlined.

Neither seam performs I/O, registers anything, activates anything, or edits the
prompt's tool section. Both keep unresolved, excluded and out-of-catalog
mentions literal.
