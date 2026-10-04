// index.js — prettier-plugin-rho: canonical rho formatting inside
// prettier, byte-identical to `rho fmt` (the acceptance law). The
// whole document is one node: rho's printer IS canonical — there is
// no prettier-side formatting decision to make.

'use strict';

const { fmtSource } = require('./rhowasm');

const languages = [
  {
    name: 'rho',
    parsers: ['rho'],
    extensions: ['.rho'],
    interpreters: [],
    vscodeLanguageIds: ['rho'],
  },
];

function locStart() {
  return 0;
}

function locEnd(node) {
  return node.text.length;
}

// parse returns a promise? prettier parsers are sync — so the module
// pre-warms and formats per-call cannot be async. Prettier supports
// async printers via preprocess: we format in `preprocess`, print the
// preformatted text verbatim.
function parse(text) {
  return { text };
}

async function preprocess(text) {
  return fmtSource(text, 'prettier-input.rho');
}

const printers = {
  rho: {
    print(path) {
      return path.node.text ?? path.getValue();
    },
  },
};

// preprocess receives the AST when parsers ran — hook it so the
// async fmt runs before printing (prettier awaits preprocess)
module.exports = {
  languages,
  parsers: {
    rho: {
      parse,
      astFormat: 'rho',
      locStart,
      locEnd,
      preprocess: async (text) => preprocess(text),
    },
  },
  printers,
};
