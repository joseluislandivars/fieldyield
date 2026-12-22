"""Rebuild the optional local cotton benchmark using Python, pyogrio and shapely.
Usage: python scripts/county-nass.py quickstats.csv cb_2024_us_county_500k.zip
https://quickstats.nass.usda.gov/data/spreadsheet/40D488EE-84D9-32AD-913B-DE3B3ED4BAC5.csv
https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_county_500k.zip
"""
import csv
import json
import sys
from pathlib import Path

import pyogrio
import shapely

history = {}
with open(sys.argv[1], encoding="utf-8-sig") as source:
    for row in csv.DictReader(source):
        if (row["Program"], row["Geo Level"], row["Period"], row["Domain"], row["Data Item"]) != (
            "SURVEY", "COUNTY", "YEAR", "TOTAL", "COTTON, UPLAND - YIELD, MEASURED IN LB / ACRE"
        ):
            continue
        value = row["Value"].replace(",", "")
        if not row["County ANSI"] or row["County"] == "OTHER COUNTIES" or not value.isdigit():
            continue
        fips = row["State ANSI"].zfill(2) + row["County ANSI"].zfill(3)
        year = row["Year"]
        if not "2018" <= year <= "2025":
            continue
        series = history.setdefault(fips, {})
        assert year not in series
        series[year] = int(value)

meta, _, polygons, attributes = pyogrio.raw.read("/vsizip/" + str(Path(sys.argv[2]).resolve()))
fields = dict(zip(meta["fields"], attributes))
records = []
for i, fips in enumerate(fields["GEOID"]):
    if fips not in history:
        continue
    area = shapely.from_wkb(polygons[i]).simplify(0.00025, preserve_topology=True)
    # Store each polygon as an exterior followed by its holes, in longitude/latitude.
    parts = [
        [shapely.get_coordinates(ring).round(5).tolist() for ring in [part.exterior, *part.interiors]]
        for part in shapely.get_parts(area)
    ]
    records.append(dict(fips=fips, name=fields["NAME"][i], state=fields["STUSPS"][i],
                        yields=history[fips], bounds=area.bounds, parts=parts))
assert len(records) == len(history) > 0
with open("data/county-cotton.json", "w") as output:
    output.write("[\n" + ",\n".join(json.dumps(r, separators=(",", ":"), sort_keys=True)
                                    for r in sorted(records, key=lambda r: r["fips"])) + "\n]\n")
