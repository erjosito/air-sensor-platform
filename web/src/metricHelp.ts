import type { TrendMetric } from './trends'

interface MetricExplanation {
  summary: string
  definition: string
  guidance: string
  thresholdSource?: string
  sources: { label: string; url: string }[]
}

export const particleGuidance = {
  relevance: 'Airborne particles can irritate the airways and aggravate asthma. For people with allergies or sensitive airways, trends can help spot particle increases around cooking, cleaning or smoke and compare readings before and after ventilation or filtration. Check outdoor air before opening windows.',
  limitations: 'PM readings do not identify specific allergens such as dust-mite allergens, pollen or mould. Low readings do not establish that a room is safe or allergen-free; allergens on bedding and surfaces may not be reflected in the air measurement.',
  interpretation: 'PM1, PM2.5, PM4 and PM10 are overlapping size groups, not separate quantities to add together. Only PM2.5 has an alert threshold configured here; other PM values are informational and do not determine overall room status. This dashboard is not medical advice or a diagnostic tool; follow your clinician’s guidance for symptoms.',
  sources: [
    { label: 'EPA: particles and respiratory health', url: 'https://www.epa.gov/pm-pollution/health-and-environmental-effects-particulate-matter-pm' },
    { label: 'AAFA: dust-mite allergens and asthma', url: 'https://aafa.org/allergies/types-of-allergies/insect-allergy/dust-mite-allergy/' },
  ],
}

export const metricHelp: Record<TrendMetric, MetricExplanation> = {
  co2_ppm: {
    summary: 'CO₂ (carbon dioxide) builds up from breathing in occupied rooms. Rising levels are a useful cue that more ventilation may be needed, but low CO₂ does not mean every other pollutant is low.',
    definition: 'CO₂ is carbon dioxide. ppm means parts per million: 1000 ppm is 0.1% of the air by volume. The reported value is the concentration, not an amount above outdoor air.',
    guidance: 'The default 1000 ppm alert threshold is a ventilation cue, consistent with German indoor-air guidance. It is not a calibration offset or a universal safety boundary. Changing it does not change sensor readings.',
    thresholdSource: 'https://www.umweltbundesamt.de/system/files/medien/pdfs/kohlendioxid_2008.pdf',
    sources: [{ label: 'UBA indoor CO₂ guidance (PDF)', url: 'https://www.umweltbundesamt.de/system/files/medien/pdfs/kohlendioxid_2008.pdf' }],
  },
  pm1_0_ug_m3: {
    summary: 'PM1 tracks the mass of very small airborne particles, generally up to 1 micrometre across. It can help reveal fine-particle events such as smoke; it is not a dust-mite or allergy measurement.',
    definition: 'PM1 is the sensor’s estimated mass concentration of particles generally 1 micrometre across or smaller, in micrograms per cubic metre (µg/m³). It is included within the larger PM size groups.',
    guidance: 'No PM1 alert threshold is assigned in this dashboard. Follow changes alongside PM2.5 and PM10, without adding the values or treating a low value as proof of clean or allergen-free air.',
    sources: [{ label: 'EPA: particulate matter explained', url: 'https://www.epa.gov/pm-pollution/particulate-matter-pm-basics' }],
  },
  pm2_5_ug_m3: {
    summary: 'PM2.5 measures fine airborne particles, which can come from cooking, smoke and outdoor pollution. These particles can reach deep into the lungs and aggravate asthma or sensitive airways; the measurement does not identify allergens or establish safety.',
    definition: 'PM2.5 means fine particulate matter: airborne particles and droplets generally 2.5 micrometres across or smaller. µg/m³ means micrograms of particles per cubic metre of air.',
    guidance: 'WHO 2021 guidelines give 15 µg/m³ for the 24-hour average (99th percentile, allowing about 3–4 exceedance days per year) and 5 µg/m³ for the annual average. The dashboard uses 15 µg/m³ as a configurable instantaneous alert cue, not as proof of guideline compliance or a safe/unsafe boundary. Cooking, smoke and outdoor particles can contribute.',
    thresholdSource: 'https://www.who.int/news-room/questions-and-answers/item/who-global-air-quality-guidelines',
    sources: [
      { label: 'EPA: particulate matter explained', url: 'https://www.epa.gov/pm-pollution/particulate-matter-pm-basics' },
      { label: 'WHO 2021 air-quality guidelines', url: 'https://www.who.int/news-room/questions-and-answers/item/who-global-air-quality-guidelines' },
    ],
  },
  pm4_0_ug_m3: {
    summary: 'PM4 tracks particles generally up to 4 micrometres across, including the finer PM1 and PM2.5 groups. These inhalable particles are relevant to sensitive airways, but the reading cannot distinguish irritating dust from specific allergens.',
    definition: 'PM4 is the sensor’s estimated mass concentration of particles generally 4 micrometres across or smaller, in µg/m³. It overlaps PM1, PM2.5 and PM10; it is not just particles between 2.5 and 4 micrometres.',
    guidance: 'No PM4 alert threshold is assigned in this dashboard. Use trends as an environmental cue, not an allergy test, diagnosis or safe/unsafe boundary.',
    sources: [{ label: 'EPA: particulate matter explained', url: 'https://www.epa.gov/pm-pollution/particulate-matter-pm-basics' }],
  },
  pm10_0_ug_m3: {
    summary: 'PM10 tracks inhalable particles generally up to 10 micrometres across, including fine particles and some larger dust. It helps show airborne dust changes relevant to sensitive airways, but is not a count of dust mites, pollen or allergens.',
    definition: 'PM10 is the sensor’s estimated mass concentration of particles generally 10 micrometres across or smaller, in µg/m³. It includes the finer PM groups; the values must not be added together.',
    guidance: 'No PM10 alert threshold is configured here. PM10 does not measure all household dust: larger particles and settled allergens may be missed, and low readings do not establish safety. General air-quality guidelines are not individual allergy limits.',
    sources: [
      { label: 'EPA: particulate matter explained', url: 'https://www.epa.gov/pm-pollution/particulate-matter-pm-basics' },
      ...particleGuidance.sources,
    ],
  },
  temperature_c: {
    summary: 'Temperature tells you how warm or cool the room is. It affects comfort and relative humidity, so reading both together helps when adjusting heating or ventilation.',
    definition: 'Air temperature is measured in degrees Celsius (°C). Comfortable temperatures depend on the room, season, activity and individual needs.',
    guidance: 'This app assigns no recommended temperature minimum or maximum. You can enable a personal comfort range in Settings; the initial 18–26 °C values are a configurable preference, not medical or safety limits.',
    sources: [{ label: 'EPA: indoor-air quality and comfort factors', url: 'https://www.epa.gov/indoor-air-quality-iaq/introduction-indoor-air-quality' }],
  },
  relative_humidity_pct: {
    summary: 'Relative humidity describes how moist the air is at its current temperature. Persistent excess moisture encourages condensation and mould, while very dry air can feel uncomfortable.',
    definition: 'Relative humidity (RH) is the amount of water vapour in air compared with what the air can hold at that temperature, expressed as a percentage. A change from 60% to 65% is 5 percentage points.',
    guidance: 'For homes in Germany, including Munich, UBA and Verbraucherzentrale guidance supports a general target of 40–60% RH. In winter, persistent levels above 50% can increase mould risk; UBA advises keeping older homes below 50%. Consider a tighter 40–50% winter target in Settings, especially with cold exterior walls or poor insulation. This is a practical configurable target, not a Munich-specific legal limit or a mould-risk guarantee: even 40–50% room humidity can be too high at cold surfaces. Brief spikes differ from persistent dampness. Defaults do not switch automatically by season or overwrite saved settings.',
    thresholdSource: 'https://verbraucherzentrale-energieberatung.de/sanieren-bauen/schimmel-feuchte/lueften/',
    sources: [
      { label: 'Verbraucherzentrale: humidity and ventilation', url: 'https://verbraucherzentrale-energieberatung.de/sanieren-bauen/schimmel-feuchte/lueften/' },
      { label: 'Verbraucherzentrale: winter humidity and cold surfaces', url: 'https://www.verbraucherzentrale.de/wissen/energie/strom-sparen/heizen-und-lueften-so-gehts-richtig-10426' },
      { label: 'UBA: ventilation and 40–60% humidity', url: 'https://www.umweltbundesamt.de/themen/gesundheit/umwelteinfluesse-auf-den-menschen/schimmel/wie-luefte-ich-richtig-tipps-tricks-zur' },
      { label: 'UBA: winter humidity in older homes', url: 'https://www.umweltbundesamt.de/umwelttipps-fuer-den-alltag/richtig-heizen-spart-geld-schuetzt-die-umwelt' },
    ],
  },
  voc_index: {
    summary: 'The VOC index tracks relative changes in volatile organic compounds, which can come from cleaning products, paint and fragrances. It helps spot changes worth investigating, but does not identify individual chemicals or prove that air is safe.',
    definition: 'VOC stands for volatile organic compounds, gases released by many materials and activities. This channel is Sensirion’s dimensionless relative VOC index, not a concentration in ppm or µg/m³; its value has no unit suffix.',
    guidance: 'The index helps show changes in the sensor’s environment; it does not identify individual compounds or establish whether air is safe. No residential health threshold is assigned to this index in the dashboard.',
    sources: [{ label: 'Sensirion: VOC index explained (PDF)', url: 'https://sensirion.com/media/documents/02232963/6294E043/Info_Note_VOC_Index.pdf' }],
  },
  nox_index: {
    summary: 'The NOx index tracks relative changes in oxidizing gases, including nitrogen oxides. Combustion sources such as gas cooking and traffic can contribute; changes are a cue to investigate sources and ventilation, not a direct measure of gas concentration.',
    definition: 'NOx stands for nitrogen oxides. This channel is Sensirion’s dimensionless relative NOx index for oxidizing gases, not an absolute nitrogen dioxide (NO₂) concentration; its value has no unit suffix.',
    guidance: 'Use it to observe changes, not to compare directly with NO₂ limits expressed in µg/m³ or ppb. No residential health threshold is assigned to this index in the dashboard.',
    sources: [{ label: 'Sensirion: NOx index explained (PDF)', url: 'https://sensirion.com/media/documents/9F289B95/6294DFFC/Info_Note_NOx_Index.pdf' }],
  },
}
