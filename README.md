# Unboxie Deja Vu Availability Demo

A standalone cinema availability demo. The page uses clearly labeled sample dates, sessions, and results so the booking flow can be previewed without a backend. It does not check Deja Vu's live availability, reserve a session, accept payment, or create a booking.

## Run locally

Requirements: Node.js and Microsoft Edge.

```sh
npm install
npm start
```

Open `http://127.0.0.1:4180/`. If Edge is installed in a non-standard location, set `EDGE_PATH` to its executable before starting the bridge.

## Public hosting

The demo page intentionally uses mock data and does not call the bridge, so its calendar and sample result work on static hosting such as Vercel. The included bridge is a separate local tool that requires a persistent Node.js process running Puppeteer with a browser session; Deja Vu rejects direct server-side requests without that session. Real availability would require deploying a protected bridge and connecting the page to its public API.

The sample calendar represents Deja Vu Wuse 2 only; Gwarimpa is not included.
