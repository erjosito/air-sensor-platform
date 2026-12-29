# Airspace dashboard

A mobile-first React dashboard for four configured devices, `airq-sensor-00` through `airq-sensor-03`. Devices without readings appear as no data. Custom room names and dashboard thresholds are stored in the current browser and are not shared across devices.

The public dashboard bundle uses a generic map. Deployments can configure a private, not-to-scale floor plan and default room names with `DASHBOARD_LAYOUT_JSON` in the Function App; the dashboard fetches it only after sign-in. A shared **Map & room card metric** selector switches between CO₂, PM1, PM2.5, PM4, PM10, temperature, humidity, VOC and NOx. Map values and colors reflect only that chosen metric: green means within its configured reference, amber means its upper threshold was reached or its range was exceeded, and gray means stale or unavailable readings. Metrics without a configured reference use a neutral blue-gray rather than implying normal air. Unmonitored rooms have no inferred readings.

Room cards highlight the selected metric, add compact CO₂/PM2.5/temperature/humidity readings without duplicating the highlighted metric, and retain an explicitly labeled **overall** room status across enabled references. Consequently, a map can show normal PM2.5 while a room card still warns about elevated CO₂. Missing metrics are not assumed to be normal. These are configurable status cues, not an air quality index.

The additional **All** option lists all nine measurements with units in every monitored map room and room card. It uses a taller map layout and a keyboard-focusable horizontal scroll area on narrow screens so labels remain readable, rather than shrinking nine values into a tiny cell. Room colors in this mode reflect only enabled alerts across available metrics; they do not establish safety. Missing readings remain dashes, stale values are not presented as current, and unmonitored spaces stay gray. Single-metric layouts and the default CO₂ selection are unchanged.

In **All**, each reading's label and value are green within configured thresholds, amber at or slightly outside them, and red well outside. The red display boundary is configured by `farOutsideFraction` in `src/alerts.ts` (default 0.25): at least 25% above a scalar threshold, or at least 25% of a target range's width beyond either end. With 40–60% humidity this is at or below 35% or at or above 65%; temperatures use the range width, never a percentage of Celsius. Range endpoints remain green; scalar alert-threshold equality is amber, matching existing alerts. Unconfigured, stale and missing measurements remain neutral. These are visual priorities, not medical severity levels, and do not change alert rules. A **Reading colors** disclosure, row tooltips and accessible text explain the colors.

Every snapshot row links to its corresponding trend heading, including empty charts. Native fragment links support keyboard navigation and put focus on the destination. VOC and NOx indices are dimensionless: values appear without an `index` unit suffix everywhere, and their reading-table headings omit empty unit parentheses.

Selecting a room updates a nine-metric **snapshot first**, followed by **all nine trend charts stacked vertically**, without a chart metric selector. A single time-range control applies to every chart (6 hours, 24 hours, or 7 days). Each chart keeps its own units, configured reference bands, latest-in-range timestamp, and accessible readings table; absent metrics remain visibly empty. The overview metric selector does not hide any trend charts.

The interface calls scalar alert levels **thresholds** and desired intervals **target ranges**, not calibration references. Every chart has an always-visible plain-language explanation of what its metric measures and why it matters; the overview shows the same explanation for its selected metric. **About [metric]** disclosures beside each chart and the overview selector work with taps and keyboard activation rather than hover-only tooltips. They explain abbreviations and units and link to EPA/WHO, German indoor-air guidance and Sensirion documentation. PM2.5 help distinguishes the WHO 24-hour and annual guidelines from this dashboard's instantaneous alert threshold; VOC/NOx help explains relative indices rather than inventing concentration limits. Temperature help distinguishes an optional personal comfort range from recommended health limits. Source text and URLs are maintained in `src/metricHelp.ts`.

The particle channels use the PM1, PM2.5, PM4 and PM10 telemetry fields already in the schema. Each has a snapshot, trend and overview option; unavailable fields remain empty, not inferred from another size. The size groups overlap and must not be added together. Only PM2.5 has a configured alert threshold; PM1/PM4/PM10 are informational and use neutral map coloring, without affecting overall room status. Fresh readings containing only unassessed channels count as current but show overall **not assessed**, not normal or no data. No allergy-specific thresholds are invented. The demo retains its existing simulated fields, so its additional PM channels remain empty.

A **Particles, allergies & sensitive airways** disclosure is collapsed by default and opens by tap or keyboard. It explains respiratory relevance, conditional ventilation/filtration comparisons, and the limits of these measurements. It links to EPA respiratory-health information and AAFA dust-mite guidance. PM mass cannot identify specific allergens, assess settled allergens, diagnose illness or establish that a room is safe; this is environmental information, not medical advice.

The defaults were reviewed for a home in Munich, Germany: humidity remains 40–60% RH, consistent with [UBA](https://www.umweltbundesamt.de/themen/gesundheit/umwelteinfluesse-auf-den-menschen/schimmel/wie-luefte-ich-richtig-tipps-tricks-zur) and Verbraucherzentrale guidance, rather than substituting a US range. The humidity help and Settings explain the [winter concern above 50%](https://www.verbraucherzentrale.de/wissen/energie/strom-sparen/heizen-und-lueften-so-gehts-richtig-10426) and [UBA's below-50% advice for older homes](https://www.umweltbundesamt.de/umwelttipps-fuer-den-alltag/richtig-heizen-spart-geld-schuetzt-die-umwelt). A user can choose 40–50% in winter; that is a practical target, not a universal or Munich-specific safety limit. Cold surfaces can still support mould within these room-air ranges. Insulation and surface temperatures are unknown, so there is no automatic calendar-based switch or overwrite of custom settings. CO₂ remains the German-guidance ventilation cue of 1000 ppm; PM2.5 remains the WHO-derived 15 µg/m³ cue with its 24-hour-average caveat. Temperature stays an opt-in personal preference, and no concentration limits are applied to dimensionless gas indices.

## Run locally

```powershell
cd web
npm ci
npm run dev
```

By default, the dashboard displays clearly labeled **simulated data for airq-sensor-00 only**; the other rooms are gray because no demo readings are supplied. Demo mode does not sign in or contact the cloud and does not indicate whether a real device has measurements. Configure `web/.env` from `.env.example` to use API mode; Vite exposes `VITE_` variables to the browser, so never put secrets, storage credentials, or tokens in them.

```powershell
Copy-Item .env.example .env
npm test
npm run build
```

The PWA manifest supports installing the site from compatible Android and iPhone browsers over HTTPS (or localhost). The service worker displays Web Push notifications but does not cache telemetry or provide offline access. In production, open **Settings > Notifications** for the iOS and Android setup guide, choose one room or all rooms for this phone, opt in, and send a test. iOS/iPadOS 16.4+ requires opening the dashboard from its Home Screen icon. Demo mode never sends notifications.

The Function evaluates recent CO2 readings once a minute independently of the dashboard. Three fresh samples at or above 1,000 ppm trigger a ventilation reminder, re-armed after CO2 falls below 950 ppm or the sensor stops sending fresh data. In-dashboard thresholds remain browser-local and do not change this background rule. Notification text omits room names; tapping opens the relevant authenticated room view. Notifications are best-effort, not an emergency alert system.

Configure `WEB_PUSH_VAPID_PRIVATE_KEY` in the Function App settings with a base64url P-256 VAPID private key accepted by `py_vapid`. Keep the key stable and never put it into `VITE_` settings. The Function creates the `DashboardPush` table in the existing private storage account; its managed identity needs Storage Table Data Contributor. The Function also needs outbound HTTPS access to the supported Apple, Google, and Mozilla push services. The `/api/notifications` route uses the same Microsoft sign-in and CORS origin as telemetry.

## Azure Static Web Apps

The static site is built from `web/` with `npm ci` and `npm run build`; publish `web/dist/` at the site root. `public/staticwebapp.config.json` is copied into the build output and supplies SPA fallback, excludes API and asset requests from that fallback, and sets basic response headers. For a GitHub Actions build, use `app_location: "web"` and `output_location: "dist"` (relative to `app_location`).

Production deployment must set `VITE_DATA_MODE=api`, `VITE_MSAL_CLIENT_ID`, `VITE_API_SCOPES`, and `VITE_API_URL` **at build time**, because Vite embeds these public settings in the bundle. Without them the default is demo mode, not live telemetry. The app expects the production origin plus `/` as its MSAL SPA redirect URI. A separate API must permit that origin and the `Authorization` header through CORS. These settings are identifiers and endpoints, not secrets; no Storage credentials or client secrets belong in the static build.

## Connect a protected API

The repository includes a protected `GET /api/telemetry` route in `cloud/function_app.py`. The deployed Function validates Microsoft identity platform access tokens before accessing private Table Storage.

1. Register a single-page application that supports personal Microsoft accounts, with a redirect URI exactly matching the app origin plus `/`. The `/consumers` authority is used. Do not configure a client secret for the browser.
2. Expose appropriate delegated API scopes for personal Microsoft accounts. Set `VITE_DATA_MODE=api`, `VITE_MSAL_CLIENT_ID`, space-separated `VITE_API_SCOPES`, and `VITE_API_URL` in the build environment. The endpoint must use HTTPS except on localhost; cross-origin deployments must configure CORS to permit the app origin and Authorization header.
3. Point `VITE_API_URL` at the deployed Function route. The server validates the token signature, consumer issuer, audience, delegated scope, and authorized immutable account subject. Storage is accessed through the Function's managed identity over the private endpoint; no Storage credential is exposed to the browser.

The current production origin is `https://calm-pebble-0e7817903.3.azurestaticapps.net`, and the protected API is `https://airq-func-vhxpgmr5we662.azurewebsites.net/api/telemetry`.

The response is a JSON array, including history, of objects shaped as follows. `deviceId` must be the trusted IoT Hub identity, supplied by the backend, **not** a device-controlled payload field. `telemetry` follows `cloud/telemetry.schema.json`. Results may arrive in any order; the dashboard sorts each device's samples by capture time. The server should impose bounded history and pagination or another appropriate limit; this initial adapter expects the complete array in one response.

```json
[
  {
    "deviceId": "airq-sensor-00",
    "telemetry": {
      "schemaVersion": 1,
      "capturedAt": "2026-01-01T12:00:00Z",
      "readings": { "co2_ppm": 850, "temperature_c": 21.3 }
    }
  }
]
```

The dashboard requests `?hours=168` on each refresh and filters the returned history locally for the 24-hour and seven-day views. The API contract returns an array as above and may average older readings into five-minute buckets while retaining a current raw sample. Charts indicate gaps and show only the readings available; absence of older data is not filled in. The demo supplies seven days of simulated history for one room only.

The page refreshes each minute. A missing, old, or significantly future-dated reading is never treated as a current alert. The default thresholds are CO₂ 1000 ppm (a practical ventilation cue) and PM2.5 15 µg/m³ (a conservative informational cue), with stale readings after 10 minutes. These are dashboard **alert thresholds**, not sensor calibration values, outdoor baselines or offsets. A CO₂ measurement of 1200 ppm is displayed as 1200 ppm, with an additional comparison of 200 ppm (20%) above the default threshold; nothing is subtracted from the measurement. Settings can be adjusted per browser; static builds do not need Azure app settings for these values. The dashboard compares the reading with the configured threshold in its own units and as a percentage of that threshold. A reading exactly at the threshold triggers an alert and is labeled "at threshold." Trend comparisons use the latest reading in the selected range, which may be historical; the room status reflects current data.

Humidity defaults to **40–60% relative humidity**, following [Verbraucherzentrale's residential ventilation guidance](https://verbraucherzentrale-energieberatung.de/sanieren-bauen/schimmel-feuchte/lueften/). For comparison, the [US EPA recommends ideally 30–50% and keeping it below 60%](https://www.epa.gov/mold/mold-course-chapter-2). These are different guidance ranges, not a universal safety boundary: cold surfaces can develop condensation even within the selected range.

Both ranges are configurable in Settings and saved per browser. **Temperature references are disabled by default**: the app assigns no recommended temperature minimum or maximum. Users can opt into a personal comfort range, initially **18–26 °C**, which is not presented as health guidance. Without that opt-in, temperature has no reference shading, comparisons or alerts and does not determine room status. Existing stored temperature values are retained but are inactive until explicitly enabled.

Save each minimum/maximum pair together; minimum must be below maximum, humidity must stay within 0–100%, and temperatures may be zero or negative. Older saved settings retain their pollutant thresholds and gain the new default humidity range. Invalid stored ranges revert together to their defaults. Range boundaries are inclusive: exactly at either boundary is within range. Fresh readings outside an enabled range affect room status and generate an informational alert. Humidity deviations use **percentage points**, not relative percentages; temperature deviations use °C, without misleading percentage comparisons. Snapshots omit comparisons for stale/missing readings; trends explicitly compare the latest historical reading in the selected window.

Charts show **light-red background bands outside configured reference limits**, with dashed, labeled boundary lines and a text legend. Humidity has both lower and upper bands; CO₂ and PM2.5 have only an upper band. The vertical scale includes the reference limits as well as measurements, so thresholds remain visible even if all readings are within range or outside it. Humidity's scale stays within 0–100%. Metrics without configured references (including temperature unless enabled) have no shaded areas. No-data charts remain empty rather than implying measurements. Shading does not change, interpolate or generate telemetry; existing API averaging and chart line connections remain unchanged.

The legend lists the configured thresholds without repeating the shading explanation, and links directly to the guidance behind the defaults: UBA for CO₂, WHO for PM2.5 (explicitly a 24-hour average) and Verbraucherzentrale for humidity. Saved custom values may differ from that default guidance. An optional temperature comfort range is labeled personal and has no invented external recommendation. The SVG accessible description still explains the shading for non-visual readers.

Map rooms with a reading but no configured threshold keep their value and neutral coloring without a visible status caption. Missing and stale data labels remain visible.

These are informational cues, not health or safety limits. In particular, an instantaneous PM2.5 reading compared with 15 µg/m³ does not establish compliance with a 24-hour air-quality guideline. VOC and NOx have no reference levels configured and are not used to determine room status. Ventilation suggestions are conditional on suitable outdoor conditions. This dashboard is not a medical device.
