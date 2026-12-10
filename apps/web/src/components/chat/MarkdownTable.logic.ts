import type { Element as HastElement, ElementContent } from "hast";

interface MarkdownTableColumn {
  readonly key: string;
  readonly widthPercent: number;
}

interface MarkdownTableLayout {
  readonly columns: readonly MarkdownTableColumn[];
  readonly minWidthRem: number;
}

/**
 * Half-width `ch` unit estimate in `rem` at `0.875rem` table font size.
 * Full-width CJK characters count as 2 units (`~0.96rem` / `~15.4px` including tracking).
 */
const UNIT_REM = 0.48;
/** Default comfortable chat lane width (`--chat-content-max-width: 46rem`). */
const REFERENCE_LANE_REM = 46;
const OUTER_CELL_PADDING_REM = 0.75;
const INNER_CELL_PADDING_REM = 1.5;
const MIN_EMPTY_COLUMN_UNITS = 3;
const HEADER_MIN_CAP_UNITS = 16;
const BODY_MIN_FLOOR_UNITS = 16;
const BODY_MIN_CEIL_UNITS = 24;
/** `sqrt(units) * K` crosses `units * UNIT_REM` at ~15 units (~7.5 CJK / 15 Latin chars). */
const DESIRED_SQRT_SCALE = 1.85;
const MIN_SQRT_SCALE = 1.15;

interface CellMetrics {
  readonly totalUnits: number;
  readonly longestLineUnits: number;
}

interface ColumnAccumulator {
  headerUnits: number;
  maxLineUnits: number;
  bodyUnits: number[];
}

const BLOCK_OR_BREAK_TAGS = new Set([
  "br",
  "p",
  "div",
  "li",
  "ul",
  "ol",
  "blockquote",
  "pre",
  "hr",
]);

function isFullWidthCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0x303e) ||
    (codePoint >= 0x3041 && codePoint <= 0x33ff) ||
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x4e00 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff01 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
    (codePoint >= 0x20000 && codePoint <= 0x2fffd)
  );
}

function measureTextUnits(text: string): number {
  let units = 0;
  let pendingSpace = false;
  let hasContent = false;
  for (const ch of text) {
    if (/\s/.test(ch)) {
      if (hasContent) pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      units += 1;
      pendingSpace = false;
    }
    hasContent = true;
    const codePoint = ch.codePointAt(0) ?? 0;
    units += isFullWidthCodePoint(codePoint) ? 2 : 1;
  }
  return units;
}

function readSpanProperty(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number.parseInt(value, 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 1;
}

function isHastElement(node: ElementContent): node is HastElement {
  return node.type === "element";
}

function extractMathAriaLabel(node: HastElement): string {
  for (const child of node.children) {
    if (!isHastElement(child)) continue;
    const ariaLabel = child.properties?.ariaLabel;
    if (typeof ariaLabel === "string" && ariaLabel.length > 0) {
      return ariaLabel;
    }
    const nested = extractMathAriaLabel(child);
    if (nested.length > 0) return nested;
  }
  return "";
}

function measureCell(cell: HastElement): CellMetrics | null {
  let totalUnits = 0;
  let longestLineUnits = 0;
  let currentLineUnits = 0;
  let hasNestedTable = false;

  const finishLine = () => {
    if (currentLineUnits > longestLineUnits) {
      longestLineUnits = currentLineUnits;
    }
    currentLineUnits = 0;
  };

  const addUnits = (units: number) => {
    if (units <= 0) return;
    totalUnits += units;
    currentLineUnits += units;
  };

  const visit = (node: ElementContent) => {
    if (hasNestedTable) return;
    if (node.type === "text") {
      const normalized = node.value.replace(/\s+/g, " ");
      if (normalized.trim().length === 0) {
        if (currentLineUnits > 0 && normalized.length > 0) {
          addUnits(1);
        }
        return;
      }
      addUnits(measureTextUnits(normalized));
      return;
    }
    if (node.type !== "element") return;

    if (node.tagName === "table") {
      hasNestedTable = true;
      return;
    }

    if (node.properties?.dataMarkdownMath !== undefined) {
      const label = extractMathAriaLabel(node);
      addUnits(Math.max(8, Math.round(measureTextUnits(label) * 1.2)));
      return;
    }

    if (node.tagName === "img") {
      addUnits(12);
      return;
    }

    if (node.tagName === "br") {
      finishLine();
      return;
    }

    const isBlock = BLOCK_OR_BREAK_TAGS.has(node.tagName);
    if (isBlock && currentLineUnits > 0) {
      finishLine();
    }

    if (node.tagName === "a") {
      addUnits(2.5);
    } else if (node.tagName === "code") {
      addUnits(1.5);
    }

    for (const child of node.children) {
      visit(child);
      if (hasNestedTable) return;
    }

    if (isBlock && currentLineUnits > 0) {
      finishLine();
    }
  };

  for (const child of cell.children) {
    visit(child);
    if (hasNestedTable) return null;
  }
  finishLine();

  return { totalUnits, longestLineUnits };
}

function collectRows(table: HastElement): {
  readonly headerRows: HastElement[];
  readonly bodyRows: HastElement[];
  readonly hasColGroup: boolean;
} {
  const headerRows: HastElement[] = [];
  const bodyRows: HastElement[] = [];
  let hasColGroup = false;

  for (const child of table.children) {
    if (!isHastElement(child)) continue;
    if (child.tagName === "colgroup" || child.tagName === "col") {
      hasColGroup = true;
      continue;
    }
    if (child.tagName === "thead") {
      for (const row of child.children) {
        if (isHastElement(row) && row.tagName === "tr") {
          headerRows.push(row);
        }
      }
      continue;
    }
    if (child.tagName === "tbody" || child.tagName === "tfoot") {
      for (const row of child.children) {
        if (isHastElement(row) && row.tagName === "tr") {
          bodyRows.push(row);
        }
      }
      continue;
    }
    if (child.tagName === "tr") {
      bodyRows.push(child);
    }
  }

  return { headerRows, bodyRows, hasColGroup };
}

function distributeWeighted(
  widths: number[],
  capacities: readonly number[],
  weights: readonly number[],
  budget: number,
): number {
  let remaining = budget;
  while (remaining > 0.001) {
    let weightSum = 0;
    for (let i = 0; i < widths.length; i += 1) {
      if ((capacities[i] ?? 0) - (widths[i] ?? 0) > 0.001) {
        weightSum += weights[i] ?? 0;
      }
    }
    if (weightSum <= 0) break;

    let spent = 0;
    for (let i = 0; i < widths.length; i += 1) {
      const cap = capacities[i] ?? 0;
      const current = widths[i] ?? 0;
      const slack = cap - current;
      if (slack <= 0.001) continue;
      const share = remaining * ((weights[i] ?? 0) / weightSum);
      const added = Math.min(slack, share);
      widths[i] = current + added;
      spent += added;
    }
    if (spent <= 0.001) break;
    remaining -= spent;
  }
  return remaining;
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Computes `sqrt`-weighted column percentages and a scrollable min-width from a HAST `<table>`.
 * Returns `null` for complex HTML tables (`colspan`, `rowspan`, nested tables, `<colgroup>`, <2 cols).
 */
export function computeMarkdownTableLayout(
  table: HastElement | undefined,
): MarkdownTableLayout | null {
  if (!table || table.tagName !== "table") return null;

  const { headerRows, bodyRows, hasColGroup } = collectRows(table);
  if (hasColGroup) return null;

  const allRows = [...headerRows, ...bodyRows];
  if (allRows.length === 0) return null;

  const columns: ColumnAccumulator[] = [];

  const processRow = (row: HastElement, isHeader: boolean): boolean => {
    let colIndex = 0;
    for (const child of row.children) {
      if (!isHastElement(child)) continue;
      if (child.tagName !== "th" && child.tagName !== "td") continue;

      if (
        readSpanProperty(child.properties?.colSpan) > 1 ||
        readSpanProperty(child.properties?.rowSpan) > 1
      ) {
        return false;
      }

      const metrics = measureCell(child);
      if (metrics === null) return false;

      let column = columns[colIndex];
      if (!column) {
        column = { headerUnits: 0, maxLineUnits: 0, bodyUnits: [] };
        columns[colIndex] = column;
      }

      if (metrics.longestLineUnits > column.maxLineUnits) {
        column.maxLineUnits = metrics.longestLineUnits;
      }
      if (isHeader) {
        if (metrics.longestLineUnits > column.headerUnits) {
          column.headerUnits = metrics.longestLineUnits;
        }
      } else if (metrics.totalUnits > 0) {
        column.bodyUnits.push(metrics.totalUnits);
      }

      colIndex += 1;
    }
    return true;
  };

  for (const row of headerRows) {
    if (!processRow(row, true)) return null;
  }
  for (const row of bodyRows) {
    if (!processRow(row, false)) return null;
  }

  if (columns.length < 2) return null;

  const minRems: number[] = [];
  const desiredRems: number[] = [];
  const maxNaturalRems: number[] = [];

  for (let i = 0; i < columns.length; i += 1) {
    const column = columns[i]!;
    const padRem =
      i === 0 || i === columns.length - 1 ? OUTER_CELL_PADDING_REM : INNER_CELL_PADDING_REM;
    const maxLineUnits = Math.max(column.maxLineUnits, MIN_EMPTY_COLUMN_UNITS);

    let typicalUnits = column.headerUnits;
    if (column.bodyUnits.length > 0) {
      const sorted = [...column.bodyUnits].toSorted((a, b) => a - b);
      const p75 = sorted[Math.floor((sorted.length - 1) * 0.75)] ?? 0;
      const avg = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
      typicalUnits = Math.max(column.headerUnits, 0.5 * avg + 0.5 * p75);
    }
    typicalUnits = Math.max(typicalUnits, MIN_EMPTY_COLUMN_UNITS);

    const maxNaturalRem = maxLineUnits * UNIT_REM + padRem;
    const headerMinUnits = Math.min(column.headerUnits, HEADER_MIN_CAP_UNITS);
    const bodyMinUnits =
      maxLineUnits <= BODY_MIN_FLOOR_UNITS
        ? maxLineUnits
        : Math.min(
            maxLineUnits,
            Math.max(
              BODY_MIN_FLOOR_UNITS,
              Math.min(BODY_MIN_CEIL_UNITS, Math.sqrt(typicalUnits) * MIN_SQRT_SCALE),
            ),
          );
    const minUnits = Math.min(maxLineUnits, Math.max(headerMinUnits, bodyMinUnits));
    const minRem = minUnits * UNIT_REM + padRem;
    const desiredRem = Math.min(
      maxNaturalRem,
      Math.max(minRem, Math.sqrt(typicalUnits) * DESIRED_SQRT_SCALE + padRem),
    );

    minRems.push(minRem);
    desiredRems.push(desiredRem);
    maxNaturalRems.push(maxNaturalRem);
  }

  const minWidthRem = minRems.reduce((sum, value) => sum + value, 0);
  const budgetRem = Math.max(REFERENCE_LANE_REM, minWidthRem);
  const allocated = [...minRems];
  let remaining = budgetRem - minWidthRem;

  if (remaining > 0.001) {
    const desiredWeights = desiredRems.map((desired, i) =>
      Math.max(0, desired - (minRems[i] ?? 0)),
    );
    remaining = distributeWeighted(allocated, desiredRems, desiredWeights, remaining);
  }

  if (remaining > 0.001) {
    const naturalWeights = maxNaturalRems.map((natural, i) =>
      Math.max(0, natural - (allocated[i] ?? 0)),
    );
    remaining = distributeWeighted(allocated, maxNaturalRems, naturalWeights, remaining);
  }

  if (remaining > 0.001) {
    const totalNatural = maxNaturalRems.reduce((sum, value) => sum + value, 0);
    if (totalNatural > 0) {
      for (let i = 0; i < allocated.length; i += 1) {
        allocated[i] = (allocated[i] ?? 0) + remaining * ((maxNaturalRems[i] ?? 0) / totalNatural);
      }
    }
  }

  const totalAllocated = allocated.reduce((sum, value) => sum + value, 0);
  if (totalAllocated <= 0) return null;

  const tableColumns: MarkdownTableColumn[] = allocated.map((width, index) => ({
    key: `col-${index + 1}`,
    widthPercent: roundTo((width / totalAllocated) * 100, 2),
  }));

  return {
    columns: tableColumns,
    minWidthRem: roundTo(minWidthRem, 2),
  };
}
