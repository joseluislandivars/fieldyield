# FieldYield

[Open FieldYield in your browser](https://fieldyield.apps.grok.bot) to estimate yield from Sentinel-2 imagery and past harvests. Draw or upload a field, choose the crop, planting date and years, then enter past harvests. Canopy Cover is the default vegetation index.

Type a place name and choose a suggestion, or enter coordinates. Press Enter to use the highlighted result. Place suggestions come from Photon.

## Can I use another crop?

**FieldYield has been tested only on cotton.** The regression learns from prior harvests, so you can explore other crops. The planting-date rule and seasonal curve may fit them differently.

Choose years when the same crop grew in this field. Enter only years up to the planting year and a season length of 30 to 300 days. Only earlier harvests appear in the calibration inputs. Enter every historical yield in the same unit. **Field** uses only your entries. Yields above 8,000 lbs/acre are accepted in any supported unit.

**Field** is the default. If records are missing, choose **Texas NASS** to fill blank years with statewide averages for cotton lint, corn, soybean, sorghum or winter wheat. These are rough benchmarks, especially outside Texas. Your entries take priority. Enter yields for any missing years and for Custom crops. Changing the crop or field resets the source.

**County NASS** shows the average upland cotton lint yield for selected years before the target year. Hover over the average to see individual years and missing values. County data never fill blanks or enter the yield regression. The [USDA NASS county survey extract](https://quickstats.nass.usda.gov/data/spreadsheet/40D488EE-84D9-32AD-913B-DE3B3ED4BAC5.csv) covers 2018–2025. Only published values count toward the average. The browser locates the field center using simplified [2024 Census boundaries](https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html). Check the displayed county near borders. See the [rebuild script](scripts/county-nass.py) for sources.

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
3. **Model each season.** With at least six usable dates, FieldYield fits a seasonal log-normal curve. The [standard 3P model](lib/log-normal.ts) fits peak height, peak day and one width. The [experimental 4P model](lib/split-log-normal.ts) fits separate widths for growth and decline. FieldYield samples the curve every five days from planting through the season (150 days by default) and averages those values.
4. **Predict yield.** A [linear regression](lib/yield.ts) relates each earlier season’s average index to its harvested yield. The fit requires at least two prior seasons with distinct index averages. FieldYield applies the fitted line to the target season’s average. The Estimate yield button stays disabled until Years to include has at least two earlier seasons with harvested yields.

In the NDVI example, the curve peaks near 0.83, but its **seasonal average is 0.4942**. The line fitted to the three prior harvests gives **2,228.15 × 0.4942 + 152.81 ≈ 1,254 lbs/acre**.

**Midseason forecasts** project the curve beyond the latest usable image. The index comparison with earlier seasons uses only five-day intervals through that image. To avoid dividing by near-zero values, FieldYield skips percentage comparisons when the historical mean is below 5% of its seasonal peak or below 0.001. These dates still count toward the yield model.

**Automatic forecasts.** FieldYield returns one estimate. For cotton Canopy Cover before season end, it uses the experimental [four-parameter log-normal curve](lib/split-log-normal.ts) when a clear date follows the fitted peak and the model can be calibrated. With no observations after peak, the decline width is unconstrained, so the forecast uses 3P. Final estimates and other crop or index combinations use 3P. The historical seasons and yield equation always use the selected model. Fewer than two clear dates after the selected peak trigger a warning and limit reliability.

**Growth and decline.** The canopy curve models green cover. Its first derivative measures change in cover per day, which can turn negative as leaves senesce. It does not measure biomass accumulation. The 3P curve shares a width in log time and is asymmetric in calendar days. The 4P curve fits separate widths on either side of the peak, allowing rapid decline after slower canopy expansion. The choice depends on season stage and observations, without ranking models by fit score.

The [reliability rating](lib/reliability.ts) summarizes fit quality and data coverage. It does not measure forecast accuracy.

**Planting uncertainty.** FieldYield first searches from 30 days before the entered month and day through 85 days after it for the preset crops. If MSAVI2 finds no planting date for a season, FieldYield retries that season once from 60 days before through 120 days after, respecting the forecast cutoff. If both searches fail, the existing fallback uses the entered month and day. When the satellite dates used to detect planting are more than seven days apart, FieldYield gives the entered date more weight as the gap grows. Independent field records are still needed to assess planting-date and yield accuracy.

## Display and export

The browser streams progress by year and imagery provider. If imagery is unavailable, retry later. Slow providers have separate time budgets. The stream ends within four minutes with a result or an error. API clients should request `application/x-ndjson` or `text/event-stream` for estimates that may exceed the 25-second JSON budget.

The app supports English, Spanish, and Portuguese. [Yield units](lib/yield-units.ts) include `lbs/acre`, `kg/ha`, `@/ha` (15 kg per arroba), `qq/ha` (100 lbs per quintal), or `tm/ha` (1,000 kg per tonne). The browser remembers both choices. **Download PNG** uses the same settings and labels sample data.

<details>
<summary>Hosted API and database</summary>

Anyone with the public link can search for places, estimate yield and access imagery without signing in. Each browser gets **8 yield estimates, 40 place searches, 20 imagery searches and 300 map tiles** per rolling minute. A signed session cookie keeps the same allowance across tabs and reloads. Different browsers on the same network have separate allowances. [Signed-in viewers](lib/api-access.ts) have one allowance per account. A sitewide safety cap of four times each limit protects the upstream services. If a limit is reached, wait briefly and try again.

When 10 m Sentinel-2 leaves a cloud gap longer than 15 days, or too few clear dates, in a field of at least 1 hectare, FieldYield can fill the gap with 30 m NASA HLS Landsat (HLSL30 v2.0) scenes. For NASA Earthdata Login, set `EARTHDATA_USERNAME` and `EARTHDATA_PASSWORD` on the server, or `EARTHDATA_TOKEN`. FieldYield reuses or renews the Earthdata token automatically. Without these settings, only Sentinel-2 is used. HLS is never used for MTCI, because Landsat has no red-edge bands.

Postgres enforces [rate limits](lib/api-limits.ts) across instances. The build applies [migrations](migrations/) when a database is configured. Set `FIELDYIELD_TEST_DATABASE_URL` to an isolated Postgres database to include the concurrency test.

</details>

[Explore all field tools](https://joseluislandivars.github.io/field-tools/)

## Credits

Developed by **Jose L. Landivar Scott**. FieldYield is a personal project and is not affiliated with or endorsed by Texas A&M AgriLife Research. [MIT license](LICENSE).

- **Dr. Juan A. Landivar** developed the yield estimation method.
- **Dr. Pankaj Pal** contributed to FieldYield.

Sentinel-2 data are used under the Copernicus Sentinel Data Legal Notice. Basemaps come from Esri, EOX Sentinel-2 cloudless, and OpenFreeMap.

## Research and sources

### Papers and books

- Pal, P., Landivar-Bowles, J., Landivar-Scott, J., et al. (2025). [Unmanned aerial system and machine learning driven Digital-Twin framework for in-season cotton growth forecasting](https://doi.org/10.1016/j.compag.2024.109589). *Computers and Electronics in Agriculture*, 228, 109589.

  **Cotton growth.** The authors modeled drone-derived canopy cover, canopy volume and ExG. Their Equation 9 includes a baseline term. FieldYield’s [experimental 4P curve](lib/split-log-normal.ts) uses a separate decline width as its fourth parameter. The paper does not validate this satellite yield forecast.
- Leopold, A. C. (1964). [Plant growth and development](https://books.google.com/books?id=m-MVSG19P-EC). *McGraw-Hill*.

  **Plant physiology.** Background on growth, development and senescence. FieldYield’s curve selection rules are project decisions.
- dos Santos, C. L., Puntel, L. A., Bullock, D. S., & Miguez, F. E. (2026). [Improving crop phenology detection through nonlinear modeling of satellite vegetation indices](https://doi.org/10.1002/agj2.70646). *Agronomy Journal*, 118(6), e70646.

  **Planting dates.** The study examines how prior information can improve satellite estimates of crop dates. FieldYield sets its own [gap weighting rule](lib/planting.ts) and crop lags.
- Qi, J., Chehbouni, A., Huete, A. R., Kerr, Y. H., & Sorooshian, S. (1994). [A modified soil adjusted vegetation index](https://doi.org/10.1016/0034-4257(94)90134-1). *Remote Sensing of Environment*, 48(2), 119–126.

  **Green-up.** The MSAVI2 calculation reduces the influence of exposed soil when the [planting detector](lib/planting.ts) tracks early vegetation.
- Patrignani, A., & Ochsner, T. E. (2015). [Canopeo: A powerful new tool for measuring fractional green canopy cover](https://doi.org/10.2134/agronj15.0150). *Agronomy Journal*, 107(6), 2312–2320.

  **Canopy cover.** FieldYield adapts Oklahoma State University’s RGB classification to [satellite pixels](lib/vegetation.ts) with its own thresholds.
- Woebbecke, D. M., Meyer, G. E., Von Bargen, K., & Mortensen, D. A. (1995). [Color indices for weed identification under various soil, residue, and lighting conditions](https://doi.org/10.13031/2013.27838). *Transactions of the ASAE*, 38(1), 259–269.

  **ExG.** Background for excess green. FieldYield computes twice green minus red and blue from reflectance.
- Tucker, C. J. (1979). [Red and photographic infrared linear combinations for monitoring vegetation](https://doi.org/10.1016/0034-4257(79)90013-0). *Remote Sensing of Environment*, 8(2), 127–150.

  **NDVI.** FieldYield compares near-infrared and red reflectance with a normalized difference.
- Gitelson, A. A., Kaufman, Y. J., & Merzlyak, M. N. (1996). [Use of a green channel in remote sensing of global vegetation from EOS-MODIS](https://doi.org/10.1016/S0034-4257(96)00072-7). *Remote Sensing of Environment*, 58(3), 289–298.

  **GNDVI.** FieldYield uses green and near-infrared reflectance for this index.
- Dash, J., & Curran, P. J. (2004). [The MERIS terrestrial chlorophyll index](https://doi.org/10.1080/0143116042000274015). *International Journal of Remote Sensing*, 25(23), 5403–5413.

  **MTCI.** FieldYield adapts the MERIS index to Sentinel-2 bands B04, B05 and B06.
- Claverie, M., Ju, J., Masek, J. G., et al. (2018). [The Harmonized Landsat and Sentinel-2 surface reflectance data set](https://doi.org/10.1016/j.rse.2018.09.002). *Remote Sensing of Environment*, 219, 145–161.

  **Imagery gaps.** The paper describes harmonized surface reflectance. FieldYield uses the Landsat component when eligible Sentinel-2 observations are sparse.

### Data and software

- USDA National Agricultural Statistics Service (2018–2025). [Quick Stats county survey extract](https://quickstats.nass.usda.gov/data/spreadsheet/40D488EE-84D9-32AD-913B-DE3B3ED4BAC5.csv). *USDA NASS*, upland cotton lint yield in pounds per harvested acre.

  **County benchmark.** The historical average uses published values for the selected prior years. It stays separate from field records and the Texas statewide defaults.
- U.S. Census Bureau (2024). [Cartographic boundary files](https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html). *U.S. Census Bureau*, counties at 1:500,000.

  **County lookup.** The [benchmark builder](scripts/county-nass.py) simplifies county outlines for local lookup by field center.
- Copernicus. [Sentinel-2 Level-2A](https://sentiwiki.copernicus.eu/web/s2-products). *Copernicus Sentinel-2*, surface reflectance and scene classification.

  **Field observations.** The [satellite reader](lib/sentinel.ts) uses these bands to calculate vegetation indices and exclude clouds and shadows.
- NASA. [Harmonized Landsat and Sentinel-2](https://hls.gsfc.nasa.gov/). *NASA HLS*, HLSL30 v2.0.

  **Supplemental imagery.** FieldYield can add 30 m Landsat observations when the gap, field size and band requirements are met.

## How to cite

Jose L. Landivar Scott (2026). *FieldYield* ([v1.0.0](https://github.com/joseluislandivars/fieldyield/releases/tag/v1.0.0)).

## Support

- **Stars:** If you find this tool useful, please click the ⭐ **Star** button at the top of this GitHub page!
