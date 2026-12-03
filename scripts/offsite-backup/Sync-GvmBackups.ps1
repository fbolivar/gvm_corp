<#
    Sync-GvmBackups.ps1
    --------------------------------------------------------------------------
    Descarga automáticamente las copias de seguridad (.gvm, cifradas AES-256)
    de GVM Corp desde la nube hacia un disco local, como copia off-site (3-2-1).

    - NO necesita la clave de descifrado: las copias quedan cifradas en el disco.
    - El único secreto que usa es BACKUP_SYNC_SECRET, leído de una variable de
      entorno de la MÁQUINA (no se escribe en este archivo).

    Programar con el Programador de tareas de Windows (ver la guía de instalación).
    Requiere PowerShell 5.1+ (incluido en Windows) y conexión a internet.
    --------------------------------------------------------------------------
#>

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
# Mostrar tildes correctamente en la consola (Windows PowerShell 5.1).
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

# ====================== CONFIGURACIÓN ======================
$ApiUrl           = 'https://app.bc-security.com/api/backup/sync'
$Destino          = 'H:\BACKUP GVM CORP'   # carpeta en el disco externo
$RetencionCopias  = 12                       # copias .gvm a conservar por empresa (0 = no borrar)
$RetencionLogDias = 180                      # días de logs a conservar
# El secreto se lee de una variable de entorno de la máquina (no va aquí):
$Secret = [Environment]::GetEnvironmentVariable('BACKUP_SYNC_SECRET', 'Machine')
# ==========================================================

# --- Preparar carpeta de logs ---
$logDir = Join-Path $Destino '_logs'
try { New-Item -ItemType Directory -Force -Path $logDir | Out-Null } catch {}
$logFile = Join-Path $logDir ("sync-{0}.log" -f (Get-Date -Format 'yyyy-MM-dd'))

function Write-Log([string]$msg) {
    $line = "{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
    Write-Output $line
    try { Add-Content -Path $logFile -Value $line -Encoding UTF8 } catch {}
}

Write-Log "=== Inicio sincronización off-site ==="

# --- Validaciones ---
if ([string]::IsNullOrWhiteSpace($Secret)) {
    Write-Log "ERROR: falta la variable de entorno BACKUP_SYNC_SECRET (de la máquina)."
    exit 1
}
if (-not (Test-Path $Destino)) {
    Write-Log "ERROR: no existe el destino '$Destino'. ¿El disco externo está conectado?"
    exit 1
}

# --- 1) Pedir la lista + enlaces firmados ---
try {
    $resp = Invoke-RestMethod -Uri $ApiUrl -Method Get -TimeoutSec 60 `
        -Headers @{ Authorization = "Bearer $Secret" }
} catch {
    Write-Log ("ERROR al consultar la API: {0}" -f $_.Exception.Message)
    exit 1
}

$total = [int]$resp.count
Write-Log ("La nube reporta $total copia(s) disponible(s).")

$descargadas = 0; $saltadas = 0; $fallidas = 0

foreach ($b in $resp.backups) {
    # Conserva la carpeta por empresa (ej. <tenantId>\archivo.gvm) para no mezclar.
    $rel       = ($b.path -replace '/', '\')
    $localPath = Join-Path $Destino $rel
    $localDir  = Split-Path $localPath -Parent
    try { New-Item -ItemType Directory -Force -Path $localDir | Out-Null } catch {}

    $esperado = [int64]($b.size_bytes)

    # Si ya existe con el mismo tamaño, se omite.
    if ((Test-Path $localPath) -and ($esperado -gt 0) -and ((Get-Item $localPath).Length -eq $esperado)) {
        $saltadas++
        continue
    }

    $tmp = "$localPath.part"
    try {
        Invoke-WebRequest -Uri $b.url -OutFile $tmp -TimeoutSec 600 -UseBasicParsing
        $size = (Get-Item $tmp).Length
        if ($size -lt 1) { throw "el archivo descargado está vacío" }
        if (($esperado -gt 0) -and ($size -ne $esperado)) {
            Write-Log ("ADVERTENCIA: tamaño distinto en {0} (local {1:N0} vs esperado {2:N0})" -f $b.name, $size, $esperado)
        }
        Move-Item -Force -Path $tmp -Destination $localPath
        $descargadas++
        Write-Log ("Descargado: {0}  ({1:N0} bytes)  [{2}]" -f $b.name, $size, $b.tenant_name)
    } catch {
        $fallidas++
        Write-Log ("ERROR al descargar {0}: {1}" -f $b.name, $_.Exception.Message)
        if (Test-Path $tmp) { try { Remove-Item -Force $tmp } catch {} }
    }
}

Write-Log ("Resumen: {0} nueva(s), {1} ya existía(n), {2} con error." -f $descargadas, $saltadas, $fallidas)

# --- 2) Retención local: conservar las últimas N por carpeta de empresa ---
if ($RetencionCopias -gt 0) {
    Get-ChildItem -Path $Destino -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -ne '_logs' } |
        ForEach-Object {
            $gvm = Get-ChildItem -Path $_.FullName -Filter *.gvm -ErrorAction SilentlyContinue |
                   Sort-Object LastWriteTime -Descending
            if ($gvm.Count -gt $RetencionCopias) {
                $gvm | Select-Object -Skip $RetencionCopias | ForEach-Object {
                    try { Remove-Item -Force $_.FullName; Write-Log ("Retención: eliminado {0}" -f $_.Name) } catch {}
                }
            }
        }
}

# --- 3) Limpieza de logs antiguos ---
try {
    Get-ChildItem -Path $logDir -Filter 'sync-*.log' -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$RetencionLogDias) } |
        Remove-Item -Force -ErrorAction SilentlyContinue
} catch {}

# --- 4) Latido a la aplicación (red de seguridad: alerta si deja de respaldar) ---
try {
    $hb = @{
        downloaded = $descargadas
        total      = $total
        failed     = $fallidas
        host       = $env:COMPUTERNAME
        note       = "ok"
    } | ConvertTo-Json -Compress
    Invoke-RestMethod -Uri $ApiUrl -Method Post -TimeoutSec 60 `
        -Headers @{ Authorization = "Bearer $Secret" } -ContentType 'application/json' -Body $hb | Out-Null
    Write-Log "Latido enviado a la aplicación."
} catch {
    Write-Log ("ADVERTENCIA: no se pudo enviar el latido a la app: {0}" -f $_.Exception.Message)
}

Write-Log "=== Fin ==="

# Código de salida: 0 = ok, 2 = terminó pero con descargas fallidas (para el Programador de tareas).
if ($fallidas -gt 0) { exit 2 } else { exit 0 }
