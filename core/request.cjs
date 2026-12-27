'use strict';
const { AsyncLocalStorage } = require('node:async_hooks');

// Keep the guard with the async call chain through the desktop typing delay.
// It must never be serialized into a panel, helper job or pipe reply.
const requests = new AsyncLocalStorage();

function checkRequest() {
  const context = requests.getStore();
  context?.check();
  return context;
}

module.exports = { requests, checkRequest };
