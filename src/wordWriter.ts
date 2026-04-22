import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  AlignmentType,
} from "docx";
import { writeFileSync } from "fs";
import { join } from "path";

export interface Section {
  heading: string;
  content: string;
}

export interface DocumentInput {
  filename: string;
  title: string;
  sections: Section[];
}

export async function createDocument(input: DocumentInput): Promise<string> {
  const children: Paragraph[] = [];

  // Title
  children.push(
    new Paragraph({
      text: input.title,
      heading: HeadingLevel.TITLE,
      alignment: AlignmentType.CENTER,
    })
  );

  // Sections
  for (const section of input.sections) {
    // Section heading
    children.push(
      new Paragraph({
        text: section.heading,
        heading: HeadingLevel.HEADING_1,
      })
    );

    // Section body — split by newline so multi-line content works
    for (const line of section.content.split("\n")) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: line, size: 24 })],
          spacing: { after: 120 },
        })
      );
    }
  }

  const doc = new Document({ sections: [{ children }] });

  const outputDir = join(process.env.HOME || process.env.USERPROFILE || ".", "Documents");
  const filePath = join(outputDir, input.filename.endsWith(".docx") ? input.filename : `${input.filename}.docx`);

  const buffer = await Packer.toBuffer(doc);
  writeFileSync(filePath, buffer);

  return filePath;
}
