import mammoth from "mammoth";
import { resolve } from "node:path";

export function htmlToMarkdown(html: string): string {
  let out = html;
  for (let lvl = 6; lvl >= 1; lvl--) {
    out = out.replace(
      new RegExp(`<h${lvl}[^>]*>([\\s\\S]*?)</h${lvl}>`, "g"),
      (_m, inner) => `\n\n${"#".repeat(lvl)} ${inner}\n`
    );
  }
  out = out
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/g, "\n$1\n")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/g, "- $1\n")
    .replace(/<\/?(ul|ol)[^>]*>/g, "\n")
    .replace(/<strong>([\s\S]*?)<\/strong>/g, "**$1**")
    .replace(/<em>([\s\S]*?)<\/em>/g, "*$1*")
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<table[^>]*>/g, "\n")
    .replace(/<\/table>/g, "\n")
    .replace(/<tr[^>]*>/g, "")
    .replace(/<\/tr>/g, "\n")
    .replace(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g, " | $1")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return out;
}

export async function docxToMarkdown(path: string): Promise<string> {
  const { value: html } = await mammoth.convertToHtml({ path: resolve(path) });
  return htmlToMarkdown(html);
}
