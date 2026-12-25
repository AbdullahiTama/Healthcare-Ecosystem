# Festive trim (Christmas 2026)

A string of lights along the top of every CareHub and CareFind page, plus a "Merry Christmas" message for six seconds
when the app opens.

- **Component:** `packages/design-system/src/components/festive/FestiveTrim.jsx`, mounted once in each app
  (`apps/carehub/src/App.jsx`, `RoutesWithKey` in `apps/carefind/src/main.jsx`).
- **End:** `CHRISTMAS_ENDS_AT`, midnight at the end of 26 December 2026 (WAT). Open tabs check every minute and take it
  down; no deploy is needed.
- **Left out:** business websites served by CareFind (`/site/*` and their own hosts), printed pages, and the greeting on
  `/emergency`.
- **Accessibility:** decorative lights are `aria-hidden`, take no clicks, and stay still under reduced motion.
- **Security:** no data access, network requests or stored state.
- **Tests:** `apps/carefind/src/components/__tests__/FestiveTrim.test.jsx` (shown, greeting timing, end in an open tab,
  nothing after the end).
- **Cleanup:** after 26 December the component, its two mounts, the test and this note can be deleted.
