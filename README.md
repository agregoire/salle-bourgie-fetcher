# salle-bourgie-fetcher

Scrapes the [Salle Bourgie](https://www.mbam.qc.ca/fr/salle-bourgie/) concert calendar into a local CSV.

## Setup

```sh
npm install
```

Requires Node 24+ (runs TypeScript natively).

## Usage

```sh
node scrape.ts                   # full crawl, all pages
node scrape.ts --max-pages 1     # test run, first page only
node scrape.ts --out shows.csv   # custom output path
node scrape.ts --delay 500       # ms between requests (default 300)
```

Output: `concerts.csv` with columns `name`, `date` (YYYY/MM/DD), `hour` (HH:MM, 24h), `day_of_week` (0=Sunday, via `Date.getDay()`), `grand_public`, `description`, `interpretes`, `programme`, `url`. Concerts with multiple showtimes get one row per date. Multi-line cells (description, performers, program) use real newlines inside RFC 4180-quoted fields.
