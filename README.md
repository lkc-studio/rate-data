# rate-data

Data feed for Rate Terminal. It holds only the public interest-rate figures (FRED, HKMA and manually entered data) and the update script. It contains no app code.

- `data/feed.json`: rebuilt automatically every weekday by GitHub Actions
- `data/manual.json`: entered by hand (CME FedWatch, dot plot, gold, DXY, P rate)
- Requires the repository secret `FRED_API_KEY`
