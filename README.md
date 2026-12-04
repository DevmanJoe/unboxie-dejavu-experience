# Unboxie Deja Vu Availability Demo

A standalone cinema availability demo. The page checks Deja Vu Wuse 2 when a session is selected. It does not reserve a session, accept payment, or create a booking.

## Run locally

Requirements: Node.js and Microsoft Edge.

```sh
npm install
npm start
```

Open `http://127.0.0.1:4180/`. If Edge is installed in a non-standard location, set `EDGE_PATH` to its executable before starting the bridge.

## Public hosting

The page and bridge are separate concerns. The bridge requires a persistent Node.js process running Puppeteer with a browser session; Vercel static hosting cannot run that local Edge process. Deja Vu also rejects direct server-side requests without its browser session. To share live checks publicly, deploy the bridge to a suitable persistent host and connect the Vercel frontend to that public API. Until then, a Vercel-only deployment can display the UI but its live availability endpoints will not work.

Only Deja Vu Wuse 2 is connected to live availability in this demo.
