// Async job endpoints are specified but not built in this prototype.
export default function handler(req, res) {
  res.status(501).json({ error: { code: 'NOT_IMPLEMENTED', message: 'Async jobs (POST /v1/quantum/exposure/jobs, GET /v1/quantum/exposure/jobs/{id}) are specified but not built in this prototype. Use POST /v1/quantum/exposure.' } });
}
