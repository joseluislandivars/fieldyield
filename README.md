# FieldYield

[Open FieldYield](https://fieldyield.apps.grok.bot) to estimate cotton lint yield from Sentinel-2 imagery and past harvests. Draw a field or upload a boundary, choose a vegetation index, and enter historical yields. Blank years use the selected Texas NASS or Driscoll Field preset.

## Can I use another crop?

**FieldYield has been tested only on cotton.** The regression learns from prior harvests, so you can explore other crops. The planting-date rule and seasonal curve may fit them differently. The interface and PNG still refer to cotton lint.

Choose years when the same crop grew in this field. Enter every historical yield in the same unit, since blanks use cotton defaults. Check the planting date and season length. To test the model, use a known harvest as the target and fit only earlier years. Compare the prediction with the actual harvest across several seasons before relying on it.

## Example output

Both charts use simulated observations and the same three past harvests. Blue shows the 2026 curve. The dashed line averages all four seasons.

<p>
  <img src="docs/images/ndvi-sample.png" width="49%" alt="Sample NDVI curves over 150 days. Predicted 2026 lint yield is 1,254 lbs/acre.">
  <img src="docs/images/canopy-cover-sample.png" width="49%" alt="Sample Canopy Cover curves over 150 days. Predicted 2026 lint yield is 1,194 lbs/acre.">
</p>

## How FieldYield estimates yield

1. **Find planting dates.** Enter the target planting date or let FieldYield [estimate it](lib/planting.ts). For each season without a date, it counts back 40 days from the first rise of 0.05 above the spring minimum in the field’s median MSAVI2.
2. **Measure vegetation.** Choose one [vegetation index](lib/vegetation.ts) for all seasons — **NDVI** (default), **Canopy Cover**, **ExG**, **GNDVI**, or **MTCI**. FieldYield masks clouds and shadows using Sentinel-2 scene classification, skips dates above the cloud limit (0–100%, default 25%), and averages the index across usable field pixels.
3. **Model each season.** With at least six usable dates, FieldYield fits a [three-parameter log-normal curve](lib/log-normal.ts). Its parameters describe peak height, peak timing, and curve width. FieldYield samples the curve every five days from planting through the season (150 days by default) and averages those values.
4. **Predict lint yield.** A [linear regression](lib/yield.ts) relates each earlier season’s average index to its harvested yield. The fit requires at least two prior seasons with distinct index averages. FieldYield applies the fitted line to the target season’s average.

In the NDVI example, the curve peaks near 0.83, but its **seasonal average is 0.4942**. The line fitted to the three prior harvests gives **2,228.15 × 0.4942 + 152.81 ≈ 1,254 lbs/acre**.

**Midseason forecasts** project the curve beyond the latest usable image. The index comparison with earlier seasons uses only five-day intervals through that image. The [reliability rating](lib/reliability.ts) summarizes fit quality and data coverage. It does not measure forecast accuracy.

## Display and export

The app supports English, Spanish, and Portuguese. [Yield units](lib/yield-units.ts) include `lbs/acre`, `kg/ha`, `@/ha` (15 kg per arroba), `qq/ha` (100 lbs per cotton quintal), or `tm/ha` (1,000 kg per tonne). The browser remembers both choices. **Download PNG** uses the same settings and labels sample data.

## Run locally

[Download FieldYield for macOS or Windows](https://github.com/joseluislandivars/fieldyield/archive/refs/heads/main.zip) and extract the ZIP to a writable folder.

- **macOS** — Open Terminal and run the command below if you extracted the ZIP in Downloads. If you moved the folder, open Terminal there and run `bash start.sh`.
- **Windows** — Double-click **Start.cmd** in the extracted folder.

```sh
cd "$HOME/Downloads/fieldyield-main" && bash start.sh
```

Keep the terminal open while you work. Press **Ctrl+C** to stop.

The first launch needs internet access and can take several minutes. The launcher uses Node.js 24 if installed. Otherwise it downloads and verifies a copy in this folder. Reopen the same launcher to use the saved build.

**Manual setup** requires [Node.js 24](https://nodejs.org/). With nvm, run `nvm use 24` before `npm ci` in each new terminal. If needed, run `nvm install 24` first.

```sh
npm ci
npm test
npm run build
npm run preview
```

Open [localhost:3457](http://localhost:3457). Local estimates use public Earth Search imagery by default. If the satellite service fails, check for the sample data label before interpreting a chart.

<details>
<summary>Hosted API and database</summary>

Hosted API routes verify [signed viewer identities](lib/api-access.ts) and share [rate limits](lib/api-limits.ts) through Postgres. The build applies [migrations](migrations/) when a database is configured. Set `FIELDYIELD_TEST_DATABASE_URL` to an isolated Postgres database to include the concurrency test.

</details>

[All four tools](https://joseluislandivars.github.io/nadir/) · Nadir, FieldYield, Parcel and Plot

## Credits

Developed by **Jose Luis Landivar Scott**. FieldYield is a personal project and is not affiliated with or endorsed by Texas A&M AgriLife Research.

- **Dr. Juan A. Landivar** developed the yield estimation method.
- **Dr. Pankaj Pal** contributed to FieldYield.
- The map follows [Nadir](https://github.com/joseluislandivars/nadir) by Jose Luis Landivar Scott.

Sentinel-2 data are used under the Copernicus Sentinel Data Legal Notice. Basemaps come from Esri, EOX Sentinel-2 cloudless, and OpenFreeMap.

## How to cite

Landivar Scott, Jose Luis. FieldYield. 2026.
