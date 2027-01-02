// A page gets its addresses from /config.js before anything else runs, and the
// shared reader refuses to start without them. Tests that render a page get
// these; no address here can exist. Tests without a page get none.
if (typeof window !== 'undefined') {
  ;(globalThis as { __CLOISTR_CONFIG__?: object }).__CLOISTR_CONFIG__ ??= {
    relayUrl: 'wss://relay.test.invalid',
    blossomUrl: 'https://blossom.test.invalid',
    discoveryUrl: 'https://discover.test.invalid',
    signerUrl: 'https://signer.test.invalid',
    environment: 'test',
  }
}
