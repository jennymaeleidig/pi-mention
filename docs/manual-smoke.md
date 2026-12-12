# Manual mention smoke checklist

Run in an interactive pi session with the extension loaded. The automated suite
covers the pure seams and the fake-editor install; this checklist covers the
host TUI, which the suite cannot drive.

- [ ] `$skill` renders its native `[skill]` row, then the typed message with
      the `$skill` mention still visible.
- [ ] `please $skill this` reaches the model as ``please `skill` this``, while
      a leading `$skill` is removed because the block names it.
- [ ] A multi-skill message shows one row naming every distinct skill and one
      combined block; a repeated skill is attached once.
- [ ] A pathless or unresolved `$skill` stays literal without a notice.
- [ ] `%tool` becomes its label in backticks and produces one
      `<tool_mentions>` block.
- [ ] A repeated `%tool` is referenced every time but listed once.
- [ ] `%server:tool` keeps `server:tool` inline, and its block entry names
      `mcp__server__tool`.
- [ ] `%server` resolves to its server root, expands inline to the alias, and
      produces one brief server line with its tool count and route.
- [ ] The server row appears above that server's tools in the picker.
- [ ] A leading `&role` becomes the dispatch prefix; a later role stays literal.
- [ ] `\` escapes survive the transcript and disappear from the model message.
- [ ] Skills, tools, roles, paths and URLs use their configured colours.
- [ ] An escaped-space path such as `@my\ notes/today.md` colours as one path
      span and resolves.
- [ ] Unresolved and excluded mentions use their fallback colours.
- [ ] `$`, `%` and `&` open their pickers; Tab completes with the suffix.
- [ ] A path that appears while typing recolours after the probe lands.
- [ ] Invalid `piMention` settings produce one warning at `session_start`.
- [ ] The plain editor and a vim editor both keep their frame and colours.
