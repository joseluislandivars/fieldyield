import { lintYieldLbsPerAcre, type Estimate } from "./yield";

// This describes the evidence behind an estimate. It is not a calibrated
// probability of accuracy and never changes the predicted yield.
export function predictionReliability(estimate: Estimate) {
  const { equation, currentRAvg, yieldComparison, seasonDays } = estimate;
  const target = estimate.curves.find(curve => curve.kind === "current");
  if (!target?.ok || !equation || !yieldComparison || currentRAvg == null ||
      estimate.predictedLbsPerAcre == null) return null;

  const history = estimate.curves.flatMap(curve => {
    if (!curve.ok || curve.kind !== "prior" || curve.rAvg == null) return [];
    const row = estimate.harvestedYields.find(y => y.year === curve.year);
    return row ? [{ index: curve.rAvg, yield: row.lbsPerAcre }] : [];
  });
  if (history.length < 2) return null;

  // A two-point line always fits exactly. Constant yields have no variance.
  const total = history.reduce((s, p) => s + (p.yield - yieldComparison.averageLbsPerAcre) ** 2, 0);
  const residual = history.reduce((s, p) => s + (p.yield - lintYieldLbsPerAcre(p.index, equation)) ** 2, 0);
  const r2 = history.length > 2 && total > 0 ? 1 - residual / total : null;
  const indices = history.map(p => p.index);
  const coverage = (target.lastObservationDay ?? 0) / seasonDays;
  const weakHistory = r2 == null || r2 < 0.5 || equation.b <= 0;
  const sparse = target.clearDates < 8 || coverage < 0.6 || (target.r2 ?? 0) < 0.5;
  const outside = currentRAvg < Math.min(...indices) || currentRAvg > Math.max(...indices);
  const strong = history.length >= 5 && yieldComparison.defaultCount === 0 &&
    target.clearDates >= 12 && coverage >= 0.9 && (target.r2 ?? 0) >= 0.8 && (r2 ?? 0) >= 0.8;
  const insufficientPostPeak = target.postPeakDates != null && target.postPeakDates < 2;
  const level = weakHistory || sparse || outside || insufficientPostPeak ? "limited" : strong ? "strong" : "moderate";
  return {
    level, r2, seasons: history.length, dates: target.clearDates, lastDay: target.lastObservationDay,
    weakHistory, sparse, outside, insufficientPostPeak, postPeakDates: target.postPeakDates, presets: yieldComparison.defaultCount > 0,
  } as const;
}
