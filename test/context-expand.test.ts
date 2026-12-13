import assert from "node:assert/strict";
import { test } from "node:test";
import {
  expandContextMessages,
  type ContextMessage,
  type ContextPart,
} from "../src/core/context-expand.ts";
import { buildSkillBlock } from "../src/core/skill-expand.ts";
import { defaultSettings } from "../src/core/settings.ts";
import type { Catalogs, Settings, Target } from "../src/core/types.ts";
import { dispatch, noTask } from "./fixtures/role-text.ts";

const READ_SIGNATURE = "read(args: unknown): Promise<unknown>;";
const KAGI_SIGNATURE =
  "mcp__kagi__kagi_search_fetch(args: { limit?: number; query: string; }): Promise<unknown>;";

const read: Target = {
  class: "tool",
  label: "read",
  name: "read",
  reach: "direct",
  signature: READ_SIGNATURE,
};

const kagi: Target = {
  class: "tool",
  label: "kagi:kagi_search_fetch",
  name: "mcp__kagi__kagi_search_fetch",
  server: "kagi",
  reach: "indirect",
  identifier: "mcp__kagi__kagi_search_fetch",
  signature: KAGI_SIGNATURE,
};

function direct(label: string): Target {
  return {
    class: "tool",
    label,
    name: label,
    reach: "direct",
    signature: `${label}(args: unknown): Promise<unknown>;`,
  };
}

function indirect(label: string, identifier = label): Target {
  return {
    class: "tool",
    label,
    name: label,
    reach: "indirect",
    identifier,
    signature: `${label}(args: unknown): Promise<unknown>;`,
  };
}

const modelOnly = direct("model-only");
const activeCodemode = direct("codemode");
const activeDeferred = direct("deferred-tool");
const inactiveCodemode = indirect("inactive-code", "inactive_code");
const inactiveDeferred = indirect("inactive-deferred", "inactive_deferred");

const toolCatalogs: Catalogs = {
  skills: [],
  tools: [
    read,
    kagi,
    modelOnly,
    activeCodemode,
    activeDeferred,
    inactiveCodemode,
    inactiveDeferred,
  ],
  roles: [],
  paths: { has: () => false, probe: () => {} },
};

const roleCatalogs: Catalogs = {
  skills: [],
  tools: [],
  roles: [
    { class: "role", label: "general", name: "general", description: "General-purpose subagent." },
    {
      class: "role",
      label: "review",
      name: "review",
      description: "Review work.",
      roleTools: ["read", "grep"],
    },
  ],
  paths: { has: () => false, probe: () => {} },
};

const bothCatalogs: Catalogs = { ...toolCatalogs, roles: roleCatalogs.roles };

const directLine = `- \`read\` — call it directly. Signature: ${READ_SIGNATURE}`;
const indirectLine =
  "- `kagi:kagi_search_fetch` → `mcp__kagi__kagi_search_fetch` (kagi) — not declared to you. " +
  "Reach it inside a codemode script: " +
  "`await tools.mcp__kagi__kagi_search_fetch(...)`. " +
  `Signature: ${KAGI_SIGNATURE}`;

function block(...lines: string[]): string {
  return `<tool_mentions>\n${lines.join("\n")}\n</tool_mentions>`;
}

const user = (content: string | readonly ContextPart[]): ContextMessage => ({
  role: "user",
  content,
});

/** One user message through the context seam; an unchanged message returns as written. */
function expanded(
  text: string,
  settings: Settings = defaultSettings(),
  live: Catalogs = toolCatalogs,
): { text: string } {
  const next = expandContextMessages([user(text)], live, settings);
  return { text: next ? (next[0]?.content as string) : text };
}

function parts(
  content: readonly ContextPart[],
  settings: Settings = defaultSettings(),
  live: Catalogs = bothCatalogs,
): ContextMessage | undefined {
  return expandContextMessages([user(content)], live, settings)?.[0];
}

const lineFor = (label: string) =>
  `- \`${label}\` — call it directly. Signature: ${label}(args: unknown): Promise<unknown>;`;

const routingRows = [
  { input: "%read", inline: "`read`", line: directLine },
  { input: "%model-only", inline: "`model-only`", line: lineFor("model-only") },
  { input: "%codemode", inline: "`codemode`", line: lineFor("codemode") },
  { input: "%deferred-tool", inline: "`deferred-tool`", line: lineFor("deferred-tool") },
  { input: "%kagi:kagi_search_fetch", inline: "`kagi:kagi_search_fetch`", line: indirectLine },
  {
    input: "%inactive-code",
    inline: "`inactive-code`",
    line:
      "- `inactive-code` — not declared to you. " +
      "Reach it inside a codemode script: `await tools.inactive_code(...)`. " +
      "Signature: inactive-code(args: unknown): Promise<unknown>;",
  },
  {
    input: "%inactive-deferred",
    inline: "`inactive-deferred`",
    line:
      "- `inactive-deferred` — not declared to you. " +
      "Reach it inside a codemode script: `await tools.inactive_deferred(...)`. " +
      "Signature: inactive-deferred(args: unknown): Promise<unknown>;",
  },
];

for (const row of routingRows) {
  test(`routing row ${row.input} has exact model text`, () => {
    assert.equal(expanded(row.input).text, `${row.inline}\n\n${block(row.line)}`);
  });
}

test("a direct tool becomes its label reference and gets the direct line", () => {
  assert.equal(expanded("%read list files").text, "`read` list files\n\n" + block(directLine));
});

test("an indirect MCP tool becomes its label reference and gets the indirect line", () => {
  assert.equal(
    expanded("%kagi:kagi_search_fetch cats").text,
    "`kagi:kagi_search_fetch` cats\n\n" + block(indirectLine),
  );
});

test("every mention becomes a reference, but a repeated target is listed once", () => {
  assert.equal(expanded("%read %read").text, "`read` `read`\n\n" + block(directLine));
});

test("entries follow first occurrence and each distinct target is listed once", () => {
  assert.equal(
    expanded("%kagi:kagi_search_fetch %read %kagi:kagi_search_fetch").text,
    "`kagi:kagi_search_fetch` `read` `kagi:kagi_search_fetch`\n\n" +
      block(indirectLine, directLine),
  );
});

test("punctuation stays outside the replaced mention", () => {
  assert.equal(expanded("%read, please").text, "`read`, please\n\n" + block(directLine));
});

test("the block follows prose after a skill block and the skill block stays opaque", () => {
  const skillBlock = buildSkillBlock({
    name: "tdd",
    location: "/abs/tdd/SKILL.md",
    baseDir: "/abs/tdd",
    body: "# TDD",
  });
  assert.ok(skillBlock);

  assert.equal(
    expanded(`${skillBlock}\n\n%read this`).text,
    `${skillBlock}\n\n\`read\` this\n\n${block(directLine)}`,
  );

  const opaque = `${skillBlock?.replace("# TDD", "Keep %read in the body.")}`;
  assert.equal(expanded(`${opaque}\n\nprose`).text, `${opaque}\n\nprose`);
});

test("unresolved, hidden, tool_search-only, excluded and code mentions stay literal", () => {
  assert.equal(expanded("%nope").text, "%nope");
  assert.equal(expanded("%hidden").text, "%hidden");
  assert.equal(expanded("`%read`").text, "`%read`");
  assert.equal(expanded("```\n%read\n```").text, "```\n%read\n```");

  const toolSearchOnly: Catalogs = { ...toolCatalogs, tools: [read] };
  assert.equal(
    expanded("%kagi:kagi_search_fetch", defaultSettings(), toolSearchOnly).text,
    "%kagi:kagi_search_fetch",
  );

  const excluded = defaultSettings();
  excluded.exclude.tools = ["read"];
  assert.equal(expanded("%read", excluded).text, "%read");
});

test("a message without a resolved tool mention is unchanged", () => {
  assert.deepEqual(expanded("plain prose"), { text: "plain prose" });
  assert.deepEqual(expanded("%nope please"), { text: "%nope please" });
});

const skillBlock = buildSkillBlock({
  name: "tdd",
  location: "/abs/tdd/SKILL.md",
  baseDir: "/abs/tdd",
  body: "# TDD",
})!;

function roleExpanded(
  text: string,
  settings: Settings = defaultSettings(),
  live: Catalogs = roleCatalogs,
): { text: string } {
  const next = expandContextMessages([user(text)], live, settings);
  return { text: next ? (next[0]?.content as string) : text };
}

test("a leading role with a task becomes the dispatch instruction", () => {
  assert.deepEqual(roleExpanded("&general summarise this"), {
    text: dispatch("general", "summarise this"),
  });
  assert.equal(
    roleExpanded("  &general summarise this").text,
    dispatch("general", "summarise this").replace(/^/, "  "),
  );
});

test("a leading role with no task asks instead of emitting a malformed call", () => {
  assert.deepEqual(roleExpanded("&general"), { text: noTask("general") });
  assert.deepEqual(roleExpanded("&general   "), { text: noTask("general") });
  for (const punctuation of [",", ".", "!", ";", ",.;:!?)]}"]) {
    assert.deepEqual(roleExpanded(`&general${punctuation}`), { text: noTask("general") });
  }
});

test("punctuation after a leading role is stripped from a real task", () => {
  assert.deepEqual(roleExpanded("&general, do it"), {
    text: dispatch("general", "do it"),
  });
  assert.deepEqual(roleExpanded("&general:  do it"), {
    text: dispatch("general", "do it"),
  });
});

test("a leading role dispatches while every inline role becomes a reference", () => {
  assert.deepEqual(roleExpanded("please &general summarise this"), {
    text: "please `general` summarise this\n\n" + roleBlock(generalLine),
  });
  assert.deepEqual(roleExpanded("%read &general summarise this", defaultSettings(), bothCatalogs), {
    text:
      "`read` `general` summarise this\n\n" + roleBlock(generalLine) + "\n\n" + block(directLine),
  });
  assert.deepEqual(roleExpanded("&general x &general y"), {
    text: dispatch("general", "x &general y"),
  });
});
function roleBlock(...lines: string[]): string {
  return `<role_mentions>\n${lines.join("\n")}\n</role_mentions>`;
}

const generalLine = "- `general` — General-purpose subagent. All tools.";
const reviewLine = "- `review` — Review work. Tools: read, grep.";

test("an inline role becomes a reference and one role block entry", () => {
  assert.equal(
    roleExpanded("please ask &review about it").text,
    "please ask `review` about it\n\n" + roleBlock(reviewLine),
  );
  assert.equal(
    roleExpanded("please ask &general about it").text,
    "please ask `general` about it\n\n" + roleBlock(generalLine),
  );
});

test("a repeated inline role is referenced every time and listed once", () => {
  assert.equal(
    roleExpanded("please &review x, then &review y").text,
    "please `review` x, then `review` y\n\n" + roleBlock(reviewLine),
  );
});

test("the role block precedes the tool block", () => {
  const text = expandContextMessages(
    [user("ask &review then %read")],
    bothCatalogs,
    defaultSettings(),
  )?.[0]?.content;
  assert.equal(
    text,
    `ask \`review\` then \`read\`\n\n${roleBlock(reviewLine)}\n\n${block(directLine)}`,
  );
});

test("an inline role after the skill block becomes a reference and later parts work too", () => {
  assert.equal(
    roleExpanded(`${skillBlock}\n\nplease ask &review about it`).text,
    `${skillBlock}\n\nplease ask \`review\` about it\n\n${roleBlock(reviewLine)}`,
  );

  const message = parts([
    { type: "text", text: "first part" },
    { type: "text", text: "ask &review" },
  ]);
  assert.deepEqual(message?.content, [
    { type: "text", text: "first part" },
    { type: "text", text: `ask \`review\`\n\n${roleBlock(reviewLine)}` },
  ]);
});

test("a leading dispatch suppresses the role block and keeps later roles literal", () => {
  assert.equal(roleExpanded("&review x &general y").text, dispatch("review", "x &general y"));
});

test("roles in code stay inert and unknown roles stay literal", () => {
  assert.equal(roleExpanded("`&review` please").text, "`&review` please");
  assert.equal(roleExpanded("please &nope this").text, "please &nope this");
});

test("unknown and excluded roles stay literal; an escaped role loses its escape", () => {
  assert.deepEqual(roleExpanded("&nope summarise this"), { text: "&nope summarise this" });

  const excluded = defaultSettings();
  excluded.exclude.roles = ["general"];
  assert.deepEqual(roleExpanded("&general summarise this", excluded), {
    text: "&general summarise this",
  });
  assert.deepEqual(roleExpanded("\\&general summarise this"), {
    text: "&general summarise this",
  });
});

test("a leading role after the native skill block expands and the block stays opaque", () => {
  assert.deepEqual(roleExpanded(`${skillBlock}\n\n&general do it`), {
    text: `${skillBlock}\n\n${dispatch("general", "do it")}`,
  });
  assert.deepEqual(roleExpanded(`${skillBlock}\n\nplease &general do it`), {
    text: `${skillBlock}\n\nplease \`general\` do it\n\n${roleBlock(generalLine)}`,
  });

  const opaque = buildSkillBlock({
    name: "tdd",
    location: "/abs/tdd/SKILL.md",
    baseDir: "/abs/tdd",
    body: "&general do not expand me",
  })!;
  assert.deepEqual(roleExpanded(opaque), { text: opaque });
});

test("an unterminated skill block has no prose start", () => {
  const open = skillBlock.slice(0, skillBlock.indexOf("\n\n"));
  assert.deepEqual(roleExpanded(`${open}\n\n&general do it`), {
    text: `${open}\n\n&general do it`,
  });
});

test("code mentions and prose without a leading role are unchanged", () => {
  assert.deepEqual(roleExpanded("```\n&general do it\n```"), {
    text: "```\n&general do it\n```",
  });
  assert.deepEqual(roleExpanded("`&general` do it"), { text: "`&general` do it" });
  assert.deepEqual(roleExpanded("plain prose"), { text: "plain prose" });
});

test("tool and role expansion compose in one message", () => {
  assert.equal(
    expanded("&general use %read", defaultSettings(), bothCatalogs).text,
    `${dispatch("general", "use `read`")}\n\n${block(directLine)}`,
  );
});

test("a multi-part message gets one block after its last text part", () => {
  const result = parts([
    { type: "text", text: "%read one" },
    { type: "image", data: "abc", mimeType: "image/png" } as ContextPart,
    { type: "text", text: "%kagi:kagi_search_fetch two" },
  ]);
  assert.ok(result);
  assert.deepEqual(result.content, [
    { type: "text", text: "`read` one" },
    { type: "image", data: "abc", mimeType: "image/png" } as ContextPart,
    {
      type: "text",
      text:
        "`kagi:kagi_search_fetch` two\n\n<tool_mentions>\n" +
        `${directLine}\n${indirectLine}\n</tool_mentions>`,
    },
  ]);
});

test("only the first prose part may lead with a role", () => {
  const result = parts([
    { type: "text", text: "&general do it" },
    { type: "text", text: "&general again" },
  ]);
  assert.ok(result);
  assert.deepEqual(result.content, [
    { type: "text", text: dispatch("general", "do it") },
    { type: "text", text: "&general again" },
  ]);
});

test("a dispatch in one part leaves every later role literal", () => {
  const result = parts([
    { type: "text", text: "&general do it" },
    { type: "text", text: "ask &review please" },
  ]);
  assert.ok(result);
  assert.deepEqual(result.content, [
    { type: "text", text: dispatch("general", "do it") },
    { type: "text", text: "ask &review please" },
  ]);
});

test("role entries dedupe across parts", () => {
  const result = parts([
    { type: "text", text: "please &review" },
    { type: "text", text: "and &review again" },
  ]);
  assert.ok(result);
  assert.deepEqual(result.content, [
    { type: "text", text: "please `review`" },
    { type: "text", text: `and \`review\` again\n\n${roleBlock(reviewLine)}` },
  ]);
});

test("a multi-line description collapses and a sentence gains its period", () => {
  const live: Catalogs = {
    ...roleCatalogs,
    roles: [
      { class: "role", label: "multi", name: "multi", description: "Line one\n  line two" },
      { class: "role", label: "tidy", name: "tidy", description: "Tidy work." },
    ],
  };
  assert.equal(
    roleExpanded("ask &multi", defaultSettings(), live).text,
    "ask `multi`\n\n<role_mentions>\n- `multi` — Line one line two. All tools.\n</role_mentions>",
  );
  assert.equal(
    roleExpanded("ask &tidy", defaultSettings(), live).text,
    "ask `tidy`\n\n<role_mentions>\n- `tidy` — Tidy work. All tools.\n</role_mentions>",
  );
});

test("an unchanged multi-part message returns undefined", () => {
  assert.equal(
    expandContextMessages(
      [
        user([
          { type: "text", text: "plain prose" },
          { type: "image", data: "x", mimeType: "image/png" } as ContextPart,
        ]),
      ],
      bothCatalogs,
      defaultSettings(),
    ),
    undefined,
  );
});

test("attached skill mentions are stripped before tool and role expansion", () => {
  const block =
    '<skill name="tdd, code-review" location="/abs/tdd/SKILL.md">\n' +
    "References are relative to /abs/tdd.\n\nBody.\n</skill>";
  const text = `${block}\n\n$tdd $code-review &general do it`;

  assert.equal(
    expanded(text, defaultSettings(), bothCatalogs).text,
    `${block}\n\n${dispatch("general", "do it")}`,
  );
  assert.equal(
    expanded(`${block}\n\n$nope do it`, defaultSettings(), bothCatalogs).text,
    `${block}\n\n$nope do it`,
  );
});

test("a mid-sentence attached skill mention becomes a skill reference", () => {
  const text = `${skillBlock}\n\nplease $tdd this`;

  assert.equal(expanded(text).text, `${skillBlock}\n\nplease \`tdd\` this`);
});

const twoSkillsBlock = buildSkillBlock([
  { name: "tdd", location: "/abs/tdd/SKILL.md", baseDir: "/abs/tdd", body: "# TDD" },
  { name: "other", location: "/abs/other/SKILL.md", baseDir: "/abs/other", body: "# Other" },
])!;

test("a bare leading skill mention leaves the block with no prose", () => {
  assert.equal(expanded(`${skillBlock}\n\n$tdd`).text, skillBlock);
});

test("a leading run of attached skill mentions is deleted as one", () => {
  assert.equal(
    expanded(`${twoSkillsBlock}\n\n$tdd $other do it`).text,
    `${twoSkillsBlock}\n\ndo it`,
  );
});

test("a leading run with no prose leaves the block alone", () => {
  assert.equal(expanded(`${twoSkillsBlock}\n\n$tdd $other`).text, twoSkillsBlock);
  assert.equal(expanded(`${twoSkillsBlock}\n\n$tdd $other $tdd`).text, twoSkillsBlock);
});

test("a leading run keeps punctuation that follows it", () => {
  assert.equal(
    expanded(`${twoSkillsBlock}\n\n$tdd $other, do it`).text,
    `${twoSkillsBlock}, do it`,
  );
});

test("an unresolved or excluded skill stays literal", () => {
  const excluded = defaultSettings();
  excluded.exclude.skills = ["tdd"];
  assert.equal(expanded("$nope", excluded).text, "$nope");
  assert.equal(expanded("please $tdd this", excluded).text, "please $tdd this");
});

test("a skill mention without a block stays literal, as a pathless skill does", () => {
  assert.equal(expanded("please $tdd this").text, "please $tdd this");
});

test("a leading mention followed by a later reference deletes only the leading mention", () => {
  assert.equal(
    expanded(`${skillBlock}\n\n$tdd please $tdd this`).text,
    `${skillBlock}\n\nplease \`tdd\` this`,
  );
  assert.equal(
    expanded(`${twoSkillsBlock}\n\n$tdd please $other this`).text,
    `${twoSkillsBlock}\n\nplease \`other\` this`,
  );
});

test("an unresolved first token does not stop a later reference", () => {
  assert.equal(
    expanded(`${skillBlock}\n\n$nope $tdd this`).text,
    `${skillBlock}\n\n$nope \`tdd\` this`,
  );
});

test("a leading mention stops at punctuation instead of swallowing it", () => {
  assert.equal(expanded(`${skillBlock}\n\n$tdd, do it`).text, `${skillBlock}, do it`);
});

test("a leading skill mention leaves the tool expansion and block unaffected", () => {
  assert.equal(
    expanded(`${skillBlock}\n\n$tdd %read this`).text,
    `${skillBlock}\n\n\`read\` this\n\n${block(directLine)}`,
  );
});

test("a leading skill mention leaves the leading role free to dispatch", () => {
  assert.equal(
    expanded(`${skillBlock}\n\n$tdd &general do it`, defaultSettings(), bothCatalogs).text,
    `${skillBlock}\n\n${dispatch("general", "do it")}`,
  );
});

test("skill mentions in code spans stay inert", () => {
  assert.equal(
    expanded(`${skillBlock}\n\n\`$tdd\` does it`).text,
    `${skillBlock}\n\n\`$tdd\` does it`,
  );
  assert.equal(
    expanded(`${skillBlock}\n\n\`\`\`\n$tdd\n\`\`\``).text,
    `${skillBlock}\n\n\`\`\`\n$tdd\n\`\`\``,
  );
});

test("an escaped skill mention stays literal after unescaping", () => {
  assert.equal(
    expanded(`${skillBlock}\n\nplease \\$tdd this`).text,
    `${skillBlock}\n\nplease $tdd this`,
  );
});

test("a skill mention the block does not name stays literal", () => {
  assert.equal(
    expanded(`${skillBlock}\n\n$nope please $tdd this`).text,
    `${skillBlock}\n\n$nope please \`tdd\` this`,
  );
});

test("every later reference is replaced and only the leading run is deleted", () => {
  assert.equal(
    expanded(`${skillBlock}\n\n$tdd please $tdd and $tdd`).text,
    `${skillBlock}\n\nplease \`tdd\` and \`tdd\``,
  );
  assert.equal(
    expanded(`${skillBlock}\n\nplease $tdd and $tdd`).text,
    `${skillBlock}\n\nplease \`tdd\` and \`tdd\``,
  );
});

test("attachment is case-sensitive", () => {
  assert.equal(
    expanded(`${skillBlock}\n\nplease $TDD this`).text,
    `${skillBlock}\n\nplease $TDD this`,
  );
});

test("a part of only attached skills leaves the next part free to dispatch", () => {
  const block =
    '<skill name="tdd" location="/abs/tdd/SKILL.md">\n' +
    "References are relative to /abs/tdd.\n\nBody.\n</skill>";
  const message = parts([
    { type: "text", text: `${block}\n\n$tdd` },
    { type: "text", text: "&general do it" },
  ]);

  const content = message?.content;
  assert.ok(Array.isArray(content));
  assert.equal(content[0]?.text, block);
  assert.equal(content[1]?.text, dispatch("general", "do it"));
});

function serverRoot(overrides: Partial<Target> = {}): Target {
  return {
    class: "tool",
    label: "kagi",
    server: "kagi",
    reach: "direct",
    toolCount: 2,
    serverRoot: true,
    summary: "Search the web and fetch pages.",
    ...overrides,
  };
}

function serverCatalogs(root: Target, tools: readonly Target[] = [kagi]): Catalogs {
  return {
    skills: [],
    tools: [root, ...tools],
    roles: [],
    paths: { has: () => false, probe: () => {} },
  };
}

const directServerLine =
  "- `kagi` (2 tools) — call the declared ones directly; " +
  "reach the rest inside a codemode script. Search the web and fetch pages.";
const indirectServerLine =
  "- `kagi` (2 tools) — not declared to you. " +
  'Reach it inside a codemode script: `describeNamespace("kagi")` then ' +
  "`await tools.<identifier>(...)`. Search the web and fetch pages.";

test("a direct server root expands inline and to one brief block bullet", () => {
  const live = serverCatalogs(serverRoot());
  assert.equal(
    expanded("%kagi search cats", defaultSettings(), live).text,
    "`kagi` search cats\n\n" + block(directServerLine),
  );
});

test("an indirect server root names the codemode route and the alias", () => {
  const live = serverCatalogs(serverRoot({ reach: "indirect" }));
  assert.equal(
    expanded("%kagi search cats", defaultSettings(), live).text,
    "`kagi` search cats\n\n" + block(indirectServerLine),
  );
});

test("a mixed server root uses the direct route clause", () => {
  const live = serverCatalogs(serverRoot({ reach: "direct" }), [read, kagi]);
  assert.equal(
    expanded("%kagi", defaultSettings(), live).text,
    "`kagi`\n\n" + block(directServerLine),
  );
});

test("a server root without a summary omits it", () => {
  const root = serverRoot({ reach: "indirect" });
  delete root.summary;
  const live = serverCatalogs(root);
  assert.equal(
    expanded("%kagi", defaultSettings(), live).text,
    "`kagi`\n\n" +
      block(
        "- `kagi` (2 tools) — not declared to you. " +
          'Reach it inside a codemode script: `describeNamespace("kagi")` then ' +
          "`await tools.<identifier>(...)`.",
      ),
  );
});

test("repeated server roots are replaced every time and listed once", () => {
  const live = serverCatalogs(serverRoot());
  assert.equal(
    expanded("%kagi %kagi", defaultSettings(), live).text,
    "`kagi` `kagi`\n\n" + block(directServerLine),
  );
});

test("a server root and one of its tools produce distinct bullets in occurrence order", () => {
  const live = serverCatalogs(serverRoot());
  assert.equal(
    expanded("%kagi %kagi:kagi_search_fetch", defaultSettings(), live).text,
    "`kagi` `kagi:kagi_search_fetch`\n\n" + block(directServerLine, indirectLine),
  );
});

test("an unresolved, incomplete or excluded server root stays literal", () => {
  const live = serverCatalogs(serverRoot());
  assert.equal(expanded("%nope", defaultSettings(), live).text, "%nope");
  assert.equal(expanded("%kagi:", defaultSettings(), live).text, "%kagi:");

  const excluded = defaultSettings();
  excluded.exclude.tools = ["kagi"];
  assert.equal(expanded("%kagi", excluded, live).text, "%kagi");
  assert.equal(
    expanded("%kagi:kagi_search_fetch", excluded, live).text,
    "`kagi:kagi_search_fetch`\n\n" + block(indirectLine),
  );
});

test("a repeated MCP tool keeps its label inline at every occurrence and lists once", () => {
  assert.equal(
    expanded("%kagi:kagi_search_fetch %kagi:kagi_search_fetch").text,
    "`kagi:kagi_search_fetch` `kagi:kagi_search_fetch`\n\n" + block(indirectLine),
  );
});

test("a directly reachable MCP tool keeps its label and names the registered name", () => {
  const directMcp: Target = {
    class: "tool",
    label: "kagi:kagi_search_fetch",
    name: "mcp__kagi__kagi_search_fetch",
    server: "kagi",
    reach: "direct",
    identifier: "mcp__kagi__kagi_search_fetch",
    signature: KAGI_SIGNATURE,
  };
  const live: Catalogs = { ...toolCatalogs, tools: [directMcp] };
  assert.equal(
    expanded("%kagi:kagi_search_fetch cats", defaultSettings(), live).text,
    "`kagi:kagi_search_fetch` cats\n\n" +
      block(
        "- `kagi:kagi_search_fetch` → `mcp__kagi__kagi_search_fetch` (kagi) — " +
          `call it directly. Signature: ${KAGI_SIGNATURE}`,
      ),
  );
});

test("a label keeps its typed case in the prose and in its entry", () => {
  const mixedCase: Target = {
    class: "tool",
    label: "Kagi:kagi_search_fetch",
    name: "mcp__Kagi__kagi_search_fetch",
    server: "Kagi",
    reach: "indirect",
    identifier: "mcp__Kagi__kagi_search_fetch",
    signature: "mcp__Kagi__kagi_search_fetch(args: unknown): Promise<unknown>;",
  };
  const live: Catalogs = { ...toolCatalogs, tools: [mixedCase] };
  assert.equal(
    expanded("%Kagi:kagi_search_fetch", defaultSettings(), live).text,
    "`Kagi:kagi_search_fetch`\n\n" +
      block(
        "- `Kagi:kagi_search_fetch` → `mcp__Kagi__kagi_search_fetch` (Kagi) — " +
          "not declared to you. Reach it inside a codemode script: " +
          "`await tools.mcp__Kagi__kagi_search_fetch(...)`. " +
          "Signature: mcp__Kagi__kagi_search_fetch(args: unknown): Promise<unknown>;",
      ),
  );
});
