// Replaces the `debug` package in the committed runtime bundle.
//
// `debug` arrives through agent-base, https-proxy-agent and follow-redirects.
// Its Node entry lists every environment variable at load to find DEBUG_*
// options. A process holding Slack tokens has no reason to do that, and the
// bridge never uses the output, so the bundle gets loggers that do nothing.
// scripts/build-runtime.mjs aliases `debug` to this file.
function createDebug() {
  const log = () => {}
  log.enabled = false
  return log
}

module.exports = createDebug
