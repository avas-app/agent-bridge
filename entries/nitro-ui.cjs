'use strict'

// NitroUI's bundler inlines NODE_ENV and drops the dead branch, so a release
// bundle never includes the bridge, the same way react/index.js works.
if (process.env.NODE_ENV === 'production') {
  module.exports = require('../dist/noop/nitro-ui.cjs')
} else {
  module.exports = require('../dist/nitro-ui/index.cjs')
}
