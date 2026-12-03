import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'

export const runtime = 'nodejs'
export const maxDuration = 60

/**
 * GET /api/backup/sync — Sincronización off-site de copias de seguridad.
 *
 * Qué resuelve: las copias .gvm (cifradas AES-256) viven en Supabase Storage.
 * Este endpoint permite que un servidor LOCAL de GVM las descargue solo a su
 * disco externo (estrategia 3-2-1), sin exponer la base de datos ni la clave
 * de descifrado.
 *
 * Seguridad:
 * - Autenticación por un secreto propio (BACKUP_SYNC_SECRET), NO por sesión.
 *   Sin la variable de entorno configurada, responde 401 (cerrado por defecto).
 * - Solo LECTURA: devuelve enlaces firmados de descarga que CADUCAN en 15 min.
 * - La clave GVM_BACKUP_KEY no interviene aquí: las copias se descargan
 *   cifradas y se quedan cifradas en el disco local.
 */

const SIGNED_URL_TTL = 15 * 60 // 15 minutos

function isAuthorized(header: string | null): boolean {
  const secret = process.env.BACKUP_SYNC_SECRET
  if (!secret || !header) return false
  const expected = `Bearer ${secret}`
  // Comparación de longitud y luego byte a byte (evita fugas por tiempo).
  if (header.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < header.length; i++) {
    diff |= header.charCodeAt(i) ^ expected.charCodeAt(i)
  }
  return diff === 0
}

interface BackupRow {
  tenant_id: string
  file_path: string | null
  file_size_bytes: number | null
  record_count: number | null
  type: string | null
  status: string | null
  created_at: string
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request.headers.get('authorization'))) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  }

  const admin = createAdminClient()

  // Copias restaurables (con archivo) de todos los tenants, más recientes primero.
  const { data, error } = await admin
    .from('tenant_backups')
    .select('tenant_id, file_path, file_size_bytes, record_count, type, status, created_at')
    .eq('status', 'completed')
    .not('file_path', 'is', null)
    .order('created_at', { ascending: false })

  if (error) {
    console.error('[backup/sync] error al listar tenant_backups:', error.message)
    return NextResponse.json({ error: 'Error al listar las copias' }, { status: 500 })
  }

  const rows = (data ?? []) as BackupRow[]
  const paths = rows.map((r) => r.file_path).filter((p): p is string => !!p)

  if (paths.length === 0) {
    return NextResponse.json({
      generated_at: new Date().toISOString(),
      expires_in_seconds: SIGNED_URL_TTL,
      count: 0,
      backups: [],
    })
  }

  // Nombres de los tenants (para carpetas legibles en el log del servidor).
  const { data: tenantsData } = await admin.from('tenants').select('id, name')
  const tenantName = new Map<string, string>()
  for (const t of (tenantsData ?? []) as Array<{ id: string; name: string | null }>) {
    tenantName.set(t.id, t.name ?? t.id)
  }

  // Enlaces firmados (caducan en 15 min).
  const { data: signed, error: signErr } = await admin.storage
    .from('backups')
    .createSignedUrls(paths, SIGNED_URL_TTL)

  if (signErr) {
    console.error('[backup/sync] error al firmar URLs:', signErr.message)
    return NextResponse.json({ error: 'Error al generar los enlaces de descarga' }, { status: 500 })
  }

  const urlByPath = new Map<string, string>()
  for (const s of (signed ?? []) as Array<{ path: string | null; signedUrl: string | null; error: string | null }>) {
    if (s.path && s.signedUrl && !s.error) urlByPath.set(s.path, s.signedUrl)
  }

  const backups = rows
    .map((r) => ({
      path: r.file_path,
      name: r.file_path ? r.file_path.split('/').pop() : null,
      tenant_id: r.tenant_id,
      tenant_name: tenantName.get(r.tenant_id) ?? r.tenant_id,
      size_bytes: r.file_size_bytes,
      record_count: r.record_count,
      type: r.type,
      created_at: r.created_at,
      url: r.file_path ? urlByPath.get(r.file_path) ?? null : null,
    }))
    .filter((b) => b.url)

  return NextResponse.json({
    generated_at: new Date().toISOString(),
    expires_in_seconds: SIGNED_URL_TTL,
    count: backups.length,
    backups,
  })
}

/**
 * POST /api/backup/sync — "latido" del servidor local.
 *
 * El script local lo llama al TERMINAR una sincronización (disco accesible y
 * API accesible). La app guarda la marca de tiempo; si pasan varios días sin
 * latido, el dashboard dispara una alerta ("hace X días que no se respalda al
 * disco de GVM"). Así el respaldo off-site no puede fallar en silencio.
 */
export async function POST(request: NextRequest) {
  if (!isAuthorized(request.headers.get('authorization'))) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  }

  let body: { downloaded?: number; total?: number; failed?: number; host?: string; note?: string } = {}
  try {
    body = await request.json()
  } catch {
    body = {}
  }

  const toInt = (v: unknown): number | null => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.trunc(n) : null
  }

  const admin = createAdminClient()
  const { error } = await admin.from('offsite_backup_heartbeats').insert({
    synced_at: new Date().toISOString(),
    host: typeof body.host === 'string' ? body.host.slice(0, 120) : null,
    downloaded: toInt(body.downloaded),
    total: toInt(body.total),
    failed: toInt(body.failed),
    note: typeof body.note === 'string' ? body.note.slice(0, 300) : null,
  })

  if (error) {
    console.error('[backup/sync] error al registrar latido:', error.message)
    return NextResponse.json({ error: 'No se pudo registrar el latido' }, { status: 500 })
  }
  return NextResponse.json({ ok: true, recorded_at: new Date().toISOString() })
}
