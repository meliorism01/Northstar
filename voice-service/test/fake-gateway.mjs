// Only used by the Java loopback test. No SDK, credentials, or outbound provider socket.
import { createGateway } from '../src/server.js';
let calls = 0;
const gateway = createGateway({
  mode: 'LIVE', account: 'default', secret: process.env.TEST_SECRET, ledgerPath: process.argv[2],
  provider: {
    async originate() { console.log('fake-origination-' + ++calls); },
    async present() { return false; },
  },
});
gateway.listen(0, '127.0.0.1', () => console.log(gateway.address().port));
