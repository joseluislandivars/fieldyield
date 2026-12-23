# FieldYield

[Open FieldYield in your browser](https://fieldyield.apps.grok.bot) to estimate yield from Sentinel-2 imagery and past harvests. Draw or upload a field, choose the crop, planting date and years, then enter past harvests. Canopy Cover is the default vegetation index.


Type a place name and choose a suggestion, or enter coordinates. Press Enter to use the highlighted result. Place suggestions come from Photon.

## Can I use another crop?

**FieldYield has been tested only on cotton.** The regression learns from prior harvests, so you can explore other crops. The planting-date rule and seasonal curve may fit them differently.

Choose years when the same crop grew in this field. Enter every historical yield in the same unit. **Field** uses only your entries. Yields above 8,000 lbs/acre are accepted in any supported unit.

**Field** is the default. If records are missing, choose **Texas NASS** to fill blank years with statewide averages for cotton lint, corn, soybean, sorghum or winter wheat. These are rough benchmarks, especially outside Texas. Your entries take priority. Enter yields for any missing years and for Custom crops. Changing the crop or field resets the source.

**County NASS** shows the average and individual upland cotton lint yields for selected years before the target year. It never fills blanks or enters either regression. The [USDA NASS county survey extract](https://quickstats.nass.usda.gov/data/spreadsheet/40D488EE-84D9-32AD-913B-DE3B3ED4BAC5.csv) covers 2018–2025. Only published values count toward the average. The browser locates the field center using simplified [2024 Census boundaries](https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html). Check the displayed county near borders. See the [rebuild script](scripts/county-nass.py) for sources.

Texas soybean yields come from USDA NASS *Crop Production* summaries for [2015–17](https://esmis.nal.usda.gov/publication/crop-production-annual-summary/2018-01-12), [2018–20](https://esmis.nal.usda.gov/publication/crop-production-annual-summary/2021-01-12), [2021–23](https://esmis.nal.usda.gov/publication/crop-production-annual-summary/2024-01-12) and [2023–25](https://esmis.nal.usda.gov/publication/crop-production-annual-summary/2026-01-12), converted at 60 lbs/bu.

Check **Use entered date** to keep the date you typed for the target year only. Earlier calibration seasons still use the satellite planting-date estimate. Estimate yield needs at least two earlier seasons with harvested yields. To test the model, use a known harvest as the target and fit only earlier years. Compare the prediction with the actual harvest across several seasons before relying on it.

## Example output

Both charts use simulated observations and the same three past harvests. Blue shows the 2026 curve. The dashed line averages all four seasons.

<p>
  <img src="docs/images/canopy-cover-sample.png" width="49%" alt="Sample Canopy Cover curves over 150 days. Predicted 2026 yield is 1,194 lbs/acre.">
  <img src="docs/images/ndvi-sample.png" width="49%" alt="Sample NDVI curves over 150 days. Predicted 2026 yield is 1,254 lbs/acre.">
</p>

## How FieldYield estimates yield

1. **Find planting dates.** Enter the target planting date. Leave **Use entered date** unchecked to let FieldYield [estimate it](lib/planting.ts) from MSAVI2, using the crop lag (Cotton 40 days, Corn 27, Soybean 30, Sorghum 25, Winter wheat 22, or Custom). The Sorghum lag is the median from 20 clean commercial grain sorghum site-years in the [Texas A&M AgriLife Grain Sorghum Performance Trials, 2023–2026](https://varietytesting.tamu.edu/grainsorghum/). Check **Use entered date** to use the exact entered date for the target year only. Earlier calibration seasons still run the MSAVI2 estimate.
2. **Measure vegetation.** Choose one [vegetation index](lib/vegetation.ts) for all seasons — **Canopy Cover** (default), **ExG**, **GNDVI**, **NDVI**, or **MTCI**. FieldYield masks clouds and shadows using Sentinel-2 scene classification, skips dates above the cloud limit (0–100%, default 25%), and averages the index across usable field pixels.
3. **Model each season.** With at least six usable dates, FieldYield fits a [three-parameter log-normal curve](lib/log-normal.ts). Its parameters describe peak height, peak timing, and curve width. FieldYield samples the curve every five days from planting through the season (150 days by default) and averages those values.
4. **Predict yield.** A [linear regression](lib/yield.ts) relates each earlier season’s average index to its harvested yield. The fit requires at least two prior seasons with distinct index averages. FieldYield applies the fitted line to the target season’s average. The Estimate yield button stays disabled until Years to include has at least two earlier seasons with harvested yields.

In the NDVI example, the curve peaks near 0.83, but its **seasonal average is 0.4942**. The line fitted to the three prior harvests gives **2,228.15 × 0.4942 + 152.81 ≈ 1,254 lbs/acre**.

**Midseason forecasts** project the curve beyond the latest usable image. The index comparison with earlier seasons uses only five-day intervals through that image. To avoid dividing by near-zero values, FieldYield skips percentage comparisons when the historical mean is below 5% of its seasonal peak or below 0.001. These dates still count toward the yield model.

**Automatic forecasts.** FieldYield returns one estimate. For cotton Canopy Cover before season end, it uses the experimental [four-parameter log-normal curve](lib/split-log-normal.ts) when a clear date follows the fitted peak and the model can be calibrated. With no observations after peak, the decline width is unconstrained, so the forecast uses 3P. Final estimates and other crop or index combinations use 3P. The historical seasons and yield equation always use the selected model. Fewer than two clear dates after the selected peak trigger a warning and limit reliability.

**Growth and decline.** The canopy curve models green cover. Its first derivative measures change in cover per day, which can turn negative as leaves senesce. It does not measure biomass accumulation. The 3P curve shares a width in log time and is asymmetric in calendar days. The 4P curve fits separate widths on either side of the peak, allowing rapid decline after slower canopy expansion. The choice depends on season stage and observations, without ranking models by fit score.

The [reliability rating](lib/reliability.ts) summarizes fit quality and data coverage. It does not measure forecast accuracy.

## Display and export

The browser streams progress by year and imagery provider. If imagery is unavailable, retry later. Slow providers have separate time budgets. The stream ends within four minutes with a result or an error. API clients should request `application/x-ndjson` or `text/event-stream` for estimates that may exceed the 25-second JSON budget.

The app supports English, Spanish, and Portuguese. [Yield units](lib/yield-units.ts) include `lbs/acre`, `kg/ha`, `@/ha` (15 kg per arroba), `qq/ha` (100 lbs per quintal), or `tm/ha` (1,000 kg per tonne). The browser remembers both choices. **Download PNG** uses the same settings and labels sample data.

<details>
<summary>Hosted API and database</summary>

Anyone with the public link can search for places, estimate yield and access imagery without signing in. Each browser gets **8 yield estimates, 40 place searches, 20 imagery searches and 300 map tiles** per rolling minute. A signed session cookie keeps the same allowance across tabs and reloads. Different browsers on the same network have separate allowances. [Signed-in viewers](lib/api-access.ts) have one allowance per account. A sitewide safety cap of four times each limit protects the upstream services. If a limit is reached, wait briefly and try again.

Postgres enforces [rate limits](lib/api-limits.ts) across instances. The build applies [migrations](migrations/) when a database is configured. Set `FIELDYIELD_TEST_DATABASE_URL` to an isolated Postgres database to include the concurrency test.

</details>

[Explore all field tools](https://joseluislandivars.github.io/field-tools/)

## Credits

Developed by **Jose L. Landivar Scott**. FieldYield is a personal project and is not affiliated with or endorsed by Texas A&M AgriLife Research. [MIT license](LICENSE).

- **Dr. Juan A. Landivar** developed the yield estimation method.
- **Dr. Pankaj Pal** contributed to FieldYield.

**Related research.** Pal, P., Landivar-Bowles, J., Landivar-Scott, J., et al. (2025). [Unmanned aerial system and machine learning driven Digital-Twin framework for in-season cotton growth forecasting](https://doi.org/10.1016/j.compag.2024.109589). *Computers and Electronics in Agriculture*, 228, 109589. The study uses a four-parameter log-normal curve to model drone-derived cotton canopy cover, canopy volume and ExG. FieldYield uses a three-parameter seasonal curve and fits a separate linear relationship between the seasonal average and harvested yield.

When 10 m Sentinel-2 leaves a cloud gap longer than 15 days, or too few clear dates, in a field of at least 1 hectare, FieldYield can fill the gap with 30 m NASA HLS Landsat (HLSL30 v2.0) scenes. This needs a NASA Earthdata Login: set `EARTHDATA_USERNAME` and `EARTHDATA_PASSWORD` on the server, or `EARTHDATA_TOKEN`. FieldYield reuses or renews the Earthdata token automatically. Without these settings, only Sentinel-2 is used. HLS is never used for MTCI, because Landsat has no red-edge bands.

Planting dates found across a cloud gap longer than 7 days are blended toward the entered planting date, with less weight on the satellite date as the gap grows. Pulling uncertain field-level planting estimates toward prior information, and combining Landsat and Sentinel-2 observations, follows dos Santos, C. L., Puntel, L. A., Bullock, D. S., & Miguez, F. E. (2026), *Improving crop phenology detection through nonlinear modeling of satellite vegetation indices*, Agronomy Journal, 118, e70646 ([doi:10.1002/agj2.70646](https://doi.org/10.1002/agj2.70646)).

Canopy Cover uses the Canopeo green canopy classification method developed at Oklahoma State University by Patrignani, A., & Ochsner, T. E. (2015), *Canopeo: A Powerful New Tool for Measuring Fractional Green Canopy Cover*, Agronomy Journal, 107(6), 2312–2320 ([doi:10.2134/agronj15.0150](https://doi.org/10.2134/agronj15.0150)).

Sentinel-2 data are used under the Copernicus Sentinel Data Legal Notice. Basemaps come from Esri, EOX Sentinel-2 cloudless, and OpenFreeMap.

## How to cite

Jose L. Landivar Scott (2026). *FieldYield* ([v1.0.0](https://github.com/joseluislandivars/fieldyield/releases/tag/v1.0.0)).

## Support

- **Stars:** If you find this tool useful, please click the ⭐ **Star** button at the top of this GitHub page!
