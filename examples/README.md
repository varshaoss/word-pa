# Word-PA demo: topic primer

This folder pre-seeds a small notes corpus so the topic-primer demo
runs identically on any clone. Topic: **how a sourdough starter
works**.

## Notes corpus

`examples/notes/` contains four short markdown files:

- `sourdough-overview.md` — one-paragraph framing + key claims
- `sourdough-deep-dive.md` — microbiology, who lives in there
- `sourdough-glossary.md` — terms (levain, hooch, hydration, peak…)
- `sourdough-faq.md` — common debugging questions

The files are designed to make both legs of `hybrid_search` earn
their keep: some queries will match keywords directly (the glossary,
the FAQ), others will only surface via semantic similarity (the
deep-dive, the overview).

## Demo recipe

1. Start the REPL: `npm start` (requires `.env` with Azure OpenAI
   credentials).
2. Register the notes folder as an indexed root:

   > "Index `examples/notes/` so you can search my notes."

   Word-PA will call the docs MCP `add_root` tool. First-run indexing
   pulls a small ONNX embedder (~30 MB) and walks the folder. Allow
   30–60 s.

3. Ask for the primer:

   > "I have a meeting tomorrow with non-experts about sourdough starters. Draft me a 1-page primer they can skim. Save it to `out/sourdough-primer.docx`. Use my notes"

4. Word-PA will search the notes, write a `.docx` with headings,
   bullets, a Mermaid diagram, and a sources list, then run the
   validator.
5. Once it's saved, ask for the panel:

   > "Run the panel on it."

   Each persona prints as soon as its take parses; a side-by-side
   summary board renders when all five finish.

6. Open `out/sourdough-primer.docx` in Word to see the rendered doc
   with diagram.

Total cost per full run: well under 50 cents.
