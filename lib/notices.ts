import { messages, type Language } from "./i18n";
import { DEFAULT_YIELD_UNIT, YIELD_RANGE_ERROR, type YieldUnit } from "./yield-units";

// Keep the existing English API contract. Translate at render time so visible notices
// also change language when the user switches during a request.
const notices: Record<string, [string, string]> = {
  "Enter a field yield for every earlier season of this crop.": ["Ingresa el rendimiento del lote para cada ciclo anterior de este cultivo.", "Informe a produtividade do talhão para cada safra anterior desta cultura."],
  "Use only years up to the planting year.": ["Incluye solo años hasta el año de siembra.", "Inclua apenas anos até o ano de plantio."],
  "Satellite imagery took too long. Try fewer seasons or retry later.": ["Las imágenes tardaron demasiado. Prueba con menos ciclos o inténtalo más tarde.", "As imagens demoraram demais. Tente com menos safras ou tente novamente mais tarde."],
  "Satellite data could not be read. Please try again later.": ["No se pudieron leer los datos satelitales. Inténtalo más tarde.", "Não foi possível ler os dados de satélite. Tente novamente mais tarde."],
  "Service temporarily unavailable. Please try again.": ["Servicio temporalmente no disponible. Inténtalo de nuevo.", "Serviço temporariamente indisponível. Tente novamente."],
  "Refresh FieldYield and try again.": ["Recarga FieldYield e inténtalo de nuevo.", "Recarregue o FieldYield e tente novamente."],
  "Open FieldYield directly in your browser.": ["Abre FieldYield directamente en tu navegador.", "Abra o FieldYield diretamente no navegador."],
  "Cloud cover must be between 0% and 100%.": ["La cobertura nubosa debe estar entre el 0% y el 100%.", "A cobertura de nuvens deve estar entre 0% e 100%."],
  "The estimate could not be completed.": ["No se pudo completar la estimación.", "Não foi possível concluir a estimativa."],
  "The file could not be used.": ["No se pudo usar el archivo.", "Não foi possível usar o arquivo."],
  "No curve for this season.": ["No hay curva para este ciclo.", "Não há curva para esta safra."],
  "No earlier season.": ["No hay ciclos anteriores.", "Não há safras anteriores."],
  "No earlier curve.": ["No hay curvas anteriores.", "Não há curvas anteriores."],
  "Planting date is still ahead.": ["La fecha de siembra aún no ha llegado.", "A data de plantio ainda não chegou."],
  "The index is too low for a reliable percentage comparison.": [
    "El índice es demasiado bajo para calcular una diferencia porcentual fiable.",
    "O índice é muito baixo para calcular uma diferença percentual confiável.",
  ],
  "No clear days to compare.": ["No hay días despejados para comparar.", "Não há dias sem nuvens para comparar."],
  "Draw the field on the map first.": ["Primero dibuja la parcela en el mapa.", "Primeiro desenhe o talhão no mapa."],
  "Draw a field on the map first.": ["Primero dibuja la parcela en el mapa.", "Primeiro desenhe o talhão no mapa."],
  "Draw a field outline on the map.": ["Dibuja el límite de la parcela.", "Desenhe o limite do talhão."],
  "Enter years like 2020, 2022, 2024.": ["Ingresa años como 2020, 2022, 2024.", "Insira anos como 2020, 2022, 2024."],
  "List at most 12 years.": ["Ingresa un máximo de 12 años.", "Insira no máximo 12 anos."],
  "Enter a planting date.": ["Ingresa una fecha de siembra.", "Insira uma data de plantio."],
  "Enter an as-of date, or leave it blank.": ["Ingresa una fecha de corte, o déjala en blanco.", "Insira uma data de corte, ou deixe em branco."],
  "The as-of date must be on or after the planting date.": ["La fecha de corte debe ser igual o posterior a la siembra.", "A data de corte deve ser igual ou posterior ao plantio."],
  "Choose a planting year from 2017 onward.": ["Elige un año de siembra a partir de 2017.", "Escolha um ano de plantio a partir de 2017."],
  "Season length must be between 30 and 300 days.": ["El ciclo debe durar entre 30 y 300 días.", "O ciclo deve durar entre 30 e 300 dias."],
  "Choose cotton, corn, soybean, sorghum, winter wheat, or custom.": ["Elige algodón, maíz, soya, sorgo, trigo de invierno o personalizado.", "Escolha algodão, milho, soja, sorgo, trigo de inverno ou personalizado."],
  "Custom lag must be a whole number from 1 to 120 days.": ["El retraso personalizado debe ser un número entero de 1 a 120 días.", "O intervalo personalizado deve ser um número inteiro de 1 a 120 dias."],
  "Too many estimates. Wait a moment and try again.": ["Demasiadas estimaciones. Espera un momento y vuelve a intentarlo.", "Muitas estimativas. Aguarde e tente novamente."],
  "The estimate did not finish.": ["La estimación no se completó.", "A estimativa não foi concluída."],
  "The estimate did not finish. Check the connection and try again.": ["La estimación falló. Revisa la conexión e inténtalo de nuevo.", "A estimativa falhou. Verifique a conexão e tente novamente."],
  "No matching places.": ["No se encontraron lugares.", "Nenhum local encontrado."],
  "Too many place searches. Wait a moment and try again.": ["Demasiadas búsquedas. Espera un momento.", "Muitas buscas. Aguarde um momento."],
  "Place search is unavailable. Enter latitude and longitude instead.": ["Búsqueda no disponible. Ingresa la latitud y la longitud.", "Busca indisponível. Insira a latitude e a longitude."],
  "Those coordinates are not numbers.": ["Las coordenadas deben ser números.", "As coordenadas devem ser números."],
  "Put latitude first, then longitude. Latitude must be between -90 and 90 degrees.": ["Primero la latitud (entre −90° y 90°) y después la longitud.", "Primeiro a latitude (entre −90° e 90°) e depois a longitude."],
  "Latitude must be between -90 and 90 degrees, and longitude between -180 and 180 degrees.": ["La latitud debe estar entre −90° y 90° y la longitud entre −180° y 180°.", "A latitude deve estar entre −90° e 90° e a longitude entre −180° e 180°."],
  "The field outline has too many corners.": ["La parcela tiene demasiados vértices.", "O talhão tem vértices demais."],
  "The field outline has a bad corner.": ["La parcela tiene un vértice no válido.", "O talhão tem um vértice inválido."],
  "The field outline has a corner outside the map.": ["Hay un vértice fuera del mapa.", "Há um vértice fora do mapa."],
  "A field needs at least 3 corners.": ["Se necesitan al menos 3 vértices.", "São necessários pelo menos 3 vértices."],
  "That outline is too small to be a field.": ["La parcela es demasiado pequeña.", "O talhão é pequeno demais."],
  "Draw one field, not a whole county. Keep the outline under about 5,000 acres.": ["Dibuja una sola parcela de menos de 2000 hectáreas.", "Desenhe um único talhão com menos de 2.000 hectares."],
  "The file is empty.": ["El archivo está vacío.", "O arquivo está vazio."],
  "Files need to be 20 MB or smaller.": ["El archivo no debe superar los 20 MB.", "O arquivo deve ter no máximo 20 MB."],
  "Use a GeoJSON, KML, KMZ, or zipped shapefile.": ["Usa GeoJSON, KML, KMZ o shapefile en ZIP.", "Use GeoJSON, KML, KMZ ou shapefile em ZIP."],
  "This GeoJSON file could not be read.": ["No se pudo leer el GeoJSON.", "Não foi possível ler o GeoJSON."],
  "This KML file could not be read.": ["No se pudo leer el KML.", "Não foi possível ler o KML."],
  "No polygon was found. Points and lines cannot define a field.": ["Sin polígonos. Los puntos y líneas no definen una parcela.", "Sem polígonos. Pontos e linhas não definem um talhão."],
  "No polygon was found in this file.": ["No hay polígonos en el archivo.", "Não há polígonos no arquivo."],
  "The field outline could not be used.": ["No se pudo usar el límite de la parcela.", "Não foi possível usar o limite do talhão."],
  "Only the largest polygon was used as the field.": ["Solo se usó el polígono más grande.", "Apenas o maior polígono foi usado."],
  "Points and lines in the file were ignored.": ["Se ignoraron los puntos y las líneas.", "Os pontos e as linhas foram ignorados."],
  "This archive could not be opened. Shapefiles need to be a zip of the component files.": ["No se pudo abrir el archivo. Comprime los componentes del shapefile en ZIP.", "Não foi possível abrir o arquivo. Compacte os componentes do shapefile em ZIP."],
  "The shapefile could not be read. Export it as WGS84 (EPSG:4326) and zip the component files.": ["Exporta el shapefile en WGS84 (EPSG:4326) y comprímelo en ZIP.", "Exporte o shapefile em WGS84 (EPSG:4326) e compacte em ZIP."],
  "The KML inside the archive could not be read.": ["No se pudo leer el KML comprimido.", "Não foi possível ler o KML compactado."],
  "This KMZ archive does not contain a KML file.": ["El KMZ no contiene ningún KML.", "O KMZ não contém um KML."],
  "This zip does not contain a shapefile or KML. Include the .shp, .dbf, and .shx files.": ["Falta un shapefile o KML. Incluye .shp, .dbf y .shx.", "Falta um shapefile ou KML. Inclua .shp, .dbf e .shx."],
  "Copernicus scenes were found, but the field pixels could not be read.": ["No se pudieron leer los píxeles de la parcela en las imágenes de Copernicus.", "Não foi possível ler os pixels do talhão nas imagens do Copernicus."],
  "Choose a valid yield source.": ["Elige una fuente de rendimiento válida.", "Escolha uma fonte de produtividade válida."],
  "Texas averages require a matching crop.": ["Los promedios de Texas requieren un cultivo compatible.", "As médias do Texas exigem uma cultura compatível."],
};

export { YIELD_RANGE_ERROR };

export function notice(text: string | null, lang: Language, unit: YieldUnit = DEFAULT_YIELD_UNIT) {
  if (!text) return "";
  const t = messages[lang];
  if (text === YIELD_RANGE_ERROR) return t.range.replace("{unit}", unit);
  if (lang === "EN") return text;
  const endYear = text.match(/^Use years from 2015 through (\d{4})\./)?.[1];
  if (endYear) return lang === "ES" ? `Usa años entre 2015 y ${endYear}.` : `Use anos entre 2015 e ${endYear}.`;
  if (text.startsWith("The shapefile zip is missing")) return lang === "ES"
    ? "Incluye .shp, .dbf, .shx y .prj en el ZIP." : "Inclua .shp, .dbf, .shx e .prj no ZIP.";
  const pixelPrefix = "Copernicus scenes were found, but the field pixels could not be read.";
  if (text === pixelPrefix || text.startsWith(`${pixelPrefix} `)) {
    const base = notices[pixelPrefix][lang === "ES" ? 0 : 1];
    return `${base}${text.slice(pixelPrefix.length)}`;
  }
  if (text.startsWith("Copernicus rejected the read-only S3 keys.")) {
    const keys = lang === "ES" ? "Verifica las claves de acceso a Copernicus." : "Verifique as chaves de acesso ao Copernicus.";
    const marker = "App Secrets.";
    const at = text.indexOf(marker);
    const detail = at >= 0 ? text.slice(at + marker.length).trim() : "";
    return detail ? `${keys} ${detail}` : keys;
  }
  return text.split(/ (?=Points and lines in the file)/).map(part => notices[part]?.[lang === "ES" ? 0 : 1] ?? t.failed).join(" ");
}
