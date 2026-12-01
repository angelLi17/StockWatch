# StockWatch

Search stocks, keep a personal watchlist, and get price alerts. Built for the Full Stack Decal APImagination project.

- **client/**: React (Vite + TypeScript), React Router, Axios, Tailwind CSS, Firebase Auth
- **server/**: Express, MongoDB (Mongoose), Firebase Admin, Finnhub stock API, node-cron alert checker

```
React ──Firebase SDK──► Firebase Auth (login, returns ID token)
React ──Axios + Bearer token──► Express ──verifyIdToken──► uid
                                Express ──► MongoDB (watchlist, alerts, symbol cache)
                                Express ──► Finnhub (quotes, search, profiles, company news)
                                Express ──► Tiingo (daily price history for backtests)
```

## Setup

1. `cp server/.env.example server/.env` and fill in MongoDB, Finnhub, Tiingo, and Firebase Admin values.
2. `cp client/.env.example client/.env.local` and fill in the Firebase web config.
3. Install and run (two terminals):

```sh
cd server && npm install && npm run dev   # http://localhost:4000
cd client && npm install && npm run dev   # http://localhost:5173
```

`.env` files are gitignored. Never commit real keys.

## API

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/symbols/search?q=` | – | Search tickers |
| GET | `/api/symbols/:ticker` | – | Quote + company info |
| GET / POST | `/api/watchlist` | ✓ | User's symbols with price, change, market cap, P/E, sector / add `{ ticker }` |
| GET | `/api/watchlist/tickers` | ✓ | Just the user's tickers |
| GET | `/api/watchlist/analysis` | ✓ | Buy / Hold / Sell rating + summary per symbol (from analyst consensus) |
| GET | `/api/watchlist/sentiment?history=1` | ✓ | News sentiment per symbol (−1..+1, last 7 days of Finnhub company news headlines, top 3 headlines). With `history=1`, average price move 1 / 5 days after past days with similar sentiment |
| DELETE | `/api/watchlist/:ticker` | ✓ | Remove a symbol |
| GET / POST | `/api/alerts` | ✓ | List / create `{ ticker, condition: above\|below\|percentUp\|percentDown, value }` |
| PATCH / DELETE | `/api/alerts/:id` | ✓ | Update or re-arm / delete |
| POST | `/api/backtest/optimize` | ✓ | Same body plus `{ sweeps: [{ path, from, to, step }], trainPct?, objective?: "return" \| "riskAdjusted" }`. Returns training / test results for the best combinations |
| POST | `/api/backtest` | ✓ | Run a rule-based strategy on a watchlist symbol `{ ticker, strategy: { entry, exit, stopLossPct?, takeProfitPct? }, from, to, initialCash?, costPct? }`. Returns `202 { status: "loading" }` while a news-based strategy waits for the ticker's year of news |

### Backtester

The Backtest page lets you build buy and sell rules from conditions like "RSI (14) is below 30" or "Moving average (20 days) crosses above Moving average (50 days)". Conditions compare any two of: price, simple / exponential / weighted moving average, RSI, % change over N days, MACD (line, signal or histogram), Bollinger bands, highest or lowest close of the previous N days, volume, average volume, 7-day news sentiment, or a fixed number. Each rule matches when *all* or *any* of its conditions are true, with an optional stop loss and take profit. Presets: Price above average, Buy the dip, RSI, Moving-average crossover, MACD, Bollinger bounce, Breakout on volume, News sentiment.

**Find the best settings** (`POST /api/backtest/optimize`) tries every combination of up to 4 number ranges you choose (at most 2,000 combinations). To avoid overfitting, it ranks combinations on the first part of the period only (training, 50–80%) and then reports how the best ones did on the remaining part it never saw (test), along with how many combinations beat buy and hold in each part. The engine is in `server/src/services/optimizer.ts`.

Rules are checked at each day's close (indicators use daily closing prices) and the trade fills at the next day's open, so results never use information from the future. Stop loss and take profit act like real orders: they trigger during the day when the day's low / high reaches them and fill at that price, or at the open if the stock gapped past them; if both are reached on the same day, the stop is assumed to have come first. A condition can only compare things measured in the same unit (dollars, %, RSI, MACD, volume, sentiment) or a fixed number. It is long only (fully invested or in cash), charges the chosen cost on every buy and sell, and compares against buying and holding from the first day. The engine is a pure function in `server/src/services/backtest.ts` with unit tests (`cd server && npm test`).

News sentiment uses Finnhub's free `/company-news` endpoint (one year, North American companies) and scores each headline with a small word list in `server/src/services/sentimentLexicon.ts`. It is not the analyst-based Buy / Hold / Sell rating. Daily price history comes from Tiingo's free end-of-day API (set `TIINGO_API_KEY`), because Finnhub's daily candles need a paid plan. Without a Tiingo key, or if Tiingo fails, the server falls back to Yahoo Finance's public chart endpoint, which sometimes rate-limits. Both news and prices are cached in MongoDB.

Alerts are checked every minute by a cron job. If `SMTP_*` is set in `server/.env`, triggered alerts are also emailed.
