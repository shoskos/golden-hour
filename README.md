# Golden Hour NYC

Shows where direct sunlight falls in New York City at any minute of any day.

Plain static files. No build step, no keys, no server. Host the folder anywhere that serves files over https.

- `app.js`: map, time bar, search, spot card
- `light.js`: draws street shadows and lit buildings on the graphics card
- `worker.js`: loads building tiles, works out a spot's sun and shade for the day
- `bars.js`: bars with outdoor seating, a snapshot from 26 Dec 2026
- `vendor/`: MapLibre GL 4.7.1, tile reader, SunCalc 1.9.0, Instrument fonts

Data: OpenFreeMap / OpenMapTiles / OpenStreetMap buildings, NYC Planning GeoSearch.

Bars: OpenStreetMap tags, plus NYC DOT Dining Out NYC licenses matched by name within 70 m. Seat positions are estimated: in front of the building for sidewalk and street, behind it for gardens.

Limits: clear sky assumed. Trees, hills, awnings and scaffolding are left out. Building heights come from OpenStreetMap and are rounded to the metre.
