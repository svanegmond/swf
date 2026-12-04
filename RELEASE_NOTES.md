# Release notes

## 2.0.0

- Remove the Cursor model transport.
- Update model selection, settings, workspace, and team behavior.
- Run `egress-router` as a separate project. The router source and its tests are no longer in this repo, and `npm run verify` no longer looks for them.
- Treat HTTP 407 from the router as a bad `SWF_EGRESS_KEY`. Startup stops instead of booting without the router.
- Remove host-specific deployment helpers and internal eval suites. `npm test` now builds and boots a fresh factory.
- Keep generic remote MCP setup in [Integrations](integrations/README.md).
