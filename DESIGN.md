# Mimir · Offline AI — Website Design

taste: dark-rich

Mimir (`Mimir · Offline AI`) uses the Solarity "Night Sky & Well of Wisdom" color-world system: a deep night-blue canvas lit by vivid sky blue, solar yellow, forest green, lagoon cyan, meadow green and ocean tide.

## Taste and guardrails

- The page canvas is deep night blue (`#0A1230`), never white or near-white.

- Every section and card owns a distinct hue so adjacent surfaces differ by at least 25 CIEDE2000 units and never match the canvas.

- No brown, red, terracotta, olive, pink, magenta or purple appears anywhere in tokens, stylesheets or SVG artwork.

- Generous typography: zero running text or UI label sits below 17 px (`1.0625rem`); body copy runs at 19 px desktop and 18 px phone.

- Brief by default, detail on demand: secondary matrices use native `<details>` disclosures with zero JavaScript requirement.

- Zero trackers, zero cookies, zero external CDNs: fonts, icons and illustrations are self-hosted and served under a strict Content-Security-Policy.

## Palette and measured contrast

All color values live in `assets/tokens.css`; components reference semantic roles only.

| Role | Hex | Foreground ink & WCAG contrast |
| --- | --- | --- |
| `--canvas` (night base) | `#0A1230` | `--ink-light` (`#F2F7FF`) at 17.1:1, `--muted` (`#C9D6F0`) at 12.6:1 |
| `--solar` (primary CTA & cards) | `#FFCF33` | `--ink-solar` (`#0B2A80`) at 8.6:1 (blends through blue, never olive) |
| `--sky` (secondary CTA & cards) | `#46B1FF` | `--ink-dark` (`#07112B`) at 8.0:1 |
| `--forest` (deep green world) | `#0F5A34` | `--ink-light` (`#F2F7FF`) at 7.7:1 |
| `--lagoon` (cyan world) | `#22D3C0` | `--ink-dark` (`#07112B`) at 9.9:1 |
| `--meadow` (spring green world) | `#A6E22E` | `--ink-dark` (`#07112B`) at 12.0:1 |
| `--tide` (deep teal world) | `#0A5560` | `--ink-light` (`#F2F7FF`) at 7.9:1 |

## Section color rhythm

1. Hero on `--canvas` (`#0A1230`) paired with the illustrated Mimir's Well showpiece (`assets/art/mimir-well.svg`).

2. Key features grid (4 glowing cards): `solar` · `sky` · `forest` · `lagoon`.

3. Install APK from GitHub Releases band: `tide`.

4. GGUF models & hardened `llama.cpp` runtime (2 panels): `sky` · `meadow`.

5. Copy models over USB visible folder band: `forest`.

6. Privacy architecture & PocketPal AI MIT credit (2 glowing panels): `solar` · `lagoon`.

## Typography

- Headings, numbers, navigation and controls: self-hosted **Bricolage Grotesque** (500, 700).

- Body prose and lists: self-hosted **Source Serif 4** (400, 400 italic, 600).

- Mythic epigraphs: self-hosted **Cormorant** (500 italic).

- Font licenses: SIL Open Font License in `assets/fonts/OFL.txt`.

## Spacing, shape and motion

- Strict 4/8 px spacing scale (`4, 8, 12, 16, 24, 32, 48, 64, 96 px`), 32 px desktop card padding (24 px phone), and 96 px desktop section spacing (64 px phone).

- Three corner-radius tiers: `8 px` controls and chips, `16 px` secondary surfaces and disclosures, `28 px` color-world cards and feature bands.

- Subtle motion: 150 ms / 240 ms hover and focus transitions plus 1 gentle entrance bloom, disabled under `prefers-reduced-motion: reduce`.

- Responsive layouts verified across `360×780`, `1536×960` and `2560×1440`.
