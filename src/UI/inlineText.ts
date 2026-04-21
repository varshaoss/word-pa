import { TextPrompt } from "@clack/core";
import pc from "picocolors";
import { divider } from "./divider";

export type InlineTextOptions = {
  symbol?: string;
  placeholder?: string;
  validate?: (value: string | undefined) => string | Error | undefined;
};

export function inlineText(options: InlineTextOptions = {}): Promise<string | symbol> {
  const { symbol = ">", placeholder, validate } = options;

  return new TextPrompt({
    placeholder,
    validate,
    render() {
      const value = this.value ?? "";
      const valueWithCursor =
        (this as unknown as { valueWithCursor: string }).valueWithCursor ?? value;

      switch (this.state) {
        case "submit":
          return `${pc.green(symbol)} ${value}`;
        case "cancel":
          return `${pc.gray(symbol)} ${pc.strikethrough(pc.dim(value))}`;
        case "error":
          return `${pc.red(symbol)} ${valueWithCursor}\n  ${pc.yellow(this.error ?? "")}`;
        default:
          return value
            ? `${pc.cyan(symbol)} ${valueWithCursor}`
            : `${pc.cyan(symbol)} ${pc.dim(placeholder ?? "")}`;
      }
    },
  }).prompt() as Promise<string | symbol>;
}

export async function userMessageInput() {
  divider();
  const userMessage = await inlineText({
    symbol: ">",
    placeholder: "type something",
    validate: (v) => (v?.trim() ? undefined : "type something"),
  });
  return userMessage;
}
