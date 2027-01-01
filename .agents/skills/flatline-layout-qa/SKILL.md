---
name: flatline-layout-qa
description: Measure and fix visual inconsistencies in Flatline’s Vessel portal. Use for collapsed section spacing, misaligned columns, shifting metrics, mobile wrapping, crowded navigation and before/after visual checks across routes.
---

# Flatline layout review

Use a local preview of the current checkout. Follow [the portal guide](../../../docs/vessel.md) and keep screenshots outside the repository. A live Railway page can be a different revision. Record the route, viewport, data state and motion setting for comparison.

## Inspect the composition

- Trace the left and right edges of the wordmark, page title, section headings, body and footer against `.size` in [global CSS](../../../apps/web/src/styles/global.css). Artwork and full-width backgrounds may deliberately extend beyond it. Check both the narrowest width and the max-width container.
- Compare the gaps inside a group with the gaps between groups. Measure the previous bottom and next top in the rendered layout. Inspect both neighbours for compounded margins, negative offsets, unpadded section backgrounds and grid items that stretch an underline. Fix the owning container. Use [shared tokens](../../../apps/web/src/styles/tokens.css) for repeated roles. Keep dense controls distinct from editorial sections.
- Inspect section joins, heading wraps, paragraph measure, control baselines, focus outlines, and where a two-column layout changes reading order. When an action wraps alone, adjust its label or regroup it before shrinking the type. Check at the actual breakpoint and either side of it.

## Check for repeated patterns

View the full page alongside its neighbours. A second large statistics strip, an identical pair of links on each example, repeated titles above code and rows of grey panels can overwhelm the work itself. Lead with the chart, rule or decision. Put measurements beside the method, keep a single obvious next action and link related concepts in the text. Use the Flatline artwork and solid brand colours.

Review automated design flags against the actual element. A time series may use dozens of gradient fills, the Academy has an ordered curriculum, and disclosures can keep long technical extracts optional. Preserve those when they help the reader. Check stale and reconnected data as well as the first screen. A score alone cannot establish a good composition.

## Verify with a browser

Compare the affected routes at 1440, 768, 390 and 320 CSS pixels. Include a neighbouring route using the same component. Check for page overflow, clipped labels, reordering, tap areas, zoom, keyboard access and reduced motion. Scroll to lazy diagrams before judging them. Code and data tables can scroll within their own regions.

For a first pass, run the bundled [Taste browser check](../design-taste-frontend/scripts/look.mjs) from a temporary directory against a trusted local preview. Substitute the actual port and path.

```sh
look="$PWD/.agents/skills/design-taste-frontend/scripts/look.mjs"
out="$(mktemp -d)"
(cd "$out" && node "$look" http://127.0.0.1:3000/statecharts --kind software --edges)
```

Review the screenshots at reading size. The tool can flag intentional full-bleed artwork. Confirm each finding visually and inspect the rendered bounding boxes. On an animated surface, repeat with motion enabled.

- **Home and live simulations** — Check connecting, reporting and offline states. Compare large counts, zero and missing readings. Check that legends and controls stay put as values change. Keep signals, units and sample age accurate.
- **Statecharts** — Follow a transition through failure and recovery. Keep the explanation, counters and fallback readable. Preserve manual reconciliation for unknown outcomes.
- **Guides and catalogue** — Check deep links, native disclosures, long identifiers and direct navigation with JavaScript disabled. Keep the [initial JS budgets](../../../apps/web/vessel.config.json).

Run the relevant checks in the portal guide. Report what changed, which widths and states were observed, and any gaps in verification.
