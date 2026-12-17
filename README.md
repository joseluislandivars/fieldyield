# FieldYield

FieldYield estimates cotton **lint yield** for a field you draw on a map. The yield is an **estimate only**. The method is from **Dr. Juan A. Landivar**.

Choose **EN**, **ES**, or **PT** in the search bar. The first visit uses English and lbs/acre. This browser remembers the language and yield unit when storage is available. Field boundaries, yields and predictions are never saved as preferences. The chart and its PNG export follow the language and yield unit selected on the page.

The map follows the same idea as [Nadir](https://github.com/joseluislandivars/nadir-imagery-discovery): search a place or coordinates and switch basemaps.

## Run it

```bash
npm install
npm test
npm run dev
```

Open http://localhost:3457. To preview a production build locally, stop the development server and run `npm run build && npm run preview`.

## API access

Use `npm start` for hosted deployment. Keep Grok Build access private. Each API route requires a signed-in person and verifies Grok Build’s signed viewer token against the configured issuer and app ID. API keys and missing or invalid assertions are rejected. The hosting platform supplies `CURSOR_APP_ID` and `CURSOR_APP_IDENTITY_ISSUER`.

Only `npm run dev` and `npm run preview` explicitly enable a simulated local viewer. Both bind to 127.0.0.1. Do not expose preview mode through a public proxy. Hosted identity settings disable this mode.

Each viewer can run 8 estimates, 40 place searches, 20 imagery searches and 300 tile requests per rolling minute. Each route also limits total requests to four times its viewer quota. Hosted servers share a Postgres rolling window. Only the local preview uses in-memory counters. A 429 response includes the wait time in seconds in `Retry-After`.

Grok Build provisions Postgres from `cursor-app.json`. The build applies pending SQL files under `migrations/` using `DATABASE_URL_UNPOOLED` or `DATABASE_URL`. Runtime requires `DATABASE_URL` and returns 503 if it cannot enforce a limit. The counter table holds the route, a SHA-256 digest of the viewer ID and the request timestamp. Each request removes expired entries for its route. No field data or tokens go into this table.

To include the concurrent quota test, set `FIELDYIELD_TEST_DATABASE_URL` to an isolated test Postgres connection and run `npm test`. The test creates and removes a unique schema.

## How to use it

1. Search a place, or type coordinates with **latitude first** (`27.68, -97.75` or `27.68 N, 97.75 W`).
2. Draw the field, or upload a boundary (GeoJSON, KML, KMZ, or a zipped shapefile). Click corners, then click the first corner again or double-click to close a drawing. There is no acreage, soil, or variety input.
3. Planting date is optional. A date you type is day 0 only for that year. Leave it blank to estimate the target year too. Days after planting are counted from each year's own planting date.
4. Optionally list the years to include, such as `2025, 2023, 2021, 2019`. With a blank planting date, the latest listed year is the target and the others are earlier yield inputs. The current calendar year is not added. Leave both blank to use the current Chicago year and the five years before it. A typed planting date still sets the target year if that year is not in the list. A year you leave out is not downloaded and is not part of the field average. Harvested-yield boxes appear only for the earlier years.
5. Leave the season at 150 days, or change the season length. **150 days is only a rough Texas cotton season.** Each included year runs from its planting date through that many days.
6. Set the cloud-cover limit. The range is **0% to 100%**, with **25%** selected initially. The selected percentage sets the maximum cloud and shadow cover over the field. Cloudy pixels are masked out, and a date above this limit is skipped. Planting-date estimates do not use this limit.
7. Choose **lbs/acre** (default), **kg/ha**, **@/ha**, **qq/ha**, or **tm/ha**. Calculations use lbs/acre throughout. One lb/acre equals 1.12085116 kg/ha. An arroba is 15 kg. Each cotton quintal is 100 lbs (45.359237 kg). A metric tonne is 1,000 kg. Switching units leaves the original values intact.
8. Harvested yield starts from Texas NASS for that year, or from Driscoll Field if you switch to it. A number you type replaces that year. One default is always selected.

Each year without a typed date gets a planting date from Sentinel-2 MSAVI2. The result labels that year **Estimated (MSAVI2)**. If you typed a date and an earlier year cannot be estimated, that year uses the month and day you entered and is labeled **Fallback**. If the planting date is blank and a year cannot be estimated, it uses the median month and day of the years detected in that run, or April 1 when none are detected. February 29 uses February 28 in years that have no February 29. The year you typed is labeled **Entered**. When the target date was estimated or is a fallback, the page shows one line such as “Estimated planting date: Mar 24, 2025”.

## What you see

- **Predicted lint yield** in the selected unit.
- **Percent above or below the field average**, including mid-season, through the latest day that has satellite data. This still appears when past yields are blank. It uses the modeled vegetation index only.
- **Season average** of the selected vegetation index (Canopy Cover, ExG, GNDVI, NDVI, or MTCI). This is calculated. You do not type it. NDVI is the default.
- The curve and the 5-day series for each season, with units on every value.

Changing a field or calculation input hides the previous prediction, chart and download until you run a new estimate or restore the original inputs. Changing language or display units preserves the result. This also applies to edits made while imagery is loading.

If the satellite service fails and the app uses **sample data**, the page, exported chart and filename identify the example in the selected language.

### Prediction reliability

Expand the rating under a Sentinel-2 prediction to see the historical yield regression R², number of seasons, target year image count and last observed day. This heuristic describes the available evidence. It is not a probability, confidence interval or validation of forecast accuracy. No rating appears for examples or unavailable predictions.

- **Limited** applies when fewer than three prior seasons support the line, historical yields have no variation, the slope is nonpositive, either the yield or target curve fit has R² below 0.5, fewer than eight target dates are usable, observations end before 60% of the season, or the target index lies outside the fitted historical range.
- **Strong** requires at least five prior seasons with entered yields, at least twelve usable target dates, observations through 90% of the season and both R² values of at least 0.8. Any limit above takes priority.
- **Moderate** covers the remaining cases. Preset yields can receive at most this rating.

## The method

For the drawn field, FieldYield reads Sentinel-2 Level-2A. When the read-only Copernicus Data Space S3 keys are set on the server, it lists scenes from the Copernicus catalog and reads the bands the selected vegetation index needs from that archive. Processing baseline 04.00 and newer applies the −0.1 reflectance offset once. Until both keys are set, it keeps using Element 84 Earth Search: Collection 1, and the older public COGs when Collection 1 has no clear date, without applying −0.1 a second time.

The vegetation index is one choice at a time: Canopy Cover, ExG, GNDVI, NDVI, or MTCI. Canopy Cover is the green fraction of clear pixels after the stated sRGB step. MTCI is `(B06 − B05) / (B05 − B04)`, with B05 and B06 taken from the 20 m cell under each 10 m pixel. A pixel is left out when `|B05 − B04|` is under 0.000001 or the result is not finite. ExG is `2×green − red − blue`. GNDVI is `(near infrared − green) / (near infrared + green)`. NDVI is `(near infrared − red) / (near infrared + red)`. Collection 1 reflectance is digital number × 0.0001 − 0.1, applied once to every band that index reads. The value kept for each clear date is the average of the selected index on the clear pixels inside the field. Tiles are searched up to the greater of the selected percent and 80 percent cloud cover. Each 10 m pixel takes the 20 m scene class under it. Classes 0, 1, 3, 8, 9, 10, and 11 are masked. Clear classes are 2, 4, 5, 6, and 7. A date is skipped when masked pixels are more than the selected percent of the field, or when no clear pixel remains. A scene with no classification layer is kept only when its tile cloud cover is within the selected percent, and then every valid field pixel is used. Same-day scenes prefer Collection 1, then the lower in-field cloud percent, then the lower tile cloud cover.

That is done for this season, from the planting date you enter, and for the earlier years you list. Each other year first gets its own planting date: Sentinel-2 scenes from day-of-year 40 through 175, without the yield cloud limit, keeping the newest processing baseline when a date was reprocessed. The field is pulled in 18 meters. Pixels must be vegetation or bare soil, at least 70 percent of the buffered field, and the field median MSAVI2 has to rise 0.05 after the spring minimum. The planting date is that crossing minus 40 days. Left blank, the years are the current season and the **five earlier seasons**.

Each season with at least **6 clear dates** gets a 3-parameter log-normal curve, with day in days after planting. The page shows the fit R² and the clear-date count. A season with fewer than 6 clear dates is named and left out. The modeled curve on the 5-day grid stays inside 0 to 1 for Canopy Cover, GNDVI, and NDVI, and stays at or above 0 for ExG and MTCI. A step below 0 counts as 0 in the season average, the 5-day comparison, and the chart.

The curve is then read every **5 days** from day 0 through the season length (150 days unless you change it).

**Season average (R Avg)** is the average of that season's modeled index on those 5-day steps. For Canopy Cover, GNDVI, and NDVI, a step below 0 counts as 0 and a step above 1 counts as 1. For ExG and MTCI, a step below 0 counts as 0. It is not a ratio, and it is not something you type. In Dr. Landivar's 2019 example, modeled NDVI from day 0 through day 140 every 5 days averages to the printed **0.4813** (the two-decimal values average to 0.48138, which matches 0.4813 within 0.0001). That 0.4813 sits beside a harvested yield of 1,380 lbs/acre in the comparison example.

**Predicted lint yield (lbs/acre)** is fit on every run from the earlier seasons that have a curve. Each earlier season uses the yield you typed, or the selected default when that year is blank. Two or more seasons always fit a line, Yield = b × R Avg + c. The reported yield is never below 0. The fit summary stays one line, such as “Fit from 4 earlier seasons (Texas NASS defaults).” When the slope b is negative, the page adds one line: “Historical yields don't increase with this field's NDVI—enter actual field yields for a better fit.” Fewer than two seasons, or a fit that does not resolve, leaves the yield unavailable. There is no hardcoded yield equation.

Texas NASS is the default, in lbs/acre: 2015 610, 2016 748, 2017 809, 2018 783, 2019 589, 2020 696, 2021 666, 2022 734, 2023 618, 2024 656, 2025 628. A year outside that range uses 685 lbs/acre, the 2015–2025 mean. Field is by year: 2019 1,380, 2020 1,559, 2021 1,628, 2022 640, 2023 912, 2024 1,071, 2025 1,410, 2026 957. A year outside 2019–2026 uses 1,195 lbs/acre. The predicted yield is compared with the historical average of the same earlier-season yields used in the fit.

**Percent versus the field average** is separate. On each 5-day step it divides this season's modeled NDVI by the average modeled NDVI of the earlier seasons, skips a step whose current value or earlier-season average is missing or not above 0, averages the ratios through the latest usable day, and reports `(that average − 1) × 100` as a percent above or below. A clamped 0, including one extrapolated before the first clear date, does not enter that percent. The same step counts as 0 in the season average NDVI. Mid-season, the latest usable day is the last 5-day step that is not after today and not after the last clear satellite date. Harvested yields are not required.

## Credit

Yield method by **Dr. Juan A. Landivar**. The yield is an estimate only.

FieldYield is not affiliated with or endorsed by Texas A&M AgriLife Research. Map behavior follows Nadir, developed by Jose Luis Landivar Scott.

Sentinel data are used under the Copernicus Sentinel Data Legal Notice. Basemap tiles are Esri, EOX Sentinel-2 cloudless, and OpenFreeMap.
