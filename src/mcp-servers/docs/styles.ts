// Hard-coded "modern Office report" style bundle. Applied to every document
// created via the docs MCP — invisible to the LLM, no schema change.
//
// The colour palette and font choices match the Aptos-based default theme
// shipped with Word 2024+. On older Word versions Aptos falls back to Calibri,
// which still renders cleanly. Designed for visual polish at zero runtime cost.

import {
  AlignmentType,
  BorderStyle,
  LevelFormat,
  type IStylesOptions,
  type INumberingOptions,
  type ITableBordersOptions,
  type IShadingAttributesProperties,
} from "docx";

const ACCENT_PRIMARY = "2F5496";
const ACCENT_DARK = "1F3864";
const MUTED_GREY = "595959";
const HEADER_FILL = "D9E2F3";

const BODY_FONT = "Aptos";
const DISPLAY_FONT = "Aptos Display";

export const DOC_STYLES: IStylesOptions = {
  default: {
    document: {
      run: { font: BODY_FONT, size: 22 },
      paragraph: { spacing: { line: 276, after: 160 } },
    },
    heading1: {
      run: { font: DISPLAY_FONT, size: 56, bold: true, color: ACCENT_PRIMARY },
      paragraph: { spacing: { before: 480, after: 120 } },
    },
    heading2: {
      run: { font: DISPLAY_FONT, size: 36, bold: true, color: ACCENT_PRIMARY },
      paragraph: { spacing: { before: 240, after: 80 } },
    },
    heading3: {
      run: { font: DISPLAY_FONT, size: 26, bold: true, color: ACCENT_DARK },
      paragraph: { spacing: { before: 160, after: 40 } },
    },
  },
  paragraphStyles: [
    {
      id: "Caption",
      name: "Caption",
      basedOn: "Normal",
      next: "Normal",
      run: { italics: true, size: 18, color: MUTED_GREY },
      paragraph: {
        alignment: AlignmentType.CENTER,
        spacing: { before: 40, after: 240 },
      },
    },
  ],
};

export const ORDERED_LIST_REF = "ordered-default";
export const UNORDERED_LIST_REF = "bullet-default";

export const DOC_NUMBERING: INumberingOptions = {
  config: [
    {
      reference: ORDERED_LIST_REF,
      levels: [
        {
          level: 0,
          format: LevelFormat.DECIMAL,
          text: "%1.",
          alignment: AlignmentType.LEFT,
          style: { paragraph: { indent: { left: 360, hanging: 260 } } },
        },
      ],
    },
    {
      reference: UNORDERED_LIST_REF,
      levels: [
        {
          level: 0,
          format: LevelFormat.BULLET,
          text: "\u2022",
          alignment: AlignmentType.LEFT,
          style: { paragraph: { indent: { left: 360, hanging: 260 } } },
        },
      ],
    },
  ],
};

const THIN_BORDER = { style: BorderStyle.SINGLE, size: 4, color: "BFBFBF" };

export const TABLE_BORDERS: ITableBordersOptions = {
  top: THIN_BORDER,
  bottom: THIN_BORDER,
  left: THIN_BORDER,
  right: THIN_BORDER,
  insideHorizontal: THIN_BORDER,
  insideVertical: THIN_BORDER,
};

export const TABLE_HEADER_SHADING: IShadingAttributesProperties = {
  fill: HEADER_FILL,
};

// 1 inch = 1440 twips. Explicit margins prevent docx from picking surprising
// defaults if the section template ever changes.
export const PAGE_MARGINS = {
  top: 1440,
  right: 1440,
  bottom: 1440,
  left: 1440,
};
