# FieldYield

[Open FieldYield in your browser](https://fieldyield.apps.grok.bot) to estimate yield from Sentinel-2 imagery and past harvests. Draw a field or upload a boundary, use Canopy Cover or choose another vegetation index, and enter historical yields. **The Cotton Texas NASS and Field defaults are for cotton lint only.** Blank years use the selected default.

Type a place name and choose a suggestion, or enter coordinates. Press Enter to use the highlighted result. Place suggestions come from Photon.

## Can I use another crop?

**FieldYield has been tested only on cotton.** The regression learns from prior harvests, so you can explore other crops. The planting-date rule and seasonal curve may fit them differently.

Choose years when the same crop grew in this field. Enter every historical yield in the same unit, since blanks use cotton defaults. Check the planting date and season length. To test the model, use a known harvest as the target and fit only earlier years. Compare the prediction with the actual harvest across several seasons before relying on it.

## Example output

Both charts use simulated observations and the same three past harvests. Blue shows the 2026 curve. The dashed line averages all four seasons.

<p>
  <img src="docs/images/canopy-cover-sample.png" width="49%" alt="Sample Canopy Cover curves over 150 days. Predicted 2026 yield is 1,194 lbs/acre.">
  <img src="docs/images/ndvi-sample.png" width="49%" alt="Sample NDVI curves over 150 days. Predicted 2026 yield is 1,254 lbs/acre.">
</p>

## How FieldYield estimates yield

1. **Find planting dates.** Enter the target planting date or let FieldYield [estimate it](lib/planting.ts). For each season without a date, it counts back 40 days from the first rise of 0.05 above the spring minimum in the field’s median MSAVI2.
2. **Measure vegetation.** Choose one [vegetation index](lib/vegetation.ts) for all seasons — **Canopy Cover** (default), **ExG**, **GNDVI**, **NDVI**, or **MTCI**. FieldYield masks clouds and shadows using Sentinel-2 scene classification, skips dates above the cloud limit (0–100%, default 25%), and averages the index across usable field pixels.
3. **Model each season.** With at least six usable dates, FieldYield fits a [three-parameter log-normal curve](lib/log-normal.ts). Its parameters describe peak height, peak timing, and curve width. FieldYield samples the curve every five days from planting through the season (150 days by default) and averages those values.
4. **Predict yield.** A [linear regression](lib/yield.ts) relates each earlier season’s average index to its harvested yield. The fit requires at least two prior seasons with distinct index averages. FieldYield applies the fitted line to the target season’s average.

In the NDVI example, the curve peaks near 0.83, but its **seasonal average is 0.4942**. The line fitted to the three prior harvests gives **2,228.15 × 0.4942 + 152.81 ≈ 1,254 lbs/acre**.

**Midseason forecasts** project the curve beyond the latest usable image. The index comparison with earlier seasons uses only five-day intervals through that image. To avoid dividing by near-zero values, FieldYield skips percentage comparisons when the historical mean is below 5% of its seasonal peak or below 0.001. These dates still count toward the yield model.

The [reliability rating](lib/reliability.ts) summarizes fit quality and data coverage. It does not measure forecast accuracy.

## Display and export

If a chart is labeled as sample data, it does not represent your field.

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

Sentinel-2 data are used under the Copernicus Sentinel Data Legal Notice. Basemaps come from Esri, EOX Sentinel-2 cloudless, and OpenFreeMap.

## How to cite

Jose L. Landivar Scott (2026). *FieldYield* ([v1.0.0](https://github.com/joseluislandivars/fieldyield/releases/tag/v1.0.0)).
