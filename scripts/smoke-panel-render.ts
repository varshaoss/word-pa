import { renderPersonaBlock, renderPanelBoard } from "../src/ui/render";
import type { PanelTurn } from "../src/core/types";

const turns: PanelTurn[] = [
  {
    persona: "Devil's Advocate",
    take: "The primer reads as a friendly explainer but never confronts the trade-off the audience actually cares about: why bother with a starter at all when commercial yeast is faster and cheaper.",
    critiques: [
      {
        quote: "Sourdough is a living culture",
        issue: "Romanticises the upkeep without quantifying it.",
        severity: "major",
      },
      {
        quote: "harder to kill than people think",
        issue: "Anecdotal, no failure modes listed.",
        severity: "minor",
      },
    ],
    engages_with: [],
  },
  {
    persona: "Supportive Editor",
    take: "Strong structure; the diagram earns its keep. A pass for a non-expert audience with two small tightening passes on the FAQ section.",
    critiques: [
      {
        quote: "harmless, stir it back in",
        issue: "Could lead with the reassurance instead of the diagnosis.",
        severity: "minor",
      },
    ],
    engages_with: ["Devil's Advocate"],
  },
  {
    persona: "Domain Expert",
    take: "The microbiology section conflates LAB species. L. sanfranciscensis dominates Type I starters; the FAQ implies it is universal.",
    critiques: [
      {
        quote: "Lactobacillus sanfranciscensis in many mature starters",
        issue: "True, but the doc later states it as the species without qualifying.",
        severity: "major",
      },
    ],
    engages_with: ["Supportive Editor"],
  },
  {
    persona: "Confused Reader",
    take: "I followed until the deep-dive. The pH numbers and the species names stopped me. A glossary callout right at first mention would have saved me.",
    critiques: [
      {
        quote: "pH 3.8–4.2",
        issue: "No frame of reference for what that means.",
        severity: "minor",
      },
      {
        quote: "Kazachstania humilis",
        issue: "Italicised but never explained.",
        severity: "minor",
      },
    ],
    engages_with: ["Domain Expert"],
  },
  {
    persona: "Pedantic Grammarian",
    take: "Mostly clean. Two en-dash misuses, one sentence fragment, and one comma splice. No structural issues.",
    critiques: [
      {
        quote: "rise without commercial yeast",
        issue: "Should be a hyphen, not en-dash, in the original draft.",
        severity: "minor",
      },
    ],
    engages_with: [],
  },
];

function withColumns(cols: number, fn: () => void) {
  const original = process.stdout.columns;
  Object.defineProperty(process.stdout, "columns", { value: cols, configurable: true });
  try {
    fn();
  } finally {
    Object.defineProperty(process.stdout, "columns", { value: original, configurable: true });
  }
}

console.log("\n=== persona blocks (live stream) ===\n");
turns.forEach((t, i) => {
  console.log(renderPersonaBlock(t, i));
  console.log();
});

for (const cols of [80, 120, 160]) {
  console.log(`\n=== panel board @ ${cols} cols ===\n`);
  withColumns(cols, () => {
    console.log(renderPanelBoard(turns));
  });
}
