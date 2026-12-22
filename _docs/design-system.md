# Design system

The look approved in the design canvas, as built in `frontend/`. Follow it for any UI change
so the app doesn't drift between sessions. Changes to this document need the owner's
approval.

Screenshots of the main screens at PC and phone sizes: `npm run screenshots` in
`frontend/` (saved to `frontend/screenshots/`, not committed).

Source of truth in code:

- `frontend/src/styles/global.css` - tokens and every component's styles
- `frontend/src/config/ui.ts` - theme, accent colour, control bar position, side panel side
- `frontend/src/components/` - shared components

## Principles

- Calm and dark by default. Video is the content; the interface stays out of its way.
- One clear action per screen. Secondary actions are quieter (ghost buttons, links).
- Plain words. Messages say what happened and what to do, in a sentence a non-technical
  friend understands ("This room is full", not "Error 409").
- Works the same on a phone as on a PC.

## Colour

Use the CSS variables, never raw colour values. Dark is the default theme; light exists and
must keep working.

| Token | Use |
| --- | --- |
| `--bg` | Page background |
| `--surface`, `--surface-2` | Cards and panels; raised controls and hovers |
| `--border` | Dividers and outlines |
| `--text`, `--muted` | Main text; secondary text and hints |
| `--accent` (#5558E8), `--accent-text`, `--on-accent` | Primary actions, selection, focus, links |
| `--ok` | Good connection, success |
| `--warn-bg`, `--warn-fg` | Warnings: reconnecting, storage nearly full |
| `--danger`, `--danger-bg` | Errors, destructive actions |
| `--leave` | The Leave button only |
| `--tile-1` to `--tile-4`, `--figure` | Video tile backgrounds and placeholder figures |
| `--overlay`, `--toast`, `--field` | Overlays, notices, input fields |

Change the accent in `src/config/ui.ts`, not in components.

## Type

- Font: `--font` (Inter, then system fonts).
- Body 14px, line height 1.4. Small and hint text 12–13px. Headings 17–28px, used sparingly.
- Weights: 400 for text, 500 for field labels and names, 600 for buttons and section
  headings, 700 for page titles and big figures.

## Shape and spacing

- Radius: 10px for buttons and inputs, 12–16px for cards and tiles (`--radius-tile` is 16px),
  999px for pills and round toggles.
- Spacing in steps of 4px; common gaps are 8, 12 and 16px, larger sections 24–32px.
- Touch targets at least 44px high (buttons are 44px; meeting controls 54–56px on phones).

## Layout

- Meeting: video stage with the control bar at the bottom, side panel (chat and files tabs)
  on the right. Both positions come from `src/config/ui.ts`.
- Below 760px wide, the stage and side panel stack vertically and the control bar stays
  centred at the bottom.
- Grid of tiles by default; focus mode shows one person large.
- No separate Files button: files are a tab in the chat panel.

## Components

Reuse these before making anything new.

| Component | Where | Use |
| --- | --- | --- |
| `.btn` + `.btn-primary`, `.btn-ghost`, `.btn-danger`, `.btn-sm` | global.css | All buttons |
| `.icon-btn`, `.round-toggle`, `.control` | global.css | Icon-only buttons, camera/mic toggles, meeting controls |
| `.card`, `.side-card`, `.stat` | global.css | Grouped content, dashboard figures |
| `.field`, `.unit-input`, `.switch`, `.segmented` | global.css | Form inputs, toggles, choices |
| `.table`, `.file-row`, `.chip`, `.conn-pill` | global.css | Lists, files, small status labels |
| `.popover`, `.toast`, `.banner` | global.css | Menus, in-meeting notices, page-level warnings |
| `Icon` | components/Icon.tsx | All icons. Add new icons to its set; no icon libraries or emoji |
| `StateCard`, `StateScreen` | components/StateCard.tsx | Full-screen states (room full, not found, host offline) with tones neutral, warn, danger |
| `Avatar`, `VideoPlaceholder`, `LocalVideo` | components/Video.tsx | People without video, own camera |
| `LevelBars`, `MicMeter` | components/Video.tsx | Sound levels |

## States

- Every screen that loads data has loading, error and empty states.
- Connection: the pill shows good, fair or poor; a banner shows "reconnecting"; a full
  overlay shows "connection lost" with automatic retry.
- In-meeting notices: at most 3 at a time, each for about 5 seconds. Chat notices are not
  shown while the chat is open.
- Destructive actions (delete room, delete file) ask for confirmation.

## Accessibility

- Every input has a `<label htmlFor>`; hints go outside the label and are linked with
  `aria-describedby`.
- Icon-only buttons have an accessible name. Use `.sr-only` for text that only screen
  readers need (for example "Speaking").
- Keep the visible focus outline (`:focus-visible`). Popovers close on Escape and on a
  click outside.
- Respect `prefers-reduced-motion`.
- Text and controls keep enough contrast in both themes.

## Rejected proposals

Design proposals the owner decided against, so they aren't proposed again. One line each:
date, idea, reason, link.

- None yet.
