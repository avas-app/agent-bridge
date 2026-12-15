'use strict'

// For a bundler that picks the CommonJS file: a production build gets the
// stub. ESM bundlers use the "production" export condition instead.
if (process.env.NODE_ENV === 'production') {
  module.exports = require('../dist/noop/web.cjs')
} else {
  module.exports = require('../dist/web/index.cjs')
}
