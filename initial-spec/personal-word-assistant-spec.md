# Personal Word Assistant - Spec

## Overview

Your own personal assistant that knows you!
An AI-powered personal assistant that helps users create, edit, and improve Microsoft Word documents through natural language conversation. Users describe what they need - a report, a proposal, a formatted table, a rewrite of an existing document - and the assistant produces or modifies `.docx` files accordingly.

Built as a multi-agent system: an orchestrator decomposes requests and delegates to specialized sub-agents, each context-isolated with their own tools and reasoning loops. No agent frameworks - raw LLM API calls, hand-built agent loops.

**Team:** 2 people, 2-3 weeks

---

## What It Does

The assistant works with Word documents in three modes:

### 1. Create

Generate new Word documents from a description.

- "Write a project proposal for migrating our database to PostgreSQL"
- "Create a meeting agenda for tomorrow's standup"
- "Draft a cover letter for a software engineering position"
- "Make a table comparing AWS, Azure, and GCP pricing tiers"

The assistant produces a formatted `.docx` with appropriate structure - headings, paragraphs, tables, lists, page layout - based on the document type and user instructions.

### 2. Edit

Read an existing Word document and modify it based on instructions.

- "Make the executive summary shorter and more direct"
- "Add a risks section after the timeline"
- "Convert the bullet points in section 3 into a numbered list"
- "Update all the dates from 2025 to 2026"
- "Rewrite this for a non-technical audience"

The assistant preserves existing formatting and structure where possible, modifying only what was requested.

### 3. Improve

Analyze a document and suggest or apply improvements.

- "Review this report for clarity and tone"
- "Make the formatting consistent throughout"
- "This proposal is too long, tighten it up"
- "Check that all sections follow the same heading structure"
- "Improve the transitions between sections"

The assistant can explain what it would change before making edits, or apply changes directly when asked.

---

## Supporting Capabilities

### Memory & Preferences

The assistant remembers across sessions:

- **User preferences** - default font, margins, tone, formatting style
- **Document history** - what was created or edited previously, so users can reference past work
- **Conversation context** - within a session, maintains context; compacts automatically for long sessions

### Web Research 

- Search the web when the user needs content the assistant doesn't have
- "Write a summary of the latest OWASP top 10 - look it up"
- Supporting capability, not the primary focus

---

## Architecture

```
                    ┌──────────────────────────────┐
                    │           USER               │
                    │     (CLI / Chat Interface)    │
                    └──────────────┬───────────────┘
                                   │
                                   v
                    ┌──────────────────────────────┐
                    │      ORCHESTRATOR AGENT       │
                    │                               │
                    │  - Understands user intent     │
                    │  - Decomposes into sub-tasks   │
                    │  - Delegates to sub-agents     │
                    │  - Synthesizes final response  │
                    │  - Manages memory              │
                    │  - Tracks cost per session     │
                    │                               │
                    │  Tools: delegate-*, memory-*   │
                    └───┬──────────┬──────────┬─────┘
                        │          │          │
              (fresh context per sub-agent, summaries return)
                        │          │          │
                        v          v          v
                ┌──────────┐ ┌──────────┐ ┌──────────────┐
                │  WORD    │ │ DOCUMENT │ │  WEB SEARCH  │
                │  WRITER  │ │ READER   │ │  AGENT       │
                │  AGENT   │ │ AGENT    │ │              │
                │          │ │          │ │  - Search    │
                │ - Create │ │ - Parse  │ │  - Fetch     │
                │   .docx  │ │   .docx  │ │  - Summarize │
                │ - Format │ │ - Extract│ │              │
                │ - Style  │ │   content│ │  Budget:     │
                │ - Tables │ │ - Analyze│ │  capped      │
                │          │ │   struct │ │              │
                │ Budget:  │ │ Budget:  │ └──────────────┘
                │ capped   │ │ capped   │
                └──────────┘ └──────────┘
                        │          │
                        └────┬─────┘
                             │ (task + output)
                             v
                ┌──────────────────────────┐
                │    REFLECTION AGENT      │
                │    (v2 stretch goal)     │
                │                          │
                │  - Receives original     │
                │    task + output         │
                │  - Checks correctness,   │
                │    completeness, quality │
                │  - Returns: pass or      │
                │    structured critique   │
                │                          │
                │  Budget: capped          │
                └────────────┬─────────────┘
                             │
                             v (approved summary)
                ┌──────────────────────────┐
                │      MEMORY SYSTEM       │
                │                          │
                │  - User preferences      │
                │  - Document history      │
                │  - Templates             │
                │  - Conversation log      │
                └──────────────────────────┘
```

*Note: The Reflection Agent shown above is a v2 stretch goal, not part of the initial v1 implementation.*

### How It Works

1. The user sends a message ("Create a proposal for X" or "Edit this document to be shorter")
2. The **orchestrator** interprets the request and decides which sub-agents to involve
3. Sub-agents run in **isolated contexts** - they don't see the full conversation, just their specific task. Only a summary of their work returns to the orchestrator.
4. Each sub-agent's output is passed to the **Reflection Agent** along with the original task. The Reflection Agent checks for correctness, completeness, and quality — returning either a pass or a structured critique.
5. If the critique flags issues, the orchestrator can re-invoke the sub-agent with the feedback, or handle the gap itself.
6. The orchestrator synthesizes approved sub-agent results into a final response and delivers the output (a `.docx` file, an explanation, or both)

### Key Architectural Decisions

| Decision | Rationale |
|----------|-----------|
| **Sub-agents with context isolation** | Each sub-agent gets a fresh context window; only summaries return to orchestrator. Prevents context overflow on multi-document tasks. |
| **Orchestrator sees only delegation tools** | ~5 tools, not 20+. Sub-agents own the specialized tools. Reduces cost and improves focus. |
| **Errors as tool results** | Tool failures feed back to the agent as results, never crash the loop. Agent reasons about failures and adapts. |
| **Per-agent cost budgets** | Every sub-agent has a step limit and cost cap. Prevents runaway loops. |
| **No agent framework** | Raw LLM API calls. The goal is to understand what frameworks abstract away. |
| **LLM-agnostic** | Core agent loop works with any LLM API that supports tool use. |
| **Dedicated Reflection Agent** | A single agent handles all output validation rather than baking reflection logic into every sub-agent. Consistent quality checks, single place to improve, and sub-agents stay focused on their primary task. |

---

## Sub-Agents

### Word Writer Agent

Creates and formats `.docx` files.

- Takes structured content (sections, headings, body text, tables, lists) and style preferences
- Applies sensible formatting defaults (readable fonts, proper margins, consistent headings)
- Supports tables, numbered/bulleted lists, headers/footers
- Can apply a saved template for consistent formatting
- Returns the file path + a summary of what was generated

### Document Reader Agent

Reads and analyzes existing `.docx` files.

- Parses Word documents preserving structure (headings, tables, lists, formatting)
- Extracts content for the orchestrator to reason about
- Can compare two documents or analyze structure/consistency
- Handles common document elements (title pages, headers/footers, page numbers, tracked changes)

### Web Search Agent

Searches the web for content to incorporate into documents.

- Breaks a research question into search queries
- Reads and synthesizes relevant results with sources
- Budget-capped - supporting role only

### Reflection Agent *(stretch goal)*

Acts as an independent critic for any other sub-agent's output. Implements the **LLM-as-a-judge** pattern — an LLM is given the original task and the output, then asked to score and critique it against a rubric rather than producing content itself.

- Receives the original task description and the sub-agent's output summary
- Scores output on a rubric: `task_fulfilled`, `completeness`, `formatting`, `tone` (each 1–5)
- Returns a **verdict** (pass / revise) and a **structured critique** listing specific issues
- The orchestrator decides whether to re-invoke the original sub-agent with the critique or proceed
- Invoked selectively — not every operation needs a reflection pass (e.g. skipped for simple reads or low-stakes edits)
- Budget-capped; uses a lightweight model where possible

The same judge prompt used at runtime can be run **offline as an eval framework** — execute a fixed set of test cases, score each output, and track scores across iterations to measure system improvement.

---

## Memory System

| Layer | What it stores | Persistence |
|-------|---------------|-------------|
| **Preferences** | Font, margins, tone, style defaults | Across sessions |
| **Templates** | Saved document formats for reuse | Across sessions |
| **Document log** | Record of what was created/edited (path, date, description) | Across sessions |
| **Conversation** | Current session context | Within session, auto-compacted |

Memory is file-based for v1 (JSON/markdown). Semantic search over past documents is a v2 stretch goal.

---

**Platform:**

- LLM API accessed through Azure (specific provider/model TBD)
- Document storage: local filesystem for v1
---

## Scope

### v1 (2 weeks)

- Core agent loop with tool use, error recovery, cost tracking
- Orchestrator + 3 sub-agents (Word Writer, Document Reader, Web Search)
- Create new Word documents from natural language
- Read and edit existing Word documents
- Document improvement suggestions and rewrites
- File-based memory (preferences, templates, document history)
- Context compaction for long sessions
- CLI interface
- Per-agent budget caps

### Future (v2+)

- Vector search over past documents and conversations
- Session resumability (pick up where you left off)
- PowerPoint and PDF sub-agents
- Web UI
- Integration with cloud storage (OneDrive, SharePoint)
- Reflection Agent for output quality validation

---

## Success Criteria

After 2 weeks, the system should be able to:

1. **Create** a well-formatted Word document from a natural language description
2. **Read** an existing Word document and answer questions about its content
3. **Edit** a document based on instructions, preserving existing formatting
4. **Improve** a document's clarity, tone, or structure when asked
5. **Remember** user preferences and apply them to future documents
6. **Reuse** a saved template to create a new document with consistent formatting
7. **Stay within budget** - no single request exceeds its cost cap
8. **Recover gracefully** from tool failures without crashing

**Measurement:** Criteria 1–4 are evaluated using an LLM-as-a-judge rubric over a fixed set of 10 test cases. Each output is scored on `task_fulfilled`, `completeness`, `formatting`, and `tone` (1–5). 

**Quality Gates:**
- Average score ≥ 4.0 across all dimensions
- No dimension averages below 3.5
- No individual test case scores below 3.0 on any dimension
- Evaluation consistency: Each test run 3 times, median score used
- System errors count as automatic score of 2.0 (recoverable failure)

## Learning outcomes

- Build an LLM-based agent from scratch
- Research and implement an effective agent loop (think, act, observe cycle)
- Enable agents to use tools via structured tool calling
- Create and manage sub-agents with context isolation
- Orchestrate multi-agent workflows through task decomposition and delegation
- Design and apply an LLM-as-a-judge eval framework to measure output quality
