// index.js — vite-plugin-rho: `.rho` modules become their compiled
// wasm artifact (default export = the bytes, `url` = the asset path).
// The compile goes through the same embedded compiler generation the
// prettier plugin uses (rho.wasm under WASI) — byte-identical to
// `rho build`, never a second implementation.

'use strict';

const path = require('node:path');
const { buildSource } = require('../prettier-plugin-rho/rhowasm');

function rhoPlugin(options = {}) {
  let filter = /\.rho$/;
  if (options.include) {
    // minimal include filter: a regex or a string suffix
    filter = options.include instanceof RegExp
        ? options.include
        : new RegExp(options.include.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                     + '$');
  }
  return {
    name: 'vite-plugin-rho',
    enforce: 'pre',
    async transform(code, id) {
      if (!filter.test(id)) return null;
      const name = path.basename(id);
      const bytes = await buildSource(code, name);
      // emit as an asset; the module exports its URL
      const ref = this.emitFile({
        type: 'asset',
        name: name.replace(/\.rho$/, '.wasm'),
        source: bytes,
      });
      return {
        code: `export default import.meta.ROLLUP_FILE_URL_${ref};`,
        map: null,
      };
    },
  };
}

module.exports = { rhoPlugin };
module.exports.default = rhoPlugin;
