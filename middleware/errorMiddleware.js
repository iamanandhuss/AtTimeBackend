export function notFound(_req, res) {
  res.status(404).json({ message: 'API route not found' });
}

export function errorHandler(err, _req, res, _next) {
  const status = err.statusCode || (err.name === 'ValidationError' ? 400 : 500);
  const message = err.message || 'Internal server error';
  if (process.env.NODE_ENV !== 'test') {
    console.error(`[ERROR ${status}]`, message);
  }
  res.status(status).json({ message });
}
