---
name: SpeakSphere Onboarding
description: Onboarding extension of the existing SpeakSphere ivory, teal, and coral identity.
colors:
  bg-canvas: "#F3EEE8"
  bg-surface: "#FFFFFF"
  bg-surface-muted: "#FAF7F3"
  bg-surface-hover: "#EFE8DF"
  brand-primary: "#17645F"
  brand-primary-hover: "#114E4A"
  brand-primary-tint: "#E4F0EE"
  brand-accent: "#FF6845"
  brand-accent-hover: "#F25734"
  text-primary: "#202C2B"
  text-secondary: "#52635F"
  ob-border: "#E5DFD6"
typography:
  headline:
    fontFamily: "'Noto Sans', 'Noto Sans Telugu', 'Noto Sans Devanagari', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
    fontSize: "clamp(24px, 2.2vw, 34px)"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.035em"
  body:
    fontFamily: "'Noto Sans', 'Noto Sans Telugu', 'Noto Sans Devanagari', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
    fontSize: "16px"
    lineHeight: 1.65
  label:
    fontSize: "12px"
rounded:
  control: "8px"
  choice: "10px"
  receipt: "12px"
  interactive-card: "16px"
spacing:
  control-gap: "12px"
  mobile-gutter: "24px"
  card-padding: "34px"
components:
  button-primary:
    backgroundColor: "{colors.brand-primary}"
    textColor: "{colors.bg-surface}"
    rounded: "{rounded.control}"
    padding: "14px 20px"
  button-primary-hover:
    backgroundColor: "{colors.brand-primary-hover}"
  button-coral:
    backgroundColor: "{colors.brand-accent}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.control}"
    padding: "14px 20px"
  button-coral-hover:
    backgroundColor: "{colors.brand-accent-hover}"
  button-secondary:
    backgroundColor: "{colors.bg-surface-muted}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.control}"
    padding: "10px 16px"
  field:
    backgroundColor: "{colors.bg-surface}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.control}"
    padding: "12px 14px"
  language-choice:
    backgroundColor: "{colors.bg-surface}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.choice}"
    padding: "12px 20px"
  interactive-card:
    backgroundColor: "{colors.bg-surface}"
    rounded: "{rounded.interactive-card}"
    padding: "{spacing.card-padding}"
---

# Design System: SpeakSphere Onboarding

## Overview

**Creative North Star: "SpeakSphere's welcoming shop counter"**

This document captures the onboarding extension of SpeakSphere's existing identity. Its authority is limited to `dashboard/src/components/onboarding/`; it does not prescribe a replacement design system for the workspace or other app screens. Shared colors and font families remain owned by `dashboard/src/index.css`.

The supplied `../Ideation/Frontend Design Context/App-Starting or UserOnboarding/Onboarding-context.md` establishes a warm counter illustration, conversational question hierarchy, and focused practice cards. This is a spec-led extension of the incumbent palette, with expressive illustration around restrained, legible controls.

**Key Characteristics:**

- Warm ivory canvas, white working surfaces, deep teal actions, and coral voice/reward accents.
- Noto Sans with Telugu and Devanagari coverage.
- Asymmetric desktop setup panes and focused mobile screens.
- A live invoice preview connecting the form to its visible result.

## Colors

The existing palette pairs warm neutrals with deep teal and a sparing coral accent; frontmatter values correspond to existing CSS variables of the same names.

### Primary

- **Deep Teal** (`brand-primary`): primary actions, selected language tiles, progress, focus, and ordinary audio bars. The hover and tint tokens support interaction states.

### Secondary

- **Coral** (`brand-accent`): demo sign-in, microphone confirmation, voice microphone emphasis, loud audio bars, and approval celebration. The accent hover token supports the coral action state.

### Neutral

- **Warm Ivory** (`bg-canvas`): desktop illustration canvas and centered-card backdrop.
- **White** (`bg-surface`): form panes, controls, and elevated desktop practice cards.
- **Muted Ivory** (`bg-surface-muted`): secondary controls and equalizer backing.
- **Surface Hover** (`bg-surface-hover`): disabled controls in the current onboarding implementation.
- **Dark Ink / Secondary Ink** (`text-primary`, `text-secondary`): reading hierarchy and supporting copy.
- **Onboarding Border** (`ob-border`): local separators, controls, and inactive progress. Preserve the separate app-wide border tokens.

## Typography

Use the existing multilingual sans stack. Desktop conversational headlines use the headline token; centered-card titles use (30px). At desktop heights up to (740px), titles use (26px). On mobile, titles use (28px) with line height (1.3). Supporting copy uses (14px), while form labels remain compact (12px).

Selected languages appear in their native scripts. Keep script coverage and room for translated copy rather than assuming English word lengths. Supporting desktop copy has a maximum width (56ch).

## Layout

Desktop setup screens use a white form pane beside an ivory illustration stage, in a (42% / 58%) grid with a maximum overall width (1920px). The form content is constrained to (450px). The header adapts between (64px) and (80px) and carries a four-stage breadcrumb plus continuous teal progress line.

At desktop widths from (1024px), onboarding fits one dynamic viewport (100dvh), keeping the primary action visible without scrolling the page. Flexible children can shrink; content density and spacing adapt to height. Microphone check and practice are vertically centered with a content width up to (640px), over subtle organic ivory curves. Practice narrows to (560px). Cards use padding (24px), reducing to (18px) at heights up to (740px). These compositions belong to onboarding and are not global page templates.

Short desktop layouts arrange language choices in a row. Expanded judge sign-in uses two columns. Practice places the microphone beside editable sale text and the teal invoice-preview action, keeping the lesson and its action together.

The three-slide welcome carousel appears on both desktop and mobile. Desktop uses a separate (46% / 54%) composition: ivory introduction and CTA on the left, dark shopkeeper artwork and carousel content on the right, beneath a white brand header. This welcome composition is distinct from the setup grid. Mobile uses full-bleed atmospheric counter artwork, floating content pills, pagination, and a full-width bottom action.

At widths up to (1023px), subsequent steps use a single light focus screen with back control, segmented progress, centered heading, and safe-area-aware sticky bottom actions. Hide the desktop stage; show a compact live invoice above shop fields. Flatten the interactive card into the page. At (360px) and below, reduce horizontal gutters to (18px).

## Elevation & Depth

Desktop cards, greeting bubbles, and floating receipts receive soft green-tinted shadows. Action controls have subtle raised edges and shadows, a slightly higher hover, and an inset pressed state; quieter navigation controls use a lighter neutral shadow. Disabled buttons remove the shadow. Mobile interactive cards and the compact mobile invoice remove desktop container shadows. Exact shadow and motion values are recorded in `.impeccable/design.json` from the local stylesheet.

## Shapes

Controls use gently rounded corners; language choices are slightly softer, receipts softer again, and desktop interactive cards the broadest. Voice-answer controls use a pill silhouette; the demo microphone is circular. Illustration strokes, paper receipts, and the counter scene are the distinctive visual vocabulary.

## Components

### Buttons

Primary actions generally use full-width teal controls with white text and a darker teal hover, with minimum height (48px) on desktop and (54px) on mobile. Enabling the microphone and Preview my invoice are teal; microphone confirmation and demo sign-in use coral with dark ink and an accent hover. Secondary actions use muted ivory with a subtle border. Back, skip, and audio controls use quieter bordered treatments. Buttons feel tactile through subtle raised, hover, and inset pressed shadows. Preserve immediately visible keyboard focus: a teal outline (2px), offset (4px), without a transition. Disabled controls have explicit muted styling.

### Language Choices

Large, native-script choices use a white surface and subtle border. Selection uses the teal tint, teal text, a stronger border (1.5px), and an audio icon. Buttons expose selection through `aria-pressed`, so state is not conveyed solely by color. Mobile choices have a minimum height (68px).

### Inputs / Fields

Inputs have white backgrounds, a subtle stroke (1.5px), and teal focus treatment. Desktop fields compact to a minimum height (46px); mobile retains the roomier field treatment. Visible labels sit above each field. The business-name value updates the invoice header as it changes.

### Cards / Containers

Desktop interactive cards use the card token and local ambient shadow. Receipts use a tighter paper-like container with aligned item, quantity, and amount columns. Mobile shop previews omit detail rows while retaining the business heading and total.

### Navigation

Desktop breadcrumbs name Language, Mic check, Shop setup, and Try a sale. Active labels and progress are teal. Mobile uses segments and a back chevron. The welcome carousel supports swipe and named pagination buttons, with a longer active marker. Slides advance every (5 seconds) and pause on hover, with no playback buttons. The carousel viewport clips the translated slide track to its own pane so off-screen slides cannot cover the introduction or CTA.

### Voice and Live Preview

Microphone bars rise in teal with coral for loud levels. Practice uses a coral microphone, optional sample prompt, editable sale text, draft receipt, and approval reward. The receipt reflects the user's single-item quantity, item, amount, and payment; offer Edit sale before approval rather than displaying a fixed example as their result. Keep speech feedback and errors visible. Honor the existing reduced-motion override by suppressing animations, transitions, and button movement.

## Do's and Don'ts

### Do:

- **Do** preserve the existing SpeakSphere palette and multilingual font stack.
- **Do** keep desktop setup panes, centered practice cards, and mobile focus screens specific to onboarding.
- **Do** retain visible focus, explicit selected states, speech feedback, and reduced-motion support.
- **Do** show the business name in the live invoice preview as the form changes.

### Don't:

- **Don't** replace SpeakSphere's teal and coral identity with the reference product's purple.
- **Don't** apply onboarding-only border, illustration, or layout tokens as replacements for the whole app.
- **Don't** require animation or audio alone to communicate progress, selection, or success.

