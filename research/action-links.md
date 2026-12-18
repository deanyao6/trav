# Action links and free data: answers you can act on

Author: connector-scout. Read on 2026-12-18. Scope: links Trav's own code can build from plain text, plus free no-key data that could replace web search for common asks. Trav books and pays for nothing; it can't move money, use a member's password, or scrape.

**Confidence labels.** **Confirmed** means stated on the provider's own docs or help page, read today. **Partly confirmed** means the provider documents the mechanism but not the exact parameter I give. **Unconfirmed** means it comes from third-party sources or observed URLs only; test it on a real iPhone before shipping.

**How links behave when tapped in iMessage.** An https link opens the provider's app only when that domain is registered as a universal link and the app is installed. Otherwise it opens Safari. I mark "opens app" only where the provider says so.

**Safety rule carried over from T-237 / D-067.** Every link below is assembled by Trav's code from typed fields: place name, city, dates, party size, and coordinates from a geocoder. No URL is ever copied from a web page or model output. Encode every value with `encodeURIComponent`, and use allow-listed hosts only.

---

## 1. Ride-hailing deep links and fare estimates

### Uber (partly confirmed)
- **Format.** Uber documents two families, and its pages are not consistent with each other:
  - **Classic.** `uber://?action=setPickup&pickup=my_location&dropoff[latitude]=…&dropoff[longitude]=…&dropoff[nickname]=…&dropoff[formatted_address]=…`. Uber's docs say "replace `uber://` with `https://m.uber.com/ul/`" to get the universal link. Percent-encode the brackets as `%5B` and `%5D`.
  - **Newer.** The intro page now shows `https://m.uber.com/looking?pickup=…&drop[0]=…`, with Location objects (`latitude`, `longitude`, `addressLine1`, `addressLine2`).
- **No coordinates.**
  - `pickup=my_location` is confirmed and needs no coordinates.
  - For dropoff, the FAQ says a nickname or formatted address is required "for the destination to appear in the app". It also says the address is display-only and "does not override the latitude/longitude". Every official example includes lat/long.
  - **In practice, Trav needs coordinates for the dropoff.** Address-only dropoff is unconfirmed.
- **API key.** None needed to build the link. `client_id` appears in examples but is never marked required. It only matters for attribution, which the FAQ says doesn't work when the app isn't installed.
- **iPhone.** Confirmed: the universal link opens the Uber app if installed, otherwise the App Store. Plain `m.uber.com` links (not `/ul/`) always open the browser. Actions can't be combined in one link.
- **Price API.** **Closed to new developers in practice.** `GET /v1.2/estimates/price` says "Access to this API endpoint requires approval from Uber". You have to contact an Uber Business Development representative. The same page says using the API for price comparisons with competing services violates the API Terms of Use. The FAQ says deep links can't fetch time or price estimates.

### Lyft (closed)
- `developer.lyft.com` did not resolve (DNS failure) today. `lyft.com/developers` redirects to a login.
- Lyft's GitHub SDKs (Go, Node) say they are deprecated and "no longer officially supported".
- The historic link was `lyft://ridetype?id=lyft&destination[latitude]=…&destination[longitude]=…`, with an https variant. **Unconfirmed today**, and coordinates are needed.
- **Cost API.** None available to new developers (high confidence, from the missing developer site and the deprecated SDKs).
- **Relevance.** Lyft doesn't operate in TCI. In Europe, the Lyft app sends riders to FREENOW (see 2).

### Bolt and FREENOW (unconfirmed)
- Neither publishes a public deep-link spec that I could find. Bolt appears to share these only with partners.
- **Recommendation.** Don't build parameterised links. At most, name the app in text, and optionally give its App Store page built from a fixed allow-listed id.

### Honest fare alternatives (no ride API)
1. **Published taxi tariffs × distance (best).** Trav computes "about €X–Y by taxi". Inputs:
   - **Distance.** Haversine between two geocoded points × a road factor (about 1.3), or a routing call.
   - **Geocoding.**
     - Nominatim's policy allows at most 1 request/second app-wide. It requires an identifying User-Agent, caching, and OSM attribution, and it bans autocomplete and bulk use. Commercial apps are warned not to rely on it. Fine for low volume, but must be switchable off.
     - Open-Meteo geocoding (GeoNames) finds cities and towns. Whether it finds beaches or POIs is unconfirmed.
   - **Barcelona, AMB 2026** (valid 19 Jan 2026 to 17 Jan 2027, from secondary sources citing IMET):
     - Flag fall €2.80.
     - Weekday daytime (8:00–20:00) €1.35/km, nights and weekends €1.66/km.
     - Airport supplement €4.60, minimum fare from the airport €21.
     - Primary source to check: taxi.amb.cat/en/usuaris/tarifes-del-taxi.
   - **Lisbon.**
     - AMT Regulation 717/2026 sets a formula: flag fall + per-km + per-time component.
     - Fixed fares from the airport since 15 Oct 2026, about €16–23 by zone and time. Operator participation is voluntary.
     - Partly confirmed: AMT published guidance PDFs, but I couldn't read the exact current per-km figure.
   - **TCI.** Zone-and-per-person table, see 2.
2. **Typical-fare range from web search**, labelled "typical, not a quote".
3. **Never** present an Uber or Bolt figure as a quote. Uber's own price-estimate web page is for humans; don't scrape it.

## 2. Where ride-hailing exists

| Place | What operates | Confidence |
|---|---|---|
| **Turks and Caicos (Providenciales)** | **No Uber, no Lyft.** VisitTCI states "Uber and Lyft are not available in the Turks and Caicos" (editor review 8 Mar 2024). Its local app Conch Cab is "suspended due to a lack of drivers". A newer app, RideNow247, has App Store listings with too few ratings to show; operator and coverage are unverified. | High on no Uber or Lyft; low on local apps |
| Lisbon | Uber (Uber city page). Bolt (Bolt's Portugal city list was cut off before Lisbon; Bolt in Lisbon is widely reported). FREENOW (Lyft-owned since 31 Jul 2025; Portugal presence reported but not on an official list I could read). Taxis. | Medium |
| Barcelona | Uber (UberTaxi, rides, and reservations up to 30 days ahead, per Uber's city page). Cabify. FREENOW (taxis; second-largest office in Barcelona). VTC rules are in flux: a draft Catalan taxi law would phase out urban VTC, the CJEU ruled against Barcelona's restrictions in Oct 2025, and the law was expected in 2026. Bolt is unconfirmed. | Medium |

**What a family actually uses on Providenciales.** From VisitTCI's taxi page, editor review 1 Sep 2026:
- **Taxi types and booking.** Vans, often shared from the airport, booked by phone or email. Pickup usually takes about 20 minutes.
- **No meters.** Statutory fares under the Road Traffic Ordinance exist for some routes but "are not always adhered to".
- **Per-person pricing.** Listed fares are for two people, and each additional person pays half the rate. Children under 2 ride free; **age 2 and up pay the full adult fare.** Remote beaches (Chalk Sound, Long Bay, Northwest Point) cost more.
- **Sample shared fares from the airport for two people:**
  - Most Grace Bay resorts: $28.
  - Turtle Cove: $16.
  - Chalk Sound: $36.
  - Blue Haven: $43.
- **Implication.** Party size changes the price a lot. A family of five to Grace Bay is about $28 + 3 × $14 ≈ $70. Trav should always say "confirm the total with the driver before you go".
- **Private car services.** Roughly $50–130 per car (secondary source).
- **Car rental.** Common on Provo; you drive on the left. Minimum-age rules (often 25) are unconfirmed.

## 3. Directions links (no key)

### Google Maps (confirmed, developers.google.com/maps/documentation/urls)
- **Directions.** `https://www.google.com/maps/dir/?api=1&destination=<text>&travelmode=<driving|walking|bicycling|two-wheeler|transit>`.
  - Omit `origin` and Maps uses the device location.
  - `dir_action=navigate` starts turn-by-turn when the origin is omitted.
  - `waypoints` allows up to 3 on mobile browsers.
- **Search.** `https://www.google.com/maps/search/?api=1&query=<name, city>`. This is what Trav already builds.
- **Key.** "No API key needed." Linking needs no permission, subject to Google branding guidelines. URLs are capped at 2,048 characters.
- **iPhone.** Opens the Google Maps app if installed, otherwise the browser.
- **Path form.** `/maps/dir//Destination` is **undocumented**, and docs say every parameter is ignored without `api=1`. Use the `api=1` form only.

### Apple Maps (confirmed, "Adopting unified Maps URLs")
- **Requirements.** iOS 18.4+ / macOS 15.4+.
- **Directions.** `https://maps.apple.com/directions?destination=<address or place name>&mode=<driving|walking|transit|cycling>`.
  - Omit `source` to start from current location.
  - Takes plain address or name text, so no coordinates are needed.
  - Optional: `avoid=tolls,highways`, `transit-preferences=bus,ferry`.
- **Search.** `https://maps.apple.com/search?query=<text>`. The default centre is the person's location, so **include the city in the query**.
- **Place card.** `https://maps.apple.com/place?address=<text>&name=<label>`.
- **iPhone.** maps.apple.com opens Apple Maps natively. Every iPhone has it, so no install is needed. That makes it the better default for an all-iPhone group.
- **Older iOS.** The archived legacy form `https://maps.apple.com/?daddr=<text>&dirflg=d|w|r` still exists. An Apple forum thread reports `daddr=lat,long` regressions, and DTS points to the unified URLs.

## 4. Restaurant reservations

| Service | Link built from name + city | Availability API | Notes |
|---|---|---|---|
| Google Maps "Reserve a table" | No documented reserve URL. Trav's existing `maps/search/?api=1&query=<name, city>` link opens the place, which shows a reserve button when Google has a booking partner (that button behaviour is unconfirmed). | Partner-only (Actions Center: Dining End-to-End / Business Link, via interest form) | Best zero-cost option; already built |
| OpenTable | `https://www.opentable.com/s?term=<name>&covers=<n>&dateTime=YYYY-MM-DDTHH:MM` (**unconfirmed**; observed only). Affiliate links need "Powered by OpenTable" (partner FAQ). | Partner-only, signed agreement | Some Grace Bay restaurants list there (unverified) |
| Resy | Mainly city pages; no documented search-by-name link | Partner-only (resy.com/partners). The api.resy.com endpoints are undocumented, and using them likely breaches Resy's terms. **Do not use.** | Mostly US |
| TheFork (Lisbon, Barcelona) | Needs internal city ids; no plain-text link documented | Partner API "coming soon"; B2B API is for restaurants | Use the Maps link instead |

**Bottom line.** No public availability API exists. Trav can only send the place, and say "book via the Reserve button or call".

## 5. Activities and tours
- **Viator.** **Best option.** Creating a free affiliate account gives **immediate Basic Access**:
  - `POST https://api.viator.com/partner/products/search` returns product summaries with prices, plus pricing for one product at a time. No bulk or real-time pricing.
  - Free; commission on bookings within 30 days.
  - Product links carry `pid`/`mcid` attribution parameters.
  - Chat or messaging use isn't addressed in the docs I read.
  - Needs Dean to sign up; I didn't.
  - Affiliate links must be disclosed to users (FTC rule; not a Viator statement).
- **GetYourGuide.**
  - The Partner API spec is public on GitHub, but keys come from "your Partner Manager".
  - Tiers: catalogue (BASIC), live price and availability (READ), and BOOKING. Effectively **partner-only**.
  - Search link `https://www.getyourguide.com/s/?q=<place>&date_from=YYYY-MM-DD`: **unconfirmed**.
- **Airbnb Experiences.**
  - No public API.
  - Search link `https://www.airbnb.com/s/<Place>/experiences`: **unconfirmed**.
  - Linking is fine; scraping is not.
- **Minor filter.** With an under-18 member, drop booze cruises and nightlife tours (CLAUDE.md §2).

## 6. Flights and lodging search links (all unconfirmed; device test needed)
| Target | Pattern | Notes |
|---|---|---|
| Google Flights | `https://www.google.com/travel/flights?q=Flights%20to%20PLS%20from%20JFK%20on%202026-12-20%20through%202026-12-27` | Undocumented; community reports it sometimes stops working. The newer share links use an opaque `tfs=` value, which Trav shouldn't reproduce. |
| Skyscanner | `https://www.skyscanner.com/transport/flights/jfk/pls/261220/261227/?adultsv2=2&childrenv2=15` | Official deeplink docs are behind partner support |
| Booking.com | `https://www.booking.com/searchresults.html?ss=<place>&checkin=YYYY-MM-DD&checkout=YYYY-MM-DD&group_adults=2&group_children=1&age=15&no_rooms=1` | The Demand API (prices) is affiliate-partner-only |
| Airbnb | `https://www.airbnb.com/s/<Place>/homes?checkin=YYYY-MM-DD&checkout=YYYY-MM-DD&adults=2&children=1` | Third-party sources agree on parameter names. No guest-facing API. |
| Vrbo | `https://www.vrbo.com/search?destination=<place>&startDate=…&endDate=…&adults=2&children=1_15` | Lowest confidence |

None of these give Trav a price. They save typing only.

## 7. Free no-key data

| Data | Endpoint | Terms and limits | Trip value |
|---|---|---|---|
| **Weather** (confirmed) | `https://api.open-meteo.com/v1/forecast?latitude=&longitude=&daily=temperature_2m_max,precipitation_probability_max,uv_index_max,wind_speed_10m_max,sunrise,sunset,weather_code&timezone=auto&temperature_unit=fahrenheit`, up to 16 days | No key for non-commercial use. Under 10k calls/day, 5k/hour, 600/minute. CC BY 4.0 attribution. **The free tier is non-commercial.** The pricing page says to "use the free tier for evaluation and prototyping". Commercial plans (1M or 5M calls/month) are priced in the dashboard (prices unconfirmed). | UV and sunset matter on a beach trip, and the forecast replaces web search |
| **Marine** (confirmed) | `https://marine-api.open-meteo.com/v1/marine?latitude=&longitude=&daily=wave_height_max,swell_wave_height_max&hourly=sea_surface_temperature` | Same terms. Global wave models; GFS Wave covers 15°S–52.5°N, which includes TCI. The page says it is "not suitable for coastal navigation". About 8 km resolution, so coastal accuracy is limited. | "Calm water for snorkelling?" Frame as a hint, not a safety call |
| **Geocoding** | `https://geocoding-api.open-meteo.com/v1/search?name=Providenciales&countryCode=TC` | GeoNames data; city-level | Gets lat/long for the weather calls |
| **FX** (confirmed) | `https://api.frankfurter.dev/v2/rate/eur/usd`, `/v2/rates?date=`. v1 is deprecated but kept. | No key. **Free for commercial use**, no caps beyond abuse rate limits. Draws on 133 official sources; ECB is available as a provider. Attribution appreciated, not required. Publish times are unconfirmed ("throughout the day"). | Not needed in TCI (USD). Core for Lisbon and Barcelona ledgers. Supersedes the URL question in connectors.md row 43. |
| **Public holidays** (confirmed) | `https://nagerholidays.com/api/v4/Holidays/{CC}/{Year}`. The old date.nager.at now 301-redirects there. | No key and "no rate limits" as stated. Terms page linked but not read. | **TC, PT and ES are covered** (TC: 12 holidays in 2026). The trip spans Christmas and Boxing Day, so expect closures. |
| **Sunrise/sunset** | Use Open-Meteo `daily=sunrise,sunset` | The separate sunrise-sunset.org API requires a visible attribution link, so skip it | Sunset-cruise timing |

## 8. Sports fixtures
- **football-data.org** (confirmed):
  - Free tier covers 12 competitions, **including Primeira Liga and La Liga**.
  - 10 calls/minute; registration (key) required.
  - The free tier is marked "Scores delayed" and "Schedules delayed".
  - Paid from €12/month (live scores) to €199/month. Commercial use on the free tier isn't stated.
- **TheSportsDB** (confirmed):
  - Free key `123`, 30 requests/minute.
  - But `eventsnextleague` is capped at 1 result and team schedules show home events only on the free key. Not useful.
  - Premium is $9/month.
- **FotMob.** **No public API** (confirmed by absence of any developer portal). Its terms grant a personal, non-commercial licence. **Do not scrape.**
- **Relevance.** None for TCI. Useful for Lisbon and Barcelona ("is Benfica or Barça at home this weekend?").

## 9. Calendar
- **.ics attachment in iMessage.** **Unconfirmed and unreliable.** Apple Community threads report that Mail and Safari show "Add to Calendar" but other apps often don't. No Apple support page covers Messages. A relay may also not pass .ics attachments.
- **Link-only, Google Calendar** (confirmed in the Google Workspace Calendar API docs):
  - `https://calendar.google.com/calendar/r/eventedit?action=TEMPLATE&text=<title>&dates=<start>/<end>&stz=<IANA tz>&etz=<IANA tz>&location=<text>&details=<text>`.
  - Creates a one-off copy that Trav can't update.
  - Opens in the browser or the Google Calendar app. Useless for Apple Calendar–only users.
- **Apple Calendar with no link.** Messages underlines detected dates and times, and tapping one offers to create an event (community sources, not an Apple page). The cheapest win is to write times in a detectable form, e.g. "Sat Dec 20, 7:30 pm".
- A hosted https .ics opened in Safari likely offers "Add". That would need a public server; unconfirmed.

---

## Ranked table

Ranked for the Turks and Caicos family trip (USD, one member under 18, trip over Christmas).

| # | Feature | How Trav does it | Effort | Cost per use | TCI usefulness | Blockers |
|---|---|---|---|---|---|---|
| 1 | Directions link (Apple default, Google alt) | Code-built link | S | $0 | High: rental car, beaches, restaurants | Apple unified URLs need iOS 18.4+ (fallback `daddr`) |
| 2 | Weather, UV, sunset, sea state for the day | Free API (Open-Meteo forecast + marine + geocoding) | S–M | $0 now; paid plan once commercial | High | Free tier is non-commercial. Marine data is not for navigation. |
| 3 | Honest taxi fare, per person, in TCI | Fare table in code (from published examples) + party size; web search as a cross-check | S | $0 | High: no Uber, and per-person pricing surprises families | No meters; fares "not always adhered to"; the table needs dating and refreshing |
| 4 | Holiday and closure heads-up (Christmas, Boxing Day) | Free API (Nager) | S | $0 | Medium–high this trip | Terms page unread; doesn't give opening hours |
| 5 | "Add to calendar" for plans | Detectable time text (Apple) + code-built Google Calendar link | S | $0 | Medium | .ics via iMessage unreliable |
| 6 | Tours with real "from" prices | Free affiliate API (Viator Basic) + code-built product links; GetYourGuide search link | M | $0 (affiliate revenue possible) | Medium: snorkel, boat, and Iguana Island trips | Dean must sign up; affiliate disclosure; under-18 filter on tour type |
| 7 | Restaurant "book it" | Existing Maps link (Reserve button) + optional OpenTable search link | S | $0 | Medium–low: many places book by phone | No public availability API anywhere |
| 8 | Taxi estimate in Lisbon and Barcelona | Published tariff × geocoded distance | M | $0 | None for TCI; high for EU trips | Nominatim usage policy; Lisbon per-km figure unconfirmed |
| 9 | FX conversion | Free API (Frankfurter v2) | S | $0 | Low (USD) | None |
| 10 | Uber ride link (Lisbon, Barcelona) | Code-built link needing geocoded coordinates | M | $0 | None (no Uber in TCI) | Uber docs inconsistent; coordinates required; no price; Bolt and FREENOW have no public spec |
| 11 | Flight and lodging search links | Code-built link | M (device testing) | $0 | Low: already booked | All formats unconfirmed; no prices |
| 12 | Football fixtures | Free key (football-data.org) | S | $0 | None | Dean must register; data delayed |

---

## Proposed

- [ ] P0 | Action links: directions | source: action-links | acceptance: code builds Apple Maps `/directions?destination=&mode=` and Google `maps/dir/?api=1&destination=&travelmode=` links from a place name + city only (no origin, so current location is used); values encoded; host allow-list; no URL ever taken from model output or web text; tests for encoding, modes, and that injected URLs in place names are neutralised
- [ ] P0 | TCI taxi fare estimator (per person) | source: action-links | acceptance: a dated, sourced fare table for Providenciales routes; quote = base for 2 + half rate per extra rider; under-2 free and age 2+ full fare; reply always says "confirm the total with the driver"; never cites Uber or Lyft in TCI; tests for party sizes 1–6
- [ ] P1 | Day forecast tool (weather, UV, sunset, sea state) | source: action-links | acceptance: offline-mockable adapter shaped like Open-Meteo forecast, marine, and geocoding; returns high temp, rain chance, max UV, sunrise and sunset, max wave height; sea-state text framed as a hint, not safety advice; attribution line; tests with fixtures; live use gated behind a flag
- [ ] P1 | Holiday and closure heads-up | source: action-links | acceptance: adapter shaped like Nager v4 Holidays/{CC}/{Year}; Trav warns when a planned day is a public holiday in the trip country (TC, PT, ES); fixture tests including 25–26 Dec in TC
- [ ] P1 | Add-to-calendar replies | source: action-links | acceptance: plan messages write times in a date-detectable form ("Sat Dec 20, 7:30 pm"); optional code-built Google Calendar `eventedit?action=TEMPLATE` link with text, dates, stz/etz, and location; tests for timezone and encoding
- [ ] P1 | FX via Frankfurter-shaped adapter | source: action-links | acceptance: mock with fixed rates matching the `/v2/rate/{from}/{to}` shape; ledger converts EUR expenses for USD members at the expense date; tests
- [ ] P2 | Tour suggestions with "from" prices | source: action-links | acceptance: adapter shaped like Viator Basic Access product search (mock only); replies show "from $X per person" with an as-of note and a code-built product link; affiliate disclosure text; under-18 filter drops nightlife and alcohol tours; tests
- [ ] P2 | EU taxi estimate from published tariffs | source: action-links | acceptance: dated tariff tables for Barcelona (AMB 2026) and Lisbon (incl. airport fixed fares); distance from geocoded points × road factor; range output labelled "estimate, not a quote"; tests
- [ ] P2 | Ride app pointer (Lisbon, Barcelona) | source: action-links | acceptance: names the apps that operate in the trip city from a dated table; Uber universal link with `pickup=my_location` only when dropoff coordinates are available; never states an app price; tests
- [ ] P2 | Lodging and flight search links | source: action-links | acceptance: code-built Airbnb, Booking.com, and Skyscanner search links from destination, dates, and party (including child ages); each format flagged as needing a device check before default-on; tests for encoding
- [ ] P2 | Match-day heads-up (Lisbon, Barcelona) | source: action-links | acceptance: adapter shaped like football-data.org matches for Primeira Liga and La Liga (mock); notes home fixtures on trip dates; labelled possibly delayed; tests

---

## Sources (read 2026-12-18)
- Uber deep links: https://developer.uber.com/docs/riders/ride-requests/tutorials/deep-links/introduction ; FAQ https://developer.uber.com/docs/riders/ride-requests/tutorials/deep-links/faq ; standard deep links https://developer.uber.com/docs/rides/deep-linking-standard
- Uber price estimate access: https://developer.uber.com/docs/riders/references/api/v1.2/estimates-price-get
- Lyft: https://github.com/lyft/lyft-ios-sdk ; https://github.com/lyft/lyft-go-sdk/blob/master/README.md (developer.lyft.com: DNS failure on fetch)
- FREENOW acquisition: https://www.lyft.com/blog/posts/lyft-goes-global-freenow-acquisition-complete ; https://en.ara.cat/economy/the-taxi-sector-opens-new-with-the-arrival-of-lyft-uber-s-main-rival_1_5466863.html
- Bolt cities: https://bolt.eu/en/cities/ ; Uber Barcelona: https://www.uber.com/global/en/cities/barcelona/
- Barcelona VTC law: https://www.catalannews.com/society-science/item/ride-hailing-services-disappear-barcelona-taxi-law-16-september-2025
- TCI: https://www.visittci.com/providenciales/getting-around/ride-hailing ; https://visittci.com/providenciales/getting-around/taxis ; https://www.visittci.com/getting-around/car-services
- Barcelona tariffs: https://taxi.amb.cat/en/usuaris/tarifes-del-taxi ; https://diaricatalunya.cat/en/barcelones/barcelona/barcelona-taxi-fares-for-2026-average-increase-of-23
- Lisbon tariffs: https://amt-autoridade.pt/media/5896/guia_pratico_novo_tarifario.pdf ; https://www.dn.pt/sociedade/tarifrio-fixo-dos-txis-no-aeroporto-de-lisboa-entrou-em-vigor-o-que-muda
- Google Maps URLs: https://developers.google.com/maps/documentation/urls/get-started
- Apple unified Maps URLs: https://developer.apple.com/documentation/mapkit/unified-map-urls ; forum: https://developer.apple.com/forums/thread/784030
- Google Actions Center: https://developers.google.com/actions-center
- OpenTable partner FAQ: https://dev.opentable.com/partner-portal/faqs ; Resy (third-party summaries only): https://supergood.ai/api-report-card/resy ; TheFork: https://apis.io/providers/thefork/
- Viator: https://partnerresources.viator.com/travel-commerce/affiliate/ ; https://partnerresources.viator.com/travel-commerce/affiliate/basic-access/golden-path/
- GetYourGuide: https://github.com/getyourguide/partner-api-spec ; https://github.com/getyourguide/partner-api-spec/wiki
- Booking.com Demand API: https://developers.booking.com/demand/docs/accommodations/search-examples
- Open-Meteo: https://open-meteo.com/en/terms ; https://open-meteo.com/en/pricing ; https://open-meteo.com/en/docs ; https://open-meteo.com/en/docs/marine-weather-api ; https://open-meteo.com/en/docs/geocoding-api
- Frankfurter: https://frankfurter.dev/ ; https://frankfurter.dev/docs/
- Nager holidays: https://nagerholidays.com/api ; https://nagerholidays.com/country
- Sunrise-sunset: https://sunrise-sunset.org/api
- Nominatim policy: https://operations.osmfoundation.org/policies/nominatim/
- football-data.org: https://www.football-data.org/coverage ; https://www.football-data.org/pricing ; TheSportsDB: https://www.thesportsdb.com/documentation ; FotMob terms: https://www.fotmob.com/tos.txt
- Google Calendar link: https://developers.google.com/workspace/calendar/api/concepts/inviting-attendees-to-events
- .ics in Messages (community only): https://discussions.apple.com/thread/255824857

No prompt-injection text was encountered in any page read for this file.
