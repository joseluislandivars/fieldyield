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
  if (!county) return null;
  const { rows, count, average } = countyHistory(county, years, targetYear);
  const values = rows.map(({ year, value }) =>
    year + " · " + (value == null ? t.unavailable : formatYield(value, unit, t.locale)));
  return (
    <p className="help county-benchmark" title={[t.countyNote, ...values].join("\n")}>
      <a href="https://quickstats.nass.usda.gov/data/spreadsheet/40D488EE-84D9-32AD-913B-DE3B3ED4BAC5.csv" target="_blank" rel="noopener noreferrer">
        {t.countyNass}
      </a>
      {" · "}{county.name}, {county.state}{" · "}
      {average == null ? t.unavailable : formatYield(average, unit, t.locale)}
      {count < rows.length && ` (${count}/${rows.length})`}
    </p>
  );
}
