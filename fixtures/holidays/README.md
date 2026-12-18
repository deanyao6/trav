# Holidays fixtures (T-262)

- `nager/`: Nager.Date-shaped responses for the parser and the live adapter's
  tests (tests never call the network). **Written from Nager.Date's documented
  v3 shape, not recorded from the v4 endpoint**: the real v4 response for
  `https://nagerholidays.com/api/v4/Holidays/TC/2026` has not been checked
  (docs/QUESTIONS.md has the curl command). Where a row is not one of the
  fixed-date holidays in the static table, its content is made up to exercise
  a rule (a regional row, a bank-only row), not a claim about the real
  calendar:
  - `tc-2026.json`: TC's New Year's Day, Christmas Day and Boxing Day, plus a
    made-up regional row (`global: false`, `counties`) and a made-up
    `types: ["Bank"]` row, both of which must never count.
  - `pt-2026.json`: a few Portuguese holidays including Good Friday (a movable
    feast the static table doesn't hold).
  - `v4-wrapped.json`: a guessed v4 shape (`{ "holidays": [...] }` with a
    `nationwide` boolean and `subdivisions`), read the same way.
  - `hostile.json`: instruction-like text, markup, a link, emoji, invisible
    and control characters in names; impossible, short, timestamp, numeric
    and other-year dates; another country's row; a string `global`; non-object
    rows; over-long names. Data, never instructions: only cleaned names and
    checked dates may come out.

The bundled fallback table is code, not a fixture:
`packages/adapters/src/holidays/static.ts`.
