---
name: Private Share
description: Sunlit frosted-glass P2P transfer utility pairing warm porcelain refraction with matte obsidian anchors.
colors:
  solar: "#ff6b1a"
  solar-deep: "#c94b08"
  solar-soft: "#fff2e8"
  obsidian: "#151413"
  obsidian-hover: "#292725"
  obsidian-ink: "#f7f3ee"
  obsidian-muted: "#b7afa6"
  ground: "#f1eae1"
  ground-high: "#faf6f1"
  ground-deep: "#e4d9cc"
  porcelain: "#ffffff"
  sand-soft: "#f5efe8"
  ink: "#161514"
  ink-muted: "#5a544e"
  ink-subtle: "#6e6760"
  success: "#047857"
  success-dot: "#10b981"
  warn-dot: "#f59e0b"
  danger: "#b91c1c"
typography:
  display:
    fontFamily: "Albert Sans, system-ui, sans-serif"
    fontSize: "2.45rem"
    fontWeight: 400
    lineHeight: 1.08
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Albert Sans, system-ui, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Albert Sans, system-ui, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Albert Sans, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.5
  code:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "3rem"
    fontWeight: 500
    lineHeight: 1.05
    letterSpacing: "0.16em"
rounded:
  sm: "12px"
  md: "18px"
  lg: "28px"
  pill: "999px"
spacing:
  xs: "8px"
  sm: "14px"
  md: "24px"
  lg: "32px"
components:
  button-obsidian:
    backgroundColor: "{colors.obsidian}"
    textColor: "{colors.obsidian-ink}"
    rounded: "{rounded.pill}"
    padding: "0 22px"
    height: "46px"
  button-obsidian-hover:
    backgroundColor: "{colors.obsidian-hover}"
  button-solar:
    backgroundColor: "{colors.solar}"
    textColor: "{colors.porcelain}"
    rounded: "{rounded.pill}"
    padding: "0 22px"
    height: "46px"
  button-glass:
    backgroundColor: "{colors.porcelain}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "0 15px"
    height: "38px"
  dock-obsidian:
    backgroundColor: "{colors.obsidian}"
    textColor: "{colors.obsidian-ink}"
    rounded: "24px"
    padding: "22px 24px"
  input-pill:
    backgroundColor: "{colors.porcelain}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    height: "54px"
---

# Design System: Private Share

## Overview

**Creative North Star: "The Sunlit Glass Prism"**

Private Share is a calm, light-mode operating surface built on sunlit sandstone grounds, translucent warm frosted glass, and selective matte obsidian contrast. Rather than falling back on dark-mode radar screens or dense utility tables, the interface separates primary controls from active work surfaces across an asymmetric two-column split-deck that straddles a luminous solar-tangerine orb. Half the orb remains crisp while its overlapping edge refracts gently through frosted glass, signaling live connection state without clutter or explanatory copy.

Every surface earns its presence through task clarity: actions are single-tap capsules, device status is anchored in a high-contrast obsidian dock, and file codes, speeds, and transfer metrics are rendered in strict tabular monospace.

**Key Characteristics:**
- Sunlit alabaster and warm sandstone ground (`#faf6f1` → `#f1eae1` → `#e4d9cc`) with true optical `backdrop-filter` glass refraction.
- Selective matte obsidian (`#151413`) reserved for primary pill actions and the anchored connection dock.
- Solar tangerine (`#ff6b1a`) restricted to active optical refraction, focus rings, transfer progress, and key highlights.
- Self-hosted variable `Albert Sans` paired with `JetBrains Mono` strictly for codes and live numeric readouts.

## Colors

Warm porcelain neutrals carry over 85% of the viewport so matte obsidian controls and luminous solar accents read instantaneously without visual fatigue.

### Primary
- **Solar Tangerine** (`#ff6b1a`): Optical refraction orb behind the glass seam, active transfer progress fill, focus outlines, and hover state on circular submit buttons.
- **Burnt Solar** (`#c94b08`): Accessible dark-amber ink for 4-digit verification digits, active step icons, and text highlights over light surfaces (contrast ≥ 5.1:1).
- **Solar Wash** (`#fff2e8`): Active drag-over fill on the drop zone, incoming file alert bars, and text selection highlight.

### Secondary
- **Matte Obsidian** (`#151413`): Primary capsule buttons (`Mulai Sesi Berbagi`, `Izinkan`, `Simpan`), brand mark, and the persistent status dock.
- **Obsidian Lift** (`#292725`): Hover surface for primary obsidian actions.

### Neutral
- **Sunlit Sandstone** (`#f1eae1`): Primary ambient ground gradient center, flanked by **Warm Alabaster** (`#faf6f1`) and **Limestone Edge** (`#e4d9cc`).
- **Pure Porcelain** (`#ffffff`): Right utility slate (`rgba(255, 255, 255, 0.9)`), QR frame background, and active inputs.
- **Soft Sand** (`#f5efe8`): Secondary inset fill for transfer rows, timer pills, and icon wells.
- **Carbon Ink** (`#161514`): Primary headings and active labels (15.8:1 on ground).
- **Warm Graphite** (`#5a544e`): Secondary copy and transfer metadata (≥ 6.6:1 on ground).
- **Taupe Subtle** (`#6e6760`): Quiet display contrast lines and placeholders (≥ 4.6:1 on white).
- **Semantic Status**: **Emerald** (`#10b981` / `#047857`) for online signaling and completed transfers, **Amber** (`#f59e0b`) for reconnecting/waiting, **Crimson** (`#b91c1c`) for errors and cancellation.

### Named Rules
**The Optical Restraint Rule.** Solar Tangerine never paints large UI card fills; it lives behind frosted glass, inside thin progress tracks, focus rings, and compact status accents so the surface stays tranquil.

**The Obsidian Anchor Rule.** Dark matte ink (`#151413`) belongs exclusively to primary commitment actions and the status dock; never turn the page ground or secondary utility panels dark.

## Typography

**Display Font:** Albert Sans (self-hosted variable woff2, fallback `system-ui, sans-serif`)
**Body Font:** Albert Sans (self-hosted variable woff2, fallback `system-ui, sans-serif`)
**Label/Mono Font:** JetBrains Mono (self-hosted variable woff2, fallback `ui-monospace, monospace`)

**Character:** Geometric, wide-aperture humanism with calm weight contrast (light 300 muted phrasing paired with regular 400/500 statements), anchored by crisp tabular monospace solely for machine-verified codes and real-time throughput metrics.

### Hierarchy
- **Display** (`400` with `300` secondary line, `2.45rem` desktop / `2rem` mobile, `1.08` line-height, `-0.03em` tracking): Primary command sheet statement (`Kirim cepat / antar perangkat`).
- **Headline** (`500`, `1.375rem`, `1.2` line-height, `-0.025em` tracking): Utility slate and connected peer headings.
- **Title** (`600`, `1.125rem`, `1.2` line-height, `-0.02em` tracking): Top brand lockup, obsidian dock title, dropzone prompt, dialog headings.
- **Body** (`400`, `0.9375rem`, `1.5` line-height): Concise status lines and controls, capped at 44ch on utility descriptions.
- **Code / Readout** (`500`–`600`, `JetBrains Mono`, `font-variant-numeric: tabular-nums`): 6-character session code (`clamp(2rem, 4.2vw, 3rem)`, `0.16em` tracking), 4-digit SAS verification (`1.6rem`, `0.2em` tracking), file sizes, speeds, and percentages.

### Named Rules
**The Monospace Discipline Rule.** `JetBrains Mono` appears only for session codes, verification digits, LAN URLs, and live numeric figures—never as stylistic decoration on ordinary labels.

## Layout

Desktop viewports (`≥ 900px`) center a `1040px` workspace frame with a single-row minimal top bar (`Private Share` left; inline-editable device chip + signal pill right) above an asymmetric 2-column split-deck (`416px` left command column, `1fr` right porcelain slate, `24px` gap, `520px` minimum height). The luminous solar orb (`400px`) sits fixed behind the vertical gap between columns so the left frosted glass refracts its western edge.

Below `900px`, the split-deck collapses into a single column (`16px` gap) with the idle right slate hidden so mobile opens straight onto the frosted command card and obsidian dock within one viewport (`390×844`). Once waiting for QR scan or connected, the active right slate promotes to the top (`order: -1`) so the QR code or drop zone sits immediately under the user's thumb.

## Elevation & Depth

Depth is built from real optical layering—translucent frosted glass (`backdrop-filter: blur(36px) saturate(135%)`) with hairline specular white borders (`rgba(255, 255, 255, 0.84)`) over soft warm ambient shadows, paired with flat tonal separation inside the porcelain slate.

### Shadow Vocabulary
- **Glass Plane** (`box-shadow: 0 24px 60px -12px rgb(38 26 14 / 0.09), 0 2px 8px rgb(38 26 14 / 0.04)`): Primary frosted glass card and porcelain slate.
- **Obsidian Dock** (`box-shadow: 0 20px 44px -10px rgb(20 18 16 / 0.24)`): Grounded status dock beneath the command sheet.
- **Action Pill** (`box-shadow: 0 10px 24px -6px rgb(21 20 19 / 0.28)`): Primary obsidian buttons and dropzone icon well.

## Shapes

Generous architectural radii unify every layer: `28px` on main deck surfaces (`24px` on mobile and obsidian dock), `22px` on the QR frame and dropzone, `18px` on transfer rows and verification strips, `12px` on compact icon badges, and full `999px` capsules on every button, status chip, progress bar, and join-code field.

## Components

Every interactive surface favors soft capsule geometry, unambiguous states, and immediate tactile response (`160ms cubic-bezier(0.22, 1, 0.36, 1)`).

### Buttons
- **Shape:** Full capsule (`999px`), minimum height `46px` (`38px` compact).
- **Primary (`obsidian-btn`):** Matte obsidian (`#151413`) with warm ivory text (`#f7f3ee`), darkening/lifting to `#292725` on hover and `scale(0.985)` on active press.
- **Secondary (`btn-glass`):** Translucent white (`rgba(255, 255, 255, 0.78)`) with hairline border (`rgba(22, 21, 20, 0.09)`), solidifying to `#ffffff` on hover.
- **Danger Ghost (`btn-danger-ghost`):** Transparent with crimson ink (`#b91c1c`) and light rose hover fill (`#fdecec`).

### Inputs / Fields
- **Join Pill (`join-pill-form`):** `54px` frosted white capsule housing a circular `38px` leading link badge, uppercase monospace 6-char input, and an integrated `42px` circular obsidian submit button that shifts to Solar Tangerine (`#ff6b1a`) on hover. Focus ring shifts border cleanly to `#ff6b1a`.

### Cards / Containers
- **Frosted Command Sheet (`glass-card`):** `28px` radius, `30px` padding (`26px 22px` mobile), `rgba(250, 245, 239, 0.6)` background with `blur(36px) saturate(135%)` and white specular rim.
- **Porcelain Utility Slate (`porcelain-slate`):** `28px` radius, `32px 34px` padding, `rgba(255, 255, 255, 0.9)` clean stage for QR codes, file dropping, and transfer rows without nested card borders.
- **Obsidian Status Dock (`obsidian-dock`):** `24px` radius, `22px 24px` padding, `#151413` background displaying connection state, 4-lane P2P readout, and session termination control.

### Native Overlays & Progress
- **Receive Modal (`dialog.receive-dialog`):** Native `<dialog>` via `showModal()`, `26px` radius frosted porcelain surface (`rgba(252, 249, 245, 0.94)`), blurred backdrop with `overscroll-behavior: contain`.
- **Transfer Progress (`progress.transfer-progress`):** Native `<progress>` (`7px` height, pill-clipped), Solar Tangerine fill while active, Emerald when complete, Crimson on cancel/error.

## Do's and Don'ts

### Do:
- **Do** preserve the two-column spatial coordinates across Idle, Pairing, Approval, and Connected phases so the eye never loses its anchor.
- **Do** keep QR codes framed on crisp solid white (`#ffffff`) with clean padding (`14px`) so mobile cameras scan instantly regardless of ambient refraction.
- **Do** use native `<dialog>` and `<progress>` with tabular numerals (`font-variant-numeric: tabular-nums`) on all dynamic transfer values.

### Don't:
- **Don't** place kickers or eyebrow labels above headings—let the heading carry its own hierarchy.
- **Don't** nest bordered cards inside the porcelain slate or assemble same-size icon+heading+text card grids.
- **Don't** add explanatory paragraphs or redundant action buttons that crowd the sunlit negative space.
- **Don't** replace custom stroke-1.75 SVG icons with emojis or unicode glyphs.
