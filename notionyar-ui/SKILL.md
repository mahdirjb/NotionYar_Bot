---
name: notionyar-ui
description: Apply the NotionYar design system to Teleplay or another project when asked to reuse NotionYar styling, themes, RTL controls or per-tab colors. Use for requests such as «تم نوشن‌یار را روی این پروژه اعمال کن».
---

# NotionYar UI

Read [DESIGN.md](assets/DESIGN.md) and inspect [the working example](assets/demo.html) alongside the target project's router, styling entry point, settings and existing theme provider.

- Map the requested screens to the target’s actual routes and components. In Teleplay keep media artwork, playback controls, progress, player gestures, shortcuts, state and accessibility intact. Use the demo library only as a visual example.
- For web projects copy the runtime files listed in DESIGN.md into the target's existing static asset pipeline. Use portable paths and keep licenses. Scope the CSS to the chosen root and include any overlay portal hosts in the theme. Reuse existing icons, fonts and framework controls when they provide equivalent behavior.
- For an existing theme provider or native project translate the color pairs from themes.css and geometry from tokens.css into that provider. Keep a single source of theme state. Use stable route IDs and a project-specific preference key. Honor existing preferences, account boundaries and system mode.
- Apply the shared design to navigation, dialogs, settings, empty and error states within scope. Preserve semantic status colors. Use the product's language and direction. In Persian keep mixed-direction codes and time values isolated.
- Verify normal navigation, per-tab overrides and reset after reload. Check narrow and desktop widths, long labels, focus, contrast, reduced motion and modal dismissal. Run target tests and describe any unverified device behavior.
