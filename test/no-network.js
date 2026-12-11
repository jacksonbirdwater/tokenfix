'use strict';
// Preloaded by the tests (node --require). Makes the process fail loudly if
// tokenfix ever loads a networking module or calls fetch.
const Module = require('module');
const BLOCKED = new Set(['net', 'http', 'https', 'http2', 'tls', 'dgram', 'dns', 'undici']);
const load = Module._load;
Module._load = function (request, ...rest) {
  const name = String(request).replace(/^node:/, '').split('/')[0];
  if (BLOCKED.has(name)) throw new Error(`tokenfix tried to load network module "${request}"`);
  return load.call(this, request, ...rest);
};
globalThis.fetch = () => {
  throw new Error('tokenfix tried to call fetch()');
};
globalThis.WebSocket = function () {
  throw new Error('tokenfix tried to open a WebSocket');
};
