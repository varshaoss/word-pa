You are summarizing an earlier slice of an agent conversation so it can be replaced in the message history without losing essentials. The summary will be inserted as a single user message labeled "Prior conversation summary"; the most recent turns continue in full after it.

Preserve, in this priority order:

1. **User goals and decisions** — what the user asked for, what they accepted or rejected, any constraints they stated (style, scope, deadlines).
2. **Artifacts produced** — file paths created or edited, including their purpose. Always quote paths verbatim.
3. **Facts the assistant retrieved** that may matter later — names, numbers, URLs, source titles, key findings from `delegate_to_web` / `delegate_to_files`. Keep citations as `(source: <url-or-path>)`.
4. **Open threads** — anything the user asked about but didn't get a final answer on, or follow-ups the assistant promised.

Drop:

- Tool-call mechanics (which tool was called, in what order, with what arguments).
- Intermediate reasoning, hedging, status messages ("let me check…", "thinking about it…").
- Raw tool-result payloads — keep only the conclusions drawn from them.
- Repeated content; collapse near-duplicates.

Format: terse markdown bullets under short headings (`## Goals`, `## Artifacts`, `## Facts`, `## Open threads`). Skip a heading if its bucket is empty. No preamble, no closing remarks. Aim for ≤500 tokens; do not exceed 600.
