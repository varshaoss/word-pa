import pc from "picocolors";

export function divider() {
  const width = process.stdout.columns ?? 80;
  console.log(pc.dim("─".repeat(width)));
}
