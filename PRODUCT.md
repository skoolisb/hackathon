# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Tbilisi residents who want to know whether their street has a water or power outage, now or planned. Georgian speakers and English speakers (expats, visitors) weigh equally: neither language is secondary. Typical moment: something just stopped working at home, or they want to plan around announced work, and they check from a phone or laptop.

## Product Purpose

One page where a resident types a street or district name, in Georgian or Latin letters, and sees current and planned water (GWP) and power (Telasi) outages for it, as a clear yes/no verdict, the full notices, and a pin on a map.

Outage notices are otherwise scattered across two utility websites, SMS and Facebook, written in Georgian only, with no search and no map.

Success for now: a convincing hackathon demo for judges. A public launch is not planned.

## Positioning

- No Telegram account needed. Existing tools (gatishva-bot, @wutbi_bot) are Telegram bots.
- Street-level search with a map. The utility sites only publish plain lists.
- Works for English speakers: Latin input is mapped to Georgian, and the UI has a KA/EN toggle.
- Water and power in one place.

## Operating Context

- Data comes live from the GWP and Telasi public APIs through a small Node/Express server with a 5-minute cache. If both utilities are unreachable, the last good snapshot is served and marked as cached data.
- gwp.ge often times out outside Georgia, so the demo should run from a Georgian connection. A committed `snapshot.json` keeps it working offline.
- Street suggestions come from Photon (OpenStreetMap search). Map pins come from Photon coordinates or one Nominatim request per search.

## Capabilities and Constraints

- Notice text is shown exactly as the utility wrote it, in Georgian. Only UI labels are translated.
- GWP date fields are unusable (`0001-01-01`); real dates exist only inside the notice text.
- Street matching is approximate: Latin-to-Georgian letters are ambiguous (ჭ/ჩ, კ/ქ, ტ/თ, პ/ფ, წ/ც), and genitive forms vary. Matching is by street name, not house number, so streets that share a core name share results.
- Out of scope, pitched as next steps: gas outages, Telegram or push alerts, house-number matching, outage history, crowd reports of unannounced cuts.
- Stack is fixed by the project brief: Node + Express, one plain HTML/CSS/JS page, Leaflet with OpenStreetMap tiles. No build step, no framework.

## Brand Commitments

Undecided. "Gatishva Map" is a working name, and the voice is not yet chosen. Both may change.

## Evidence on Hand

- Live data from GWP and Telasi, and `snapshot.json` (last good result).
- Competitor research from this session: Telegram bots need an account and have no map; outages-ge (open source) is inactive and maps by district only; the utility sites have no search and no map.
- No users, testimonials, usage numbers or press exist. Do not invent any.

## Product Principles

1. Answer first: the verdict for the searched street (outage / no outage / street not found) comes before any detail.
2. Never give false reassurance. "No outage" is shown only for a street that exists; an unknown street gets its own message.
3. Two languages, one level: every label works in Georgian and in English, and Latin input finds Georgian streets.
4. Show the source: the utility's notice text is shown as-is, never rewritten or summarized.
5. Keep working when sources fail: one failing utility must not break the other, and cached data is labelled as cached.

## Accessibility & Inclusion

Mobile-first use, so touch targets must be large enough. A screen-reader user must get the verdict as text, not from color or emoji alone. Georgian script must render well.
