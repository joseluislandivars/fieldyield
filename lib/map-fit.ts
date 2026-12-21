export type FitPadding = number | { top: number; right: number; bottom: number; left: number };

/** Desktop upload fit leaves room for the 472px results sheet. Narrow screens center the field above the bottom sheet. */
export function uploadFitPadding(
  viewportWidth: number,
  sheetWidth = 472,
  viewportHeight = 800,
  sheetTop?: number,
): FitPadding {
  if (viewportWidth < 768) {
    const covered = sheetTop == null ? Math.round(viewportHeight * 0.48) : Math.max(0, viewportHeight - sheetTop);
    return {
      top: 120,
      right: 48,
      bottom: Math.round(covered + 24),
      left: 48,
    };
  }
  const right = Math.max(520, Math.round(sheetWidth + 48));
  return { top: 64, right, bottom: 80, left: 88 };
}
