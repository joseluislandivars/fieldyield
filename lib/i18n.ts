import { vegetationIndexLabel, type VegetationIndex } from "./vegetation";
import { REFERENCE_FIELD_MEAN_LBS_PER_ACRE, texasNassSeries, type Estimate, type YieldEquation } from "./yield";
import { formatYield, fromLbsPerAcre, type YieldUnit } from "./yield-units";

export const LANGUAGES = ["EN", "ES", "PT"] as const;
export type Language = typeof LANGUAGES[number];

const en = {
  locale: "en-US", language: "Language", name: "English", search: "Search places or coordinates",
  searching: "Searching…", goToCoordinates: "Go to these coordinates",
  place: "Place", unnamed: "Unnamed place", zoom: "Zoom", zoomIn: "Zoom in", zoomOut: "Zoom out",
  tools: "Field tools", map: "Map", attribution: "Toggle attribution", style: "Map style",
  satellite: "Satellite", cloudless: "Cloudless", streets: "Streets", none: "None",
  draw: "Draw a field", cancel: "Cancel drawing", upload: "Upload an area", boundary: "Boundary",
  formats: "GeoJSON, KML, KMZ, or zipped shapefile.", file: "Choose file",
  corners: "Click the corners, then the first corner again to close the field.",
  field: "Field", clear: "Clear", copyCoordinates: "Copy coordinates", copied: "Copied", estimate: "Yield estimate",
  developer: "Developed by",
  tagline: "Estimate crop yield from satellite imagery.",
  disclaimer: "FieldYield is a personal project and is not affiliated with or endorsed by Texas A&M AgriLife Research.",
  cropScope: "Tested only on cotton. Other crops are experimental.",
  cropGuide: "The model learns from past harvests. For another crop, select only years when you grew it in this field and enter every yield. Check the planting date and season length, then test against a known harvest you left out of the fit.",
  planting: "Estimated planting date", useEnteredDate: "Use entered date",
  usingEntered: "Using entered planting date for the target year",
  earlierSatellite: "Earlier seasons stay satellite-estimated.",
  enteredHelp: "Uses the date you entered for the target year only. Earlier calibration seasons still use the satellite planting-date estimate.",
  years: "Years to include", length: "Season length (days)",
  crop: "Crop", cotton: "Cotton", corn: "Corn", soybean: "Soybean", sorghum: "Sorghum", winterWheat: "Winter wheat", custom: "Custom",
  customLag: "Custom lag (days)",
  cropHelp: "Sets the typical days from planting until the emerging crop first becomes visible in satellite imagery, used to estimate past planting dates (Cotton 40 days, Corn 27 days, Soybean 30 days, Sorghum 25 days, Winter wheat 22 days), or choose Custom to adjust for your crop or region.",
  needSeasons: "Enter at least two earlier seasons with harvested yields to estimate yield.",
  info: "More information",
  needPlanting: "Enter an estimated planting date.",
  badCustomLag: "Enter a custom lag from 1 to 120 days.",
  cloud: "Cloud cover limit", mask: "Skip images above this limit. Clouds and shadows are excluded from the calculation.",
  index: "Vegetation index", canopy: "Canopy Cover", harvested: "Harvested yield", preset: "Harvested yield default",
  cottonDefaults: "Field uses reference cotton lint yields for blank cotton years only. For other crops enter every field yield or select a matching Texas NASS series. Typed values override references.",
  typedSource: "Entered", requiredSource: "Required", refSource: "Reference", meanSource: "Mean",
  requiredYields: "Enter a field yield for every earlier season of this crop.",
  texas_nass: "Cotton Texas NASS", texas_nass_sorghum: "Sorghum Texas NASS", texas_nass_corn: "Corn Texas NASS", texas_nass_wheat: "Wheat Texas NASS",
  reference_field: "Field", unit: "Yield unit",
  units: { "lbs/acre": "lbs/acre", "kg/ha": "kg/ha", "@/ha": "arrobas/ha (@/ha)", "qq/ha": "quintals/ha (qq/ha, 100 lbs each)", "tm/ha": "metric tonnes/ha (tm/ha)" },
  fewDates: "{year} has {count} usable dates. The seasonal curve needs at least {min}.",
  fewCurves: "At least two earlier seasons need usable curves. Check the years and cloud cover.",
  plantingStage: "Planting date", seasonStage: "Season imagery",
  reading: "Analyzing satellite images…", calculate: "Estimate yield", predicted: "Predicted yield",
  unavailable: "Not available", average: "Compared with earlier seasons", history: "Historical average yield",
  gap: "Predicted yield is {amount} {direction} the historical average.", similarYield: "Predicted yield is close to the historical average.",
  downloadFailed: "Could not save the PNG. Please try again.",
  above: "above", below: "below", same: "About the same", versus: "the field average",
  through: "Through", days: "days", day: "day", after: "after planting",
  stale: "Inputs changed. Run the estimate again to update the results.",
  sampleLabel: "Sample data", reliability: "Prediction reliability",
  limited: "Limited", moderate: "Moderate", strong: "Strong",
  historyFit: "Historical yield fit", seasonsUsed: "Prior seasons", targetDates: "Usable dates in target year",
  projection: "The model projects the rest of the season beyond the last usable image.",
  latestDay: "Last observation (days after planting)",
  weakHistory: "The historical yields provide limited support for this prediction.",
  sparse: "The target season has limited image coverage or a weak curve fit.",
  outsideRange: "The target index falls outside the historical range.",
  presets: "The estimate uses the selected default for missing yields.",
  guide: "This rating summarizes data quality. It does not measure prediction accuracy.",
  sample: "Sample data. These values do not represent this field.",
  noFit: "A yield estimate needs at least two earlier seasons with different average index values.", fitFrom: "Fit from", prior: "earlier seasons",
  entered: "entered yields", outside: "Years outside", use: "use",
  slope: "Historical yields do not increase with this field’s {index}. Enter actual field yields for a better fit.",
  comparison: "5-day comparison", dap: "DAP", current: "Target year", mean: "Mean", diff: "% diff",
  year: "Year", season: "Season", clearDates: "Usable dates", fit: "Fit", yield: "Yield",
  axis: "Days after planting", legend: "Mean (all years)", download: "Download PNG",
  chart: "Modeled {index} by days after planting", fallback: "Fallback planting date", estimated: "Estimated planting date",
  range: "Enter a yield between 0 and", failed: "Unable to complete the request. Please try again.",
};

const es: typeof en = {
  locale: "es-ES", language: "Idioma", name: "Español", search: "Buscar lugares o coordenadas",
  searching: "Buscando…", goToCoordinates: "Ir a estas coordenadas",
  place: "Lugar", unnamed: "Lugar sin nombre", zoom: "Zoom", zoomIn: "Acercar", zoomOut: "Alejar",
  tools: "Herramientas de parcela", map: "Mapa", attribution: "Ver u ocultar créditos", style: "Estilo de mapa",
  satellite: "Satélite", cloudless: "Sin nubes", streets: "Calles", none: "Ninguno",
  draw: "Dibujar parcela", cancel: "Cancelar dibujo", upload: "Cargar un área", boundary: "Límite de la parcela",
  formats: "GeoJSON, KML, KMZ o shapefile comprimido en ZIP.", file: "Elegir archivo",
  corners: "Marca las esquinas y vuelve a pulsar la primera para cerrar la parcela.",
  field: "Parcela", clear: "Borrar", copyCoordinates: "Copiar coordenadas", copied: "Copiado", estimate: "Estimación del rendimiento",
  developer: "Desarrollado por",
  tagline: "Estima el rendimiento con datos satelitales.",
  disclaimer: "FieldYield es un proyecto personal y no está afiliado ni respaldado por Texas A&M AgriLife Research.",
  cropScope: "Probado solo con algodón. El uso en otros cultivos es experimental.",
  cropGuide: "El modelo se ajusta con cosechas anteriores. Para otro cultivo, selecciona solo los años en que lo sembraste en este lote e ingresa todos los rendimientos. Revisa la fecha de siembra y la duración del ciclo. Compara la estimación con una cosecha conocida que hayas excluido del ajuste.",
  planting: "Fecha de siembra estimada", useEnteredDate: "Usar fecha ingresada",
  usingEntered: "Usando la fecha de siembra ingresada para el año objetivo",
  earlierSatellite: "Los ciclos anteriores siguen estimados por satélite.",
  enteredHelp: "Usa la fecha ingresada solo para el año objetivo. Los ciclos anteriores de calibración siguen usando la estimación satelital de la fecha de siembra.",
  years: "Años a incluir", length: "Duración del ciclo (días)",
  crop: "Cultivo", cotton: "Algodón", corn: "Maíz", soybean: "Soya", sorghum: "Sorgo", winterWheat: "Trigo de invierno", custom: "Personalizado",
  customLag: "Retraso personalizado (días)",
  cropHelp: "Define los días típicos desde la siembra hasta que el cultivo emergente se ve por primera vez en las imágenes satelitales, usados para estimar fechas de siembra anteriores (Algodón 40 días, Maíz 27 días, Soya 30 días, Sorgo 25 días, Trigo de invierno 22 días), o elige Personalizado para ajustarlo a tu cultivo o región.",
  needSeasons: "Ingresa al menos dos ciclos anteriores con rendimientos cosechados para estimar el rendimiento.",
  info: "Más información",
  needPlanting: "Ingresa una fecha de siembra estimada.",
  badCustomLag: "Ingresa un retraso personalizado de 1 a 120 días.",
  cloud: "Límite de nubosidad", mask: "Se omiten las imágenes que superan este límite. Las nubes y las sombras se excluyen del cálculo.",
  index: "Índice de vegetación", canopy: "Cobertura del dosel", harvested: "Rendimiento cosechado", preset: "Rendimiento predeterminado",
  cottonDefaults: "Parcela solo completa años vacíos para algodón con rendimientos de fibra de referencia. Para otros cultivos, ingresa todos los rendimientos o elige la serie NASS de Texas correspondiente. Los valores ingresados tienen prioridad.",
  typedSource: "Ingresado", requiredSource: "Requerido", refSource: "Referencia", meanSource: "Media",
  requiredYields: "Ingresa el rendimiento del lote para cada ciclo anterior de este cultivo.",
  texas_nass: "Algodón NASS de Texas", texas_nass_sorghum: "Sorgo NASS de Texas", texas_nass_corn: "Maíz NASS de Texas", texas_nass_wheat: "Trigo NASS de Texas",
  reference_field: "Parcela", unit: "Unidad de rendimiento",
  units: { "lbs/acre": "libras por acre (lbs/acre)", "kg/ha": "kilogramos por hectárea (kg/ha)", "@/ha": "arrobas por hectárea (@/ha)", "qq/ha": "quintales de 100 libras por hectárea (qq/ha)", "tm/ha": "toneladas métricas por hectárea (tm/ha)" },
  fewDates: "Hay {count} fechas útiles en {year}. La curva necesita al menos {min}.",
  fewCurves: "Se necesitan curvas de al menos dos ciclos anteriores. Revisa los años y la nubosidad.",
  plantingStage: "Fecha de siembra", seasonStage: "Imágenes del ciclo",
  reading: "Analizando imágenes satelitales…", calculate: "Estimar rendimiento", predicted: "Rendimiento previsto",
  unavailable: "No disponible", average: "Comparación con ciclos anteriores", history: "Rendimiento histórico promedio",
  gap: "El rendimiento previsto está {amount} {direction} del promedio histórico.", similarYield: "El rendimiento previsto es similar al promedio histórico.",
  downloadFailed: "No se pudo guardar el PNG. Inténtalo de nuevo.",
  above: "por encima", below: "por debajo", same: "Aproximadamente igual", versus: "del promedio de la parcela",
  through: "Hasta", days: "días", day: "día", after: "después de la siembra",
  stale: "Los datos cambiaron. Vuelve a estimar el rendimiento para actualizar los resultados.",
  sampleLabel: "Datos de ejemplo", reliability: "Fiabilidad de la predicción",
  limited: "Limitada", moderate: "Moderada", strong: "Alta",
  historyFit: "Ajuste del rendimiento histórico", seasonsUsed: "Ciclos anteriores", targetDates: "Fechas válidas del año objetivo",
  projection: "El modelo proyecta el resto del ciclo a partir de la última imagen válida.",
  latestDay: "Última observación (días después de la siembra)",
  weakHistory: "Los rendimientos históricos ofrecen poco respaldo para esta predicción.",
  sparse: "Hay pocas imágenes del ciclo objetivo o la curva no se ajusta bien a los datos.",
  outsideRange: "El índice del año objetivo está fuera del rango histórico.",
  presets: "La estimación usa el valor predeterminado seleccionado para los rendimientos que faltan.",
  guide: "Esta valoración resume la calidad de los datos. No mide la precisión de la predicción.",
  sample: "Datos de ejemplo. Estos valores no corresponden a esta parcela.",
  noFit: "Se necesitan al menos dos ciclos anteriores con valores medios distintos del índice para estimar el rendimiento.", fitFrom: "Ajuste con", prior: "ciclos anteriores",
  entered: "rendimientos ingresados", outside: "Para los años fuera de", use: "se usa",
  slope: "El rendimiento histórico no aumenta con el índice {index} de la parcela. Ingresa rendimientos reales para mejorar el ajuste.",
  comparison: "Comparación cada 5 días", dap: "DDS", current: "Año objetivo", mean: "Promedio", diff: "Dif. %",
  year: "Año", season: "Ciclo", clearDates: "Fechas válidas", fit: "Ajuste", yield: "Rendimiento",
  axis: "Días después de la siembra", legend: "Promedio (todos los años)", download: "Descargar PNG",
  chart: "Modelo de {index} según los días después de la siembra", fallback: "Fecha de siembra de referencia", estimated: "Fecha de siembra estimada",
  range: "Ingresa un rendimiento entre 0 y", failed: "No se pudo completar la solicitud. Inténtalo de nuevo.",
};

const pt: typeof en = {
  locale: "pt-BR", language: "Idioma", name: "Português", search: "Buscar locais ou coordenadas",
  searching: "Buscando…", goToCoordinates: "Ir para estas coordenadas",
  place: "Local", unnamed: "Local sem nome", zoom: "Zoom", zoomIn: "Ampliar", zoomOut: "Reduzir",
  tools: "Ferramentas do talhão", map: "Mapa", attribution: "Mostrar ou ocultar créditos", style: "Estilo do mapa",
  satellite: "Satélite", cloudless: "Sem nuvens", streets: "Ruas", none: "Nenhum",
  draw: "Desenhar talhão", cancel: "Cancelar desenho", upload: "Carregar área", boundary: "Limite do talhão",
  formats: "GeoJSON, KML, KMZ ou shapefile compactado em ZIP.", file: "Escolher arquivo",
  corners: "Marque os vértices e clique novamente no primeiro para fechar o talhão.",
  field: "Talhão", clear: "Limpar", copyCoordinates: "Copiar coordenadas", copied: "Copiado", estimate: "Estimativa de produtividade",
  developer: "Desenvolvido por",
  tagline: "Estime a produtividade com dados de satélite.",
  disclaimer: "FieldYield é um projeto pessoal e não é afiliado nem endossado pela Texas A&M AgriLife Research.",
  cropScope: "Testado apenas com algodão. O uso em outras culturas é experimental.",
  cropGuide: "O modelo usa safras anteriores. Para outra cultura, selecione apenas os anos em que a cultivou neste talhão e informe todas as produtividades. Confira a data de plantio e a duração do ciclo. Compare a estimativa com uma safra conhecida que ficou fora do ajuste.",
  planting: "Data de plantio estimada", useEnteredDate: "Usar data informada",
  usingEntered: "Usando a data de plantio informada para o ano de referência",
  earlierSatellite: "As safras anteriores continuam estimadas por satélite.",
  enteredHelp: "Usa a data informada apenas no ano de referência. As safras anteriores de calibração continuam com a estimativa de satélite da data de plantio.",
  years: "Anos a incluir", length: "Duração do ciclo (dias)",
  crop: "Cultura", cotton: "Algodão", corn: "Milho", soybean: "Soja", sorghum: "Sorgo", winterWheat: "Trigo de inverno", custom: "Personalizado",
  customLag: "Intervalo personalizado (dias)",
  cropHelp: "Define os dias típicos do plantio até a cultura emergente aparecer pela primeira vez nas imagens de satélite, usados para estimar datas de plantio anteriores (Algodão 40 dias, Milho 27 dias, Soja 30 dias, Sorgo 25 dias, Trigo de inverno 22 dias), ou escolha Personalizado para ajustar à sua cultura ou região.",
  needSeasons: "Insira pelo menos duas safras anteriores com produtividades colhidas para estimar a produtividade.",
  info: "Mais informações",
  needPlanting: "Insira uma data de plantio estimada.",
  badCustomLag: "Insira um intervalo personalizado de 1 a 120 dias.",
  cloud: "Limite de cobertura de nuvens", mask: "Imagens acima deste limite são ignoradas. Nuvens e sombras são excluídas do cálculo.",
  index: "Índice de vegetação", canopy: "Cobertura do dossel", harvested: "Produtividade colhida", preset: "Produtividade padrão",
  cottonDefaults: "Talhão só preenche anos em branco para algodão com produtividades de referência em pluma. Para outras culturas, informe todas as produtividades ou escolha a série NASS do Texas correspondente. Os valores informados têm prioridade.",
  typedSource: "Informado", requiredSource: "Obrigatório", refSource: "Referência", meanSource: "Média",
  requiredYields: "Informe a produtividade do talhão para cada safra anterior desta cultura.",
  texas_nass: "Algodão NASS do Texas", texas_nass_sorghum: "Sorgo NASS do Texas", texas_nass_corn: "Milho NASS do Texas", texas_nass_wheat: "Trigo NASS do Texas",
  reference_field: "Talhão", unit: "Unidade de produtividade",
  units: { "lbs/acre": "libras por acre (lbs/acre)", "kg/ha": "quilogramas por hectare (kg/ha)", "@/ha": "arrobas por hectare (@/ha)", "qq/ha": "quintais de 100 libras por hectare (qq/ha)", "tm/ha": "toneladas métricas por hectare (tm/ha)" },
  fewDates: "Há {count} datas úteis em {year}. A curva precisa de pelo menos {min}.",
  fewCurves: "São necessárias curvas de pelo menos duas safras anteriores. Confira os anos e a cobertura de nuvens.",
  plantingStage: "Data de plantio", seasonStage: "Imagens da safra",
  reading: "Analisando imagens de satélite…", calculate: "Estimar produtividade", predicted: "Produtividade prevista",
  unavailable: "Indisponível", average: "Comparação com safras anteriores", history: "Produtividade média histórica",
  gap: "A produtividade prevista está {amount} {direction} da média histórica.", similarYield: "A produtividade prevista está próxima da média histórica.",
  downloadFailed: "Não foi possível salvar o PNG. Tente novamente.",
  above: "acima", below: "abaixo", same: "Aproximadamente igual", versus: "da média do talhão",
  through: "Até", days: "dias", day: "dia", after: "após o plantio",
  stale: "Os dados mudaram. Refaça a estimativa para atualizar os resultados.",
  sampleLabel: "Dados de exemplo", reliability: "Confiabilidade da previsão",
  limited: "Limitada", moderate: "Moderada", strong: "Alta",
  historyFit: "Ajuste da produtividade histórica", seasonsUsed: "Safras anteriores", targetDates: "Datas válidas no ano de referência",
  projection: "O modelo projeta o restante da safra a partir da última imagem válida.",
  latestDay: "Última observação (dias após o plantio)",
  weakHistory: "Os dados históricos de produtividade oferecem pouco respaldo para esta previsão.",
  sparse: "Há poucas imagens da safra de referência ou a curva não se ajusta bem aos dados.",
  outsideRange: "O índice do ano de referência está fora da faixa histórica.",
  presets: "A estimativa usa o padrão selecionado para as produtividades que faltam.",
  guide: "Esta classificação resume a qualidade dos dados. Não mede a precisão da previsão.",
  sample: "Dados de exemplo. Estes valores não representam este talhão.",
  noFit: "A estimativa requer pelo menos duas safras anteriores com médias diferentes do índice.", fitFrom: "Ajuste com", prior: "safras anteriores",
  entered: "valores informados", outside: "Para os anos fora de", use: "usa-se",
  slope: "A produtividade histórica não aumenta com o índice {index} do talhão. Insira produtividades reais para melhorar o ajuste.",
  comparison: "Comparação a cada 5 dias", dap: "DAP", current: "Ano de referência", mean: "Média", diff: "Dif. %",
  year: "Ano", season: "Safra", clearDates: "Datas válidas", fit: "Ajuste", yield: "Produtividade",
  axis: "Dias após o plantio", legend: "Média (todos os anos)", download: "Baixar PNG",
  chart: "Modelo de {index} por dias após o plantio", fallback: "Data de plantio de referência", estimated: "Data de plantio estimada",
  range: "Insira uma produtividade entre 0 e", failed: "Não foi possível concluir a solicitação. Tente novamente.",
};

export const messages = { EN: en, ES: es, PT: pt };
export type Labels = typeof en;

export function indexName(index: VegetationIndex, t: Labels) {
  return index === "canopeo" ? t.canopy : vegetationIndexLabel(index);
}

export function nassLabel(crop: string, t: Labels) {
  if (crop === "sorghum") return t.texas_nass_sorghum;
  if (crop === "corn") return t.texas_nass_corn;
  if (crop === "winter_wheat") return t.texas_nass_wheat;
  return t.texas_nass;
}

export function fitSummary(comparison: Estimate["yieldComparison"], unit: YieldUnit, t: Labels) {
  if (!comparison) return t.noFit;
  const { defaultSet, enteredCount, defaultCount, seasonCount, usedMean } = comparison;
  const crop = "crop" in comparison && typeof comparison.crop === "string" ? comparison.crop : "cotton";
  const source = defaultSet === "texas_nass" ? nassLabel(crop, t) : t[defaultSet];
  const counts = enteredCount && defaultCount
    ? `${seasonCount} ${t.prior} (${t.entered} × ${enteredCount}, ${source} × ${defaultCount})`
    : `${seasonCount} ${t.prior} (${defaultCount ? source : t.entered})`;
  const line = `${t.fitFrom} ${counts}.`;
  if (!usedMean) return line;
  const texas = defaultSet === "texas_nass";
  const series = texasNassSeries(crop);
  const mean = texas ? series.mean : REFERENCE_FIELD_MEAN_LBS_PER_ACRE;
  return `${line} ${t.outside} ${texas ? series.outside : "2019–2026"} ${t.use} ${formatYield(mean, unit, t.locale)}.`;
}

export function equationText({ b, c }: YieldEquation, index: string, unit: YieldUnit, t: Labels) {
  const coefficient = (value: number) => fromLbsPerAcre(value, unit).toLocaleString(t.locale, { maximumFractionDigits: 3 });
  return `${t.yield} (${unit}) = ${coefficient(b)} × ${t.mean} (${index}) ${c < 0 ? "−" : "+"} ${coefficient(Math.abs(c))}`;
}
