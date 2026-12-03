import { FactusProvider, type ProviderSecrets } from './factusProvider';

/**
 * Único lugar donde se leen los secretos del proveedor tecnológico (EINVOICE_*).
 * Si no están todos configurados, devuelve null y la emisión cae al modo mock
 * (simulación), de modo que el entorno local/sin credenciales sigue funcionando.
 *
 * Variables (en Vercel / .env.local):
 *   EINVOICE_PROVIDER   = factus            (opcional; por defecto factus si hay credenciales)
 *   EINVOICE_API_URL    = https://api-sandbox.factus.com.co   (sandbox) | https://api.factus.com.co (prod)
 *   EINVOICE_CLIENT_ID, EINVOICE_CLIENT_SECRET, EINVOICE_USERNAME, EINVOICE_PASSWORD
 */
export function getEInvoiceProvider(): FactusProvider | null {
  const provider = (process.env.EINVOICE_PROVIDER || '').trim().toLowerCase();
  const secrets: ProviderSecrets = {
    apiUrl: process.env.EINVOICE_API_URL || null,
    clientId: process.env.EINVOICE_CLIENT_ID || null,
    clientSecret: process.env.EINVOICE_CLIENT_SECRET || null,
    username: process.env.EINVOICE_USERNAME || null,
    password: process.env.EINVOICE_PASSWORD || null,
  };
  const configured = !!(secrets.apiUrl && secrets.clientId && secrets.clientSecret && secrets.username && secrets.password);
  if (!configured) return null;                       // sin credenciales → mock
  if (provider && provider !== 'factus') return null; // otro PT aún no soportado
  try {
    return new FactusProvider(secrets);
  } catch {
    return null;
  }
}
