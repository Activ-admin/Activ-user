export default async function handler(req, res) {
  const [pathname, search] = (req.url || '').split('?');
  const fromUrl = pathname.replace(/^\/api\/website\/?/, '');
  const fromQuery = Array.isArray(req.query?.path)
    ? req.query.path.join('/')
    : (req.query?.path || '');
  const rawPath = fromUrl && !fromUrl.includes('[...path]') ? fromUrl : fromQuery;
  const query = search && !search.startsWith('path=') ? `?${search}` : '';
  const targetUrl = `http://103.192.199.156:8080/api/api/${rawPath}${query}`;

  const headers = {
    'Content-Type': req.headers['content-type'] || 'application/json',
  };
  if (req.headers.authorization) {
    headers.Authorization = req.headers.authorization;
  }

  const fetchOptions = {
    method: req.method,
    headers,
  };

  if (req.method !== 'GET' && req.method !== 'HEAD' && req.body !== undefined) {
    fetchOptions.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
  }

  const upstream = await fetch(targetUrl, fetchOptions);
  const text = await upstream.text();
  res.status(upstream.status);
  res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
  res.send(text);
}
