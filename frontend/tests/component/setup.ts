// Outside a test's own fake API, a request fails instead of reaching the network.
globalThis.fetch = () => Promise.reject(new TypeError('Component tests have no network.'))

// jsdom has no layout, but the Radix components observe element sizes.
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
