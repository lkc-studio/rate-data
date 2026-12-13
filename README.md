# rate-data

Data feed for Rate Terminal. It holds only the public interest-rate figures (FRED, HKMA and manually entered data) and the update script. It contains no app code.

- `data/feed.json`: rebuilt automatically every weekday by GitHub Actions
- `data/manual.json`: entered by hand (CME FedWatch, dot plot, gold, DXY, P rate)
- Requires the repository secret `FRED_API_KEY`

## Index constituents (data/stocks.json)
- Taiwan 50: Taiwan Stock Exchange OpenAPI (free, no key). Members in `data/tw50.json`; update after each quarterly review (March, June, September, December).
- S&P 500: Massive (formerly Polygon.io) free plan; needs the secret `MASSIVE_API_KEY`. The member list is fetched from datasets/s-and-p-500-companies.
- Hang Seng constituents: not included yet (no reliable free official source).
