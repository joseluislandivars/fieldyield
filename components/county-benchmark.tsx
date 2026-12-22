import { useEffect, useMemo, useState } from "react";
import { countyAtField, countyHistory, type CountyCotton } from "@/lib/county-nass";
import type { LngLat } from "@/lib/geo";
import type { Labels } from "@/lib/i18n";
import { formatYield, type YieldUnit } from "@/lib/yield-units";

export function CountyBenchmark({ ring, years, targetYear, t, unit }: {
  ring: LngLat[]; years: number[]; targetYear: number; t: Labels; unit: YieldUnit;
}) {
  const [counties, setCounties] = useState<CountyCotton[] | null>(null);
  useEffect(() => {
    let active = true;
    import("@/data/county-cotton.json").then(({ default: data }) => {
      if (active) setCounties(data as CountyCotton[]);
    }).catch(() => { if (active) setCounties([]); });
    return () => { active = false; };
  }, []);
  const county = useMemo(() => counties && countyAtField(ring, counties), [counties, ring]);
  if (!counties) return null;
  if (!county) return <p className="help">{t.countyNass} · {t.unavailable}</p>;
  const { rows, count, average } = countyHistory(county, years, targetYear);
  return (
    <details className="county-benchmark">
      <summary>
        {t.countyNass} · {county.name}, {county.state}
        <strong>{average == null ? t.unavailable : formatYield(average, unit, t.locale)}</strong>
      </summary>
      <p>{t.countyNote}</p>
      <p>{t.seasonsUsed} · {count} / {rows.length}</p>
      <dl>
        {rows.map(({ year, value }) => (
          <div key={year}><dt>{year}</dt><dd>{value == null ? t.unavailable : formatYield(value, unit, t.locale)}</dd></div>
        ))}
      </dl>
      <a href="https://quickstats.nass.usda.gov/data/spreadsheet/40D488EE-84D9-32AD-913B-DE3B3ED4BAC5.csv" target="_blank" rel="noopener noreferrer">
        USDA NASS Quick Stats · 2018–2025 (CSV)
      </a>
    </details>
  );
}
