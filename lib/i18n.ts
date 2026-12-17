import { vegetationIndexLabel, type VegetationIndex } from "./vegetation";
import { DRISCOLL_FIELD_MEAN_LBS_PER_ACRE, TEXAS_NASS_MEAN_LBS_PER_ACRE, type Estimate, type YieldEquation } from "./yield";
import { formatYield, fromLbsPerAcre, type YieldUnit } from "./yield-units";

export const LANGUAGES = ["EN", "ES", "PT"] as const;
export type Language = typeof LANGUAGES[number];

const en = {
  locale: "en-US", language: "Language", name: "English", search: "Search places or coordinates",
  shortSearch: "Place or lat, lon", place: "Place", unnamed: "Unnamed place", zoom: "Zoom", zoomIn: "Zoom in", zoomOut: "Zoom out",
  tools: "Field tools", map: "Map", attribution: "Toggle attribution", style: "Map style",
  satellite: "Satellite", cloudless: "Cloudless", streets: "Streets", none: "None",
  draw: "Draw a field", cancel: "Cancel drawing", upload: "Upload an area", boundary: "Boundary",
  formats: "GeoJSON, KML, KMZ, or zipped shapefile.", file: "Choose file",
  corners: "Click the corners, then the first corner again to close the field.",
  field: "Field", clear: "Clear", estimate: "Yield estimate", lint: "Lint yield",
  credit: "Estimate only. Method by Dr. Juan A. Landivar.",
  planting: "Planting date (optional)", years: "Years", length: "Season length (days)",
  cloud: "Cloud cover", mask: "Cloudy pixels are masked. Dates above this cloud and shadow limit are skipped.",
  index: "Vegetation index", canopy: "Canopy Cover", harvested: "Harvested yield", preset: "Harvested yield default",
  texas_nass: "Texas NASS", driscoll_field: "Field", unit: "Yield unit",
  units: { "lbs/acre": "lbs/acre", "kg/ha": "kg/ha", "@/ha": "Arrobas/ha", "qq/ha": "Quintales/ha" },
  reading: "Reading satellite dates…", calculate: "Estimate lint yield", predicted: "Predicted lint yield",
  unavailable: "Not available", average: "Field average", history: "Historical average",
  above: "above", below: "below", same: "About the same", versus: "the field average",
  through: "Through", days: "days", day: "day", after: "after planting",
  sample: "Sample data. These values do not represent this field.",
  noFit: "The yield equation could not be fit yet.", fitFrom: "Fit from", prior: "earlier seasons",
  entered: "entered", defaults: "defaults", outside: "Years outside", use: "use",
  slope: "Historical yields do not increase with this field’s {index}. Enter actual field yields for a better fit.",
  comparison: "5-day comparison", dap: "DAP", current: "This year", mean: "Mean", diff: "% diff",
  year: "Year", season: "Season", clearDates: "Clear dates", fit: "Fit", yield: "Yield",
  axis: "Days after planting", legend: "Mean (all years)", download: "Download PNG",
  chart: "Modeled {index} by days after planting", fallback: "Fallback planting date", estimated: "Estimated planting date",
  range: "Enter a yield between 0 and", failed: "Unable to complete the request. Please try again.",
};

const es: typeof en = {
  locale: "es-ES", language: "Idioma", name: "Español", search: "Buscar lugares o coordenadas",
  shortSearch: "Lugar o lat, lon", place: "Lugar", unnamed: "Lugar sin nombre", zoom: "Zoom", zoomIn: "Acercar", zoomOut: "Alejar",
  tools: "Herramientas de parcela", map: "Mapa", attribution: "Ver u ocultar créditos", style: "Estilo de mapa",
  satellite: "Satélite", cloudless: "Sin nubes", streets: "Calles", none: "Ninguno",
  draw: "Dibujar parcela", cancel: "Cancelar dibujo", upload: "Cargar un área", boundary: "Límite de la parcela",
  formats: "GeoJSON, KML, KMZ o shapefile comprimido en ZIP.", file: "Elegir archivo",
  corners: "Marca las esquinas y vuelve a pulsar la primera para cerrar la parcela.",
  field: "Parcela", clear: "Borrar", estimate: "Estimación del rendimiento", lint: "Rendimiento de fibra de algodón",
  credit: "Solo una estimación. Método del Dr. Juan A. Landivar.",
  planting: "Fecha de siembra (opcional)", years: "Años", length: "Duración del ciclo (días)",
  cloud: "Cobertura nubosa", mask: "Se enmascaran los píxeles con nubes. Se omiten las fechas que superan este límite de nubes y sombras.",
  index: "Índice de vegetación", canopy: "Cobertura del dosel", harvested: "Rendimiento cosechado", preset: "Rendimiento predeterminado",
  texas_nass: "NASS de Texas", driscoll_field: "Parcela", unit: "Unidad de rendimiento",
  units: { "lbs/acre": "Libras por acre (lbs/acre)", "kg/ha": "Kilogramos por hectárea (kg/ha)", "@/ha": "Arrobas por hectárea (@/ha)", "qq/ha": "Quintales por hectárea (qq/ha)" },
  reading: "Leyendo fechas de imágenes satelitales…", calculate: "Estimar rendimiento de fibra", predicted: "Rendimiento previsto de fibra",
  unavailable: "No disponible", average: "Promedio de la parcela", history: "Promedio histórico",
  above: "por encima", below: "por debajo", same: "Aproximadamente igual", versus: "del promedio de la parcela",
  through: "Hasta", days: "días", day: "día", after: "después de la siembra",
  sample: "Datos de ejemplo. Estos valores no corresponden a esta parcela.",
  noFit: "Aún no se pudo ajustar la ecuación de rendimiento.", fitFrom: "Ajuste con", prior: "ciclos anteriores",
  entered: "datos ingresados", defaults: "valores predeterminados", outside: "Para los años fuera de", use: "se usa",
  slope: "El rendimiento histórico no aumenta con el índice {index} de la parcela. Ingresa rendimientos reales para mejorar el ajuste.",
  comparison: "Comparación cada 5 días", dap: "DDS", current: "Este año", mean: "Promedio", diff: "Dif. %",
  year: "Año", season: "Ciclo", clearDates: "Fechas despejadas", fit: "Ajuste", yield: "Rendimiento",
  axis: "Días después de la siembra", legend: "Promedio (todos los años)", download: "Descargar PNG",
  chart: "{index} modelado según los días después de la siembra", fallback: "Fecha de siembra de referencia", estimated: "Fecha de siembra estimada",
  range: "Ingresa un rendimiento entre 0 y", failed: "No se pudo completar la solicitud. Inténtalo de nuevo.",
};

const pt: typeof en = {
  locale: "pt-BR", language: "Idioma", name: "Português", search: "Buscar locais ou coordenadas",
  shortSearch: "Local ou lat, lon", place: "Local", unnamed: "Local sem nome", zoom: "Zoom", zoomIn: "Ampliar", zoomOut: "Reduzir",
  tools: "Ferramentas do talhão", map: "Mapa", attribution: "Mostrar ou ocultar créditos", style: "Estilo do mapa",
  satellite: "Satélite", cloudless: "Sem nuvens", streets: "Ruas", none: "Nenhum",
  draw: "Desenhar talhão", cancel: "Cancelar desenho", upload: "Carregar área", boundary: "Limite do talhão",
  formats: "GeoJSON, KML, KMZ ou shapefile compactado em ZIP.", file: "Escolher arquivo",
  corners: "Marque os vértices e clique novamente no primeiro para fechar o talhão.",
  field: "Talhão", clear: "Limpar", estimate: "Estimativa de produtividade", lint: "Produtividade de algodão em pluma",
  credit: "Apenas uma estimativa. Método do Dr. Juan A. Landivar.",
  planting: "Data de plantio (opcional)", years: "Anos", length: "Duração do ciclo (dias)",
  cloud: "Cobertura de nuvens", mask: "Os pixels com nuvens são mascarados. Datas acima deste limite de nuvens e sombras são ignoradas.",
  index: "Índice de vegetação", canopy: "Cobertura do dossel", harvested: "Produtividade colhida", preset: "Produtividade padrão",
  texas_nass: "NASS do Texas", driscoll_field: "Talhão", unit: "Unidade de produtividade",
  units: { "lbs/acre": "Libras por acre (lbs/acre)", "kg/ha": "Quilogramas por hectare (kg/ha)", "@/ha": "Arrobas por hectare (@/ha)", "qq/ha": "Quintais por hectare (qq/ha)" },
  reading: "Lendo datas das imagens de satélite…", calculate: "Estimar produtividade de pluma", predicted: "Produtividade prevista de pluma",
  unavailable: "Indisponível", average: "Média do talhão", history: "Média histórica",
  above: "acima", below: "abaixo", same: "Aproximadamente igual", versus: "da média do talhão",
  through: "Até", days: "dias", day: "dia", after: "após o plantio",
  sample: "Dados de exemplo. Estes valores não representam este talhão.",
  noFit: "Ainda não foi possível ajustar a equação de produtividade.", fitFrom: "Ajuste com", prior: "safras anteriores",
  entered: "dados inseridos", defaults: "valores padrão", outside: "Para os anos fora de", use: "usa-se",
  slope: "A produtividade histórica não aumenta com o índice {index} do talhão. Insira produtividades reais para melhorar o ajuste.",
  comparison: "Comparação a cada 5 dias", dap: "DAP", current: "Este ano", mean: "Média", diff: "Dif. %",
  year: "Ano", season: "Safra", clearDates: "Datas sem nuvens", fit: "Ajuste", yield: "Produtividade",
  axis: "Dias após o plantio", legend: "Média (todos os anos)", download: "Baixar PNG",
  chart: "{index} modelado por dias após o plantio", fallback: "Data de plantio de referência", estimated: "Data de plantio estimada",
  range: "Insira uma produtividade entre 0 e", failed: "Não foi possível concluir a solicitação. Tente novamente.",
};

export const messages = { EN: en, ES: es, PT: pt };
export type Labels = typeof en;

export function indexName(index: VegetationIndex, t: Labels) {
  return index === "canopeo" ? t.canopy : vegetationIndexLabel(index);
}

export function fitSummary(comparison: Estimate["yieldComparison"], unit: YieldUnit, t: Labels) {
  if (!comparison) return t.noFit;
  const { defaultSet, enteredCount, defaultCount, seasonCount, usedMean } = comparison;
  const source = t.locale === en.locale ? `${t[defaultSet]} ${t.defaults}` : `${t.defaults} · ${t[defaultSet]}`;
  const counts = enteredCount && defaultCount
    ? `${seasonCount} ${t.prior} (${t.entered} · ${enteredCount}, ${source} · ${defaultCount})`
    : `${seasonCount} ${t.prior} (${defaultCount ? source : t.entered})`;
  const line = `${t.fitFrom} ${counts}.`;
  if (!usedMean) return line;
  const texas = defaultSet === "texas_nass";
  const mean = texas ? TEXAS_NASS_MEAN_LBS_PER_ACRE : DRISCOLL_FIELD_MEAN_LBS_PER_ACRE;
  return `${line} ${t.outside} ${texas ? "2015–2025" : "2019–2026"} ${t.use} ${formatYield(mean, unit, t.locale)}.`;
}

export function equationText({ b, c }: YieldEquation, index: string, unit: YieldUnit, t: Labels) {
  const coefficient = (value: number) => fromLbsPerAcre(value, unit).toLocaleString(t.locale, { maximumFractionDigits: 3 });
  return `${t.yield} (${unit}) = ${coefficient(b)} × ${t.mean} (${index}) ${c < 0 ? "−" : "+"} ${coefficient(Math.abs(c))}`;
}
