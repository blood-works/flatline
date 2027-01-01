---
name: flatline-frontend-design
description: Design or review Flatline’s public portal, documentation, performance evidence and simulation UI. Use for page hierarchy, brand, diagrams, responsive CSS, accessibility and visual QA in apps/web/.
---

# Flatline frontend design

Use [VesselJS](../vesseljs/SKILL.md) alongside this skill for implementation. Check `apps/web/app/layout.tsx` for the shared navigation and `apps/web/app/page.tsx` for the current entry point before proposing new routes.

## Give each reader a useful next step

- A first visit to `/` should explain what survives a worker crash and what still needs a human decision. Explain how a team can use Blood to inspect a business rule and Flatline to resume a workflow after a crash. Use a concrete example such as a payment with a missing reply. Point readers towards a demonstration or a runnable example in `/docs`.
- Critical infrastructure engineers need to inspect the failure path, check the API at `/docs/api-reference` and reproduce the evidence. Keep the machine-readable `/llms.txt` discoverable. Preserve useful deep links when changing navigation.
- For a prospective sponsor, connect a specific engineering gap to a proposed deliverable and how it could be verified. Use a confirmed contact or sponsorship destination. Never invent endorsements, customer logos, certifications or funding commitments.

## Use Flatline’s visual language

Inspect [the repository artwork](../../../assets/flatline-github.png). Its red pulse, near-black ground and warm white lettering identify Flatline. The artwork includes copy, so check crops and avoid duplicating the headline. Use the project’s assets and extend `apps/web/src/styles/tokens.css`, `global.css` and nearby component CSS. Keep brand red distinct from fault states through labels and symbols.

Write in plain British English. Aim for the clarity of an institutional engineering report. Let headings, aligned figures, white space and captions establish the hierarchy. Keep the Public Sans typography, pulse, river and layered illustrations recognisable. Use live data, state changes and concrete examples to explain the product. Skip decorative eyebrows, repeated card shells, jargon and unrelated military scenarios.

## Make every diagram and number accountable

- Trace arrows to actual transitions or data in `apps/web/src/engine/contracts.ts` and the relevant implementation. A lost in-flight result can enter `UnknownOutcome` and requires explicit reconciliation. Never draw an automatic retry from that state.
- Keep statecharts inline with their explanation and counters. Preserve the flow of the animation and the reduced-motion result. Label the data source, explain what each location represents and let the reader follow an event to its consequence. Distinguish illustrative traffic from measured activity. Keep the selected event and outcome readable outside the canvas, including when WebGL is unavailable.
- Check performance claims against `apps/bench/benches.blood` and recorded results. Give the operation, unit, statistic, sample count, hardware, version and reproduction command. Separate native microbenchmarks, simulation counts and browser timings. Keep limitations beside the result. Label historical runs and retain the Blood pre-alpha caveat.

## Check the rendered result

- Compare screenshots at desktop and phone widths, for example 1440 × 900 and 390 × 844. At 320 px check navigation, captions, controls and table overflow. Keep wide code and data scrollable within their own regions. Check keyboard focus, reduced motion and touch scrolling past the canvas.
- Open `/docs` and a deep API link directly with JavaScript disabled. Verify navigation, examples and any performance tables remain readable. Preserve the zero initial JS budgets for both docs patterns in `apps/web/vessel.config.json`. Follow the [portal checks](../../../docs/vessel.md) for changed routes.
- Follow [Flatline Layout QA](../flatline-layout-qa/SKILL.md) for responsive checks. For simulation changes compare loading, running, reduced-motion and unavailable states. Check that the visitor can explain the last event from the display. Report observed issues with the route, viewport and evidence, and identify untested states.
