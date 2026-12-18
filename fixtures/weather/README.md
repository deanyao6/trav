# Weather fixtures (T-260)

- `mock-forecasts.json`: MADE-UP days for the fixture `WeatherAdapter`
  (`createMockWeather`), used off a live line only (`TRAV_WEATHER=fixture`, the
  default for `pnpm server:demo` and the fake relay). Each city is an
  Open-Meteo-shaped body; its days are laid onto today, tomorrow, ... in order.
- `open-meteo/`: recorded-shape Open-Meteo responses for the parser and the
  live adapter's tests (tests never call the network):
  - `forecast-lisbon.json`: a full 7-day forecast.
  - `forecast-partial.json`: missing columns, nulls, strings, a bad date, old
    field names (`windspeed_10m_max`, `weathercode`) and unknown fields.
  - `forecast-empty.json`: no daily data.
  - `forecast-hostile.json`: instruction-like text in string fields (timezone,
    units, a date, extra fields). It must be treated as data: none of it may
    reach a reply or a prompt.
  - `geocode-lisbon.json`, `geocode-none.json`: geocoding matches and none.

Written from what we know of the API without checking live responses; see the
UNCERTAIN notes in `packages/adapters/src/weather/parse.ts`.

Marine (sea state) fixtures: `open-meteo/marine-providenciales.json` (daily wave
heights, hourly sea temperature) and `open-meteo/marine-hostile.json`. Open-Meteo
says its marine data is "not suitable for coastal navigation": Trav reports the
sea as calm or choppy per the forecast and never says whether it is safe to
swim, snorkel or take a boat out. `providenciales` in `mock-forecasts.json`
carries a `marine` body too.
