# T display

A Boston departure screen that tells you **when to leave**, not just when the train goes.

Enter your address once. It finds the stations you can walk to and turns live MBTA predictions into
"Leave in 4 min". It works on a phone, a laptop, or a screen on the wall by your door.

![The app on a wall screen: Park Street and Back Bay side by side, with when to leave for each train](docs/wall-screen.png)

<img src="docs/phone.png" width="300" alt="The same departures on a phone">

*Shown with sample data.*

> An independent personal project. Not affiliated with or endorsed by the MBTA or MassDOT.

## What it does

- **Leave in X min** for the subway, commuter rail and buses, based on your own walking time
- **Home and Work**, each with its own stations, and one-tap trips between them
- **Near me** shows the closest stations wherever you are, and how long you'd wait when changing trains
- **Where to?** suggests door-to-door trips by subway, bus, commuter rail or ferry
- **Weather for walkers**: the feels-like temperature, plus tips like "Umbrella: rain around 6 PM"
- **How full it is** right now, for buses, the Orange Line and newer Red Line trains
- **Service alerts** for the lines on your screen, plus tracks and boarding status for commuter rail
- **Optional extras**: nearby Bluebikes, elevator outages, and switching between Home and Work by time of day
- **Wall-screen friendly**: anything that doesn't fit takes turns, with a pause button

## Run it on your computer

You need [Node.js](https://nodejs.org) 26. There is nothing else to install.

```sh
git clone https://github.com/chhayagain/t-display.git
cd t-display
cp .env.example .env
npm start
```

Then open http://localhost:3000.

To open it from your phone on the same Wi-Fi, run `npm run wifi` and use the address it prints. That
connection isn't encrypted, so only do this on a network you trust.

### Settings

These go in `.env`, which is never committed. All of them are optional on your own computer.

| Setting | What it's for |
|---|---|
| `INVITE_CODE` | The code people enter to use the app, at least 12 characters. Required when hosted. |
| `SESSION_DAYS` | How long a device stays signed in after it was last used. The default is 90. |
| `MBTA_API_KEY` | A [free key](https://api-v3.mbta.com) that raises the limit from 20 to 1,000 requests a minute. |
| `CONTACT` | An email or website, sent only to the trip planner. Its usage policy asks for one. |
| `PORT` | The port to use. The default is 3000. |

## Privacy

Home and work addresses are sensitive, so the app is built to hold as little as possible.

- **No accounts and no database.** Your places are saved only in your own browser.
- **No exact home or work address is saved.** It keeps the street, the town, and a location rounded to
  about a block.
- **Locations stay out of web addresses and logs.**

Some things do leave your device. What you type in a search box goes to Photon, and sometimes to the US
Census geocoder. Approximate locations go to the walking, trip and weather services. "Where to?"
destinations and favorites are kept exact.

## How it works

A small Node server gathers data from each service and sends the browser only what it needs. The page is
plain HTML, CSS and JavaScript. There is no framework, no build step and no npm dependencies.

```
server.js          Invite code, web page files and the API
lib/
  mbta.js          Stations, bus stops, live times, schedules and alerts
  trips.js         Door-to-door trips
  places.js        Address search
  weather.js       Weather and walking tips
  bikes.js         Bluebikes
  http.js          Outside requests, caching and backups for slow services
  access.js        Invite code and sign-in cookie
  limits.js        Request limits
public/js/
  main.js          Starts the app and keeps it up to date
  board.js         The departures board
  setup.js         Setup and Settings
  trip.js          Trip suggestions
  visit.js         Near me and connections
  store.js         What gets saved in the browser
test/              Automated tests
```

A few details that took some care:

- Live predictions replace the printed schedule trip by trip, so later trains still show up.
- Stations are ranked by real walking routes. Otherwise, one across the Charles can look closest.
- Slow or broken extras, like alerts, never hold up the train times.
- When the connection drops, it says so. It never claims there are no trains.

## Tests

```sh
npm test
```

The tests use Node's built-in runner and never contact the real services.

## Put it online

The live version runs on a small Azure virtual machine. The same script works on any fresh Ubuntu 24.04
server, once its web address points to it and ports 80 and 443 are open:

```sh
git clone https://github.com/chhayagain/t-display.git
sudo bash t-display/deploy/setup.sh your-site-address
```

It asks for your settings, then sets up:

- **https**, with a certificate that renews itself, through [Caddy](https://caddyserver.com)
- **A firewall**, with the app itself reachable only through https
- **Automatic security updates** for Ubuntu, Node and Caddy
- **A locked-down service** that restarts by itself and can't change its own code

To update the app later, run `sudo bash /opt/t-display/deploy/update.sh`.

When hosted, it won't start without an invite code. The cache and request limits live in memory, so run a
single copy.

It's meant for a small group. The trip planner is a free community service, so the app stops at 700 trip
searches a day.

## Data and thanks

- [MassDOT/MBTA](https://www.mbta.com/developers): stations, predictions, schedules and alerts
- [Transitous](https://transitous.org/sources/): trip planning, run by volunteers
- [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, through
  [Photon](https://photon.komoot.io) for search and [FOSSGIS](https://routing.openstreetmap.de) for walking routes
- [US Census Bureau](https://geocoding.geo.census.gov/geocoder/): address lookup
- [Open-Meteo](https://open-meteo.com): weather
- [Bluebikes](https://bluebikes.com/system-data): bike availability

Several of these are free for non-commercial use only, so check their terms before building on this.

## License

[MIT](LICENSE)
