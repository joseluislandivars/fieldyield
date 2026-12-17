# FieldYield

FieldYield estimates cotton **lint yield in lbs/acre** (pounds of lint per acre) for a field you draw on a map. The yield is an **estimate only**. The method is from **Dr. Juan A. Landivar**.

The map follows the same idea as [Nadir](https://github.com/joseluislandivars/nadir-imagery-discovery): search a place or coordinates, switch basemaps, and open the same imagery catalogs. Sentinel-2, Landsat, NAIP, Sentinel-1, OpenAerialMap, and Maxar Open Data can draw tiles. Copernicus Data Space, USGS EarthExplorer, PlanetScope, SkySat, Maxar, and Airbus are links to those sites, not scenes FieldYield searched.

## Run it

```bash
npm install
npm test
npm run dev
```

Open http://127.0.0.1:3457. No API key is required. `npm test` checks the yield math. `npm run build` makes the production build.

## How to use it

1. Search a place, or type coordinates with **latitude first** (`27.68, -97.75` or `27.68 N, 97.75 W`).
2. Draw the field, or upload a boundary (GeoJSON, KML, KMZ, or a zipped shapefile). Click corners, then click the first corner again or double-click to close a drawing. There is no acreage, soil, or variety input.
3. Set the planting date. That date is day 0 only for the year you type. Days after planting are counted from each year's own planting date.
4. Optionally list the earlier years to include, such as `2020, 2022, 2024`. Leave that box blank to use this season and the previous five. The planting date still sets this season if that year is not in the list. A year you leave out is not downloaded and is not part of the field average. Harvested-yield boxes appear only for the listed years other than the planting year.
5. Leave the season at 150 days, or change the season length. **150 days is only a rough Texas cotton season.** Each included year runs from its planting date through that many days.
6. Set the cloud-cover limit. It starts at **25 percent**. Yield dates cloudier than that are dropped. Planting-date estimates do not use this limit.
7. Optionally enter harvested lint yield, in **lbs/acre**, for the earlier seasons that are included. Leave them blank if you do not know the harvest.

Other included years get a planting date from Sentinel-2 MSAVI2. The result labels that year **Estimated (MSAVI2)**. If the estimate cannot be made, that year uses the month and day you entered and is labeled **Fallback**. February 29 uses February 28 in years that have no February 29. The year you typed is labeled **Entered**.

## What you see

- **Predicted lint yield**, in lbs/acre.
- **Percent above or below the field average**, including mid-season, through the latest day that has satellite data. This still appears when past yields are blank. It uses modeled NDVI only.
- **Season average NDVI**, a unitless index. This is calculated. You do not type it.
- The curve and the 5-day series for each season, with units on every value.

If the satellite service fails, the page says the numbers are **sample data**.

## The method

For the drawn field, FieldYield reads Sentinel-2 Level-2A. When the read-only Copernicus Data Space S3 keys are set on the server, it lists scenes from the Copernicus catalog and reads the red and near-infrared pixels from that archive. Processing baseline 04.00 and newer applies the −0.1 reflectance offset once. Until both keys are set, it keeps using Element 84 Earth Search: Collection 1, and the older public COGs when Collection 1 has no clear date, without applying −0.1 a second time.

NDVI, a unitless index, is `(near infrared − red) / (near infrared + red)`. Collection 1 reflectance is digital number × 0.0001 − 0.1. The value kept for each clear date is the average NDVI of the pixels inside the field. Dates whose scene cloud cover is above the selected percent are dropped.

That is done for this season, from the planting date you enter, and for the earlier years you list. Each other year first gets its own planting date: Sentinel-2 scenes from day-of-year 40 through 175, without the yield cloud limit, keeping the newest processing baseline when a date was reprocessed. The field is pulled in 18 meters. Pixels must be vegetation or bare soil, at least 70 percent of the buffered field, and the field median MSAVI2 has to rise 0.05 after the spring minimum. The planting date is that crossing minus 40 days. Left blank, the years are the current season and the **five earlier seasons**.

Each season with at least **6 clear dates** gets a 5th-degree curve: intercept + day + day² + day³ + day⁴ + day⁵, with day in days after planting. The page shows the fit R² (unitless) and the clear-date count. A season with fewer than 6 clear dates is named and left out. A 5th-degree curve is not invented for it.

The curve is then read every **5 days** from day 0 through the season length (150 days unless you change it).

**Season average NDVI (R Avg)** is the average of that season's modeled NDVI on those 5-day steps, leaving out a step whose modeled NDVI is negative. It is not a ratio, and it is not something you type. In Dr. Landivar's 2019 example, modeled NDVI from day 0 through day 140 every 5 days averages to the printed **0.4813** (the two-decimal values average to 0.48138, which matches 0.4813 within 0.0001). That 0.4813 sits beside a harvested yield of 1,380 lbs/acre in the comparison example.

**Predicted lint yield (lbs/acre)** uses

```
lbs/acre = −7644.7 × (season average NDVI)² + 10613 × (season average NDVI) − 1989.4
```

unless you enter at least three earlier harvested yields that can be paired with a season average NDVI. Then the same quadratic shape is refit to those pairs. The attached comparison workbook does not store a more precise equation than these rounded video coefficients. At a season average NDVI of 0.5233 the equation gives about **1,471 lbs/acre**, not the highlighted 1,489.

**Percent versus the field average** is separate. On each 5-day step it divides this season's modeled NDVI by the average modeled NDVI of the earlier seasons, skips a step whose current value or earlier-season average is missing or not above 0, averages the ratios through the latest usable day, and reports `(that average − 1) × 100` as a percent above or below. A negative value from the curve, including one extrapolated before the first clear date, does not enter that average or the season average NDVI. Mid-season, the latest usable day is the last 5-day step that is not after today and not after the last clear satellite date. Harvested yields are not required.

When you enter past harvested yields, the predicted yield is also compared with their average, in lbs/acre. If you leave them blank, that comparison is not shown. The comparison that remains is the percent above or below this field's earlier-season NDVI average. Dr. Landivar's Honduras example yields are 1,380, 1,559, 1,628, 640, 912, and 1,224 lbs/acre (mean about 1,223.8 lbs/acre), beside R Avg 0.4813, 0.4768, 0.5024, 0.3167, 0.4329, and 0.5233. Those are his example, not this field, and they are not the unlabeled column whose values are 80, 85, 100, 45, and 65 (average 75).

## Credit

Yield method by **Dr. Juan A. Landivar**. The yield is an estimate only.

FieldYield is not affiliated with or endorsed by Texas A&M AgriLife Research. Map behavior follows Nadir, developed by Jose Luis Landivar Scott.

Sentinel data are used under the Copernicus Sentinel Data Legal Notice. Basemap tiles are Esri, EOX Sentinel-2 cloudless, and OpenFreeMap.
