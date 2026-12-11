# Two expansion seams: input for skills, context for tools and roles

## Context

Pi renders its native `[skill] name (ctrl+o to expand)` row only when the whole
user message is the canonical `<skill>` block, optionally followed by `\n\n` and
the request. That block must be produced before Pi persists the message, so a
skill mention has to rewrite the message at the `input` event.

Tool and role mentions have no native presentation. Rewriting them at `input`
would replace the typed tokens in the transcript with registered names, a
`<tool_mentions>` block and a dispatch prefix. That loses what the user typed and
buys no rendering.

## Decision

Use two seams:

- `$skill` expands in an `input` handler: one native block first, the full typed
  message after `\n\n` with its mentions kept.
- `%tool` and `&role` expand in a `context` handler, model-facing only; the
  transcript keeps the typed tokens. That handler also deletes a leading run of
  attached skill mentions and turns later ones into skill references in the
  model-facing prose.

Both seams share the same parser, resolver and expansion contract. A skill block
is opaque to the context seam.

## Consequences

- The transcript is truthful: skills show Pi's native row plus the user's typed
  message; tools and roles show what was typed.
- `$skill` cannot stay inline; the typed message moves after the block. Every
  distinct resolved skill can share one block whose row names them all, but the
  row is still one collapsed Pi component.
- The context seam must skip the skill block when expanding tools and roles, and
  must delete a leading run of attached skill mentions and turn later ones into
  skill references, so the model does not see the token twice and a leading role
  still dispatches.

The alternative — expand everything at `input` — was rejected because it would
rewrite the transcript for no rendering benefit and would still not make
mid-sentence role dispatch unambiguous.
