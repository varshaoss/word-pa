import type { InterviewSchema } from "./index";

export const prdSchema: InterviewSchema = {
  type: "prd",
  docTitle: "Product Requirements Document",
  fields: [
    {
      name: "audience",
      description:
        "Who the feature is for. End users vs internal vs partners; segments if relevant.",
      exampleQuestions: [
        "Who's the primary user — end users, internal teams, or partners?",
        "Any specific segment (e.g. paid tier, admins) this targets first?",
      ],
    },
    {
      name: "problem",
      description:
        "The user problem this feature solves. What's the status quo and why is it painful.",
      exampleQuestions: [
        "What problem does this solve for them today?",
        "How are they working around it now?",
      ],
    },
    {
      name: "success_metrics",
      description:
        "How success will be measured. Quantitative if possible; qualitative is fine when it's not.",
      exampleQuestions: [
        "How will you know this worked — any specific metric?",
        "What signal would tell you it's failing?",
      ],
    },
    {
      name: "scope",
      description: "What's in and out of scope for v1. Helps prevent feature creep.",
      exampleQuestions: [
        "What's the smallest version worth shipping?",
        "Anything tempting that you'd explicitly cut from v1?",
      ],
    },
    {
      name: "risks",
      description: "Things that could go wrong: technical, user-trust, compliance, dependencies.",
      exampleQuestions: [
        "What's the biggest risk here — technical, adoption, or something else?",
        "Any dependencies on other teams or systems?",
      ],
    },
  ],
  outlineTemplate: [
    "# {{title}}",
    "",
    "## Audience",
    "## Problem",
    "## Success metrics",
    "## Scope (in / out)",
    "## Risks",
  ].join("\n"),
};
