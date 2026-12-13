# Third-Party Data

## Natural Earth Vector

Meridian Stats includes simplified Natural Earth GeoJSON for local country and first-level region lookup.

- Source: https://github.com/nvkelso/natural-earth-vector/blob/master/geojson/ne_50m_admin_0_countries.geojson
- Retrieved: 2026-06-30
- SHA-256: `3E458FC036AD0A66411F2C1E6CAC49C5D7BFB81CB1123BC513B22511A2B7FDEB`
- Country file trimmed to the properties the resolver reads (`ISO_A2_EH`, `ISO_A2`, `NAME`); geometry unchanged. Trimmed SHA-256: `F4CD820B31C6A890324C324F9FF56E7932A7DE989FE020EA8F62FA325A3CC69C`
- Region source: https://github.com/nvkelso/natural-earth-vector/blob/master/geojson/ne_10m_admin_1_states_provinces.geojson
- Compact region index SHA-256: `277513021E84A4F50B517508E80510DA637B78EBE1BD5DF0875958C424E37DE9`
- Region simplification: `scripts/build-region-data.py --tolerance 0.01`
- Terms: https://www.naturalearthdata.com/about/terms-of-use/

Natural Earth raster and vector map data is in the public domain.

