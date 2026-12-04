const http = require('node:http');

module.exports = function setupProxy(app) {
  app.use((request, response, next) => {
    if (request.path !== '/api' && !request.path.startsWith('/api/')) return next();
    if (!process.env.PORTFOLIO_API_PORT) {
      return response.status(503).json({ error: 'アカウントサーバーを起動してください。' });
    }

    const upstream = http.request({
      hostname: '127.0.0.1',
      port: process.env.PORTFOLIO_API_PORT,
      path: request.url,
      method: request.method,
      headers: request.headers,
    }, result => {
      response.writeHead(result.statusCode, result.headers);
      result.pipe(response);
    });
    upstream.setTimeout(15000, () => upstream.destroy());
    upstream.on('error', () => {
      if (response.headersSent) return response.destroy();
      response.status(502).json({ error: 'アカウントサーバーに接続できませんでした。' });
    });
    response.on('close', () => upstream.destroy());
    request.pipe(upstream);
  });
};
