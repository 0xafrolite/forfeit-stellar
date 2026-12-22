# Forfeit design system

One system for every page. Tokens live in `app/globals.css` under `:root`.
No ad hoc font sizes, spacing, colors or radii anywhere. If a value is not a
token, it does not ship. No em dash character anywhere in this project.

## Type scale

Fixed sizes with fixed line heights. Mobile values swap in once at 640px.

| Token | Desktop | Mobile | Use |
| --- | --- | --- | --- |
| display | 56/60 | 40/44 | Landing hero, pot figure |
| h1 | 40/44 | 32/36 | Page titles, challenge title |
| h2 | 28/34 | 24/30 | Section and panel headings, card titles |
| h3 | 20/26 | 18/24 | Card headings, tour title |
| body-lg | 18/28 | 17/26 | Lede paragraphs, goal text |
| body | 16/26 | 16/26 | Default text, buttons, inputs |
| small | 14/21 | 14/21 | Hints, captions under stats, footer |
| caption | 12/16 | 12/16 | Eyebrows, stat labels, pills, table heads |

Weights (founder feedback 22 Dec, everything read too bold): 400 regular
body, 500 medium for labels, pills, eyebrows and nav, 600 semibold for
card titles, stat figures, buttons and form labels, 650 bold and 700
maximum for page and section headings. Only the logo uses 800. Nothing
else ships at 800 or 900. Headings use -0.015em tracking. Captions are
uppercase with 0.08em tracking. Body line height is 1.55 or more.
Numbers that can change use tabular figures. Green is an accent for
status and amounts only, never a whole bold line.

## Spacing

4pt scale only: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64 (`--s1` to `--s16`).

- Page gutter: 20px desktop, 16px mobile. Container max width 1080px.
- Section spacing: 48px desktop, 32px mobile.
- Card and panel padding: 24px desktop, 20px mobile.
- Grid gaps: 16px. Form field gaps: 20px. Inline gaps: 12px.
- Hero padding: 64px top desktop, 32px mobile.

## Color

- Background `#f7f6f3`, surface `#ffffff`, surface-2 `#f1efe9`.
- Text primary `#171713`, text secondary `#5c5c55`, border `#e3e0d8`.
- Primary green `#0d6e3f`, hover `#0a5731`, soft tint `#e7f2ea`.
- Warning amber `#b45309` with soft tint, only for pending proof and streaks.
- Danger red `#b3261e` with soft tint, only for failure and errors.
- One primary. No gradients. Accents stay sparing.

## Radius, shadow, borders

Radius: 8 small, 12 inputs and cells, 16 cards and panels, 24 hero card,
999 pills and buttons. Shadows: `--shadow-sm` for featured cards,
`--shadow-md` for hero card and popovers. Borders are 1px `--border`,
1.5px on inputs and radio cards, 2px primary on the guided demo banner.

## Components

- Buttons: primary (green), secondary (white, border), ghost (transparent,
  border), danger, confirm. Height 48px, small 40px. Full width on mobile
  for hero, form and control actions. Tap targets never below 40px.
- Inputs: 52px height, 16px text so phones do not zoom, label above in
  bold, hint in small secondary text, error in small danger text, focus
  ring is primary border plus soft green shadow.
- Cards and panels: white surface, 1px border, 16px radius, 24px padding.
- Challenge list cards are compact (founder feedback 22 Dec): 18px padding
  desktop, 16px mobile, one light badge row, semibold title clamped to
  two lines, one regular muted meta line, one inline stats row (pot,
  stake, players) under a light divider, small grey uppercase labels and
  semibold figures. Internal gaps 6 to 12px so text breathes without
  the card growing. No giant stat columns, no referee or exact date on
  the card; those live on the detail page. Target about 140 to 160px
  tall on mobile.
- Pills: caption size, pill radius, soft tint backgrounds only.
- Avatars: 32, 40, 56px. Streak cells 40px, 36px on mobile.
- Header: sticky, 72px desktop and 64px mobile height, blurred
  background. Logo left. Desktop: nav links and wallet grouped on the
  right with 24px gaps, aligned to the container, never spread across
  the full width. Mobile (860px and under): logo left, wallet and
  hamburger button right. The hamburger opens a clean dropdown panel
  with the nav links (48px rows), closes on tap, route change or
  Escape, and uses aria-expanded. No scrollable nav row.
- Long lists (participants, streak grid, referee proof queue, payouts):
  challenges have no participant cap, so lists show 10 rows per page
  with a search box (name or wallet address), a plain count line
  ("500 participants, showing 1 to 10"), and Previous, Next and page
  number buttons (compact, with ellipses for many pages). Search
  returns to page 1. Controls hide on lists of 10 or fewer with no
  active search. Component: `components/Pagination.tsx`.
- Footer: product name, founder tagline, the Forfeit charity pool
  wallet (shortened address, copy button, explorer link, so anyone can
  track charity money), links to Create, Reputation, On-chain proof
  and GitHub. Nothing else.

## Copy rules

Plain words a normal person gets in 5 seconds. Founder tagline: "Forfeit -
beat yourself to a challenge. Win your challenge, get your money back.
Lose, and it goes to the other participants or the charity pool."

No jargon on user pages: no Soroban, escrow, futurenet, rent pricing,
hackathon, MVP, simulated, localStorage or stroops. Technical detail lives
only on the On-chain proof section and in the README. Demo state gets a
small "Demo" label on the demo challenge only. No top banner. Never fake a
wallet connection, a transaction or a live network claim.
