const { Readable } = require('node:stream');

function createWebHandler(handleRequest) {
  return async (request, address) => {
    const url = new URL(request.url);
    const incoming = request.body ? Readable.fromWeb(request.body) : Readable.from([]);
    incoming.url = url.pathname + url.search;
    incoming.method = request.method;
    incoming.headers = { ...Object.fromEntries(request.headers), host: url.host };
    incoming.socket = { remoteAddress: address };

    const headers = new Headers();
    let status = 200;
    let response;
    const outgoing = {
      destroyed: false,
      setHeader(name, value) {
        headers.set(name, String(value));
      },
      writeHead(code, values = {}) {
        status = code;
        for (const [name, value] of Object.entries(values)) this.setHeader(name, value);
        return this;
      },
      end(body) {
        response = new Response(request.method === 'HEAD' ? null : body ?? null, { status, headers });
      },
    };
    await handleRequest(incoming, outgoing);
    return response ?? new Response(null, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  };
}

module.exports = { createWebHandler };
