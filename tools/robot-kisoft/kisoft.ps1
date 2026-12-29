# Robot de KiSoft (KNAPP KiSoft NAVIGATOR, aplicativo de escritorio WPF): descarga Load units, Top articles y OSR Capacity
# (grilla «Aisle capacity») a sus carpetas de C:\CENCOSUD\Warehouse_Capacity. Lo lanza el Centro de control (Administración → Robots).
# Usa la automatización de Windows (UI Automation): presiona botones y escribe en campos sin mover el mouse.
#
# Botones permitidos (lista cerrada): pestañas, «Reload», «…» → «Export to CSV» y la ventana «Save file as».
# NUNCA se presiona «Retrieval» ni el ⬇ del panel de filtros (guarda el filtro como plantilla).
# Si KiSoft no está abierto, lo abre y entra con KISOFT_USUARIO / KISOFT_CLAVE / KISOFT_PROVIDER / KISOFT_SERVER (backend/.env).
#
# Uso: powershell -File kisoft.ps1 pasada   (los 3 reportes)  ·  kisoft.ps1 probar  (solo revisa la sesión y las pestañas)
param([string]$Modo = 'pasada')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class KW {
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string t);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
  // hijos visibles de una ventana: [handle, clase, texto, arriba, izquierda]
  public static System.Collections.Generic.List<object[]> Hijos(IntPtr p) {
    var l = new System.Collections.Generic.List<object[]>();
    EnumChildWindows(p, (h, x) => { if (IsWindowVisible(h)) { var c = new System.Text.StringBuilder(256); var t = new System.Text.StringBuilder(256); GetClassName(h, c, 256); GetWindowText(h, t, 256); RECT r; GetWindowRect(h, out r); l.Add(new object[] { h, c.ToString(), t.ToString(), r.T, r.L }); } return true; }, IntPtr.Zero);
    return l;
  }
}
"@
$A = [System.Windows.Automation.AutomationElement]; $TS = [System.Windows.Automation.TreeScope]; $CT = [System.Windows.Automation.ControlType]
$EXE = if ($env:KISOFT_EXE) { $env:KISOFT_EXE } else { 'C:\CENCOSUD\KiNavigator5.exe' }
$BASE = if ($env:KISOFT_CARPETA) { $env:KISOFT_CARPETA } else { 'C:\CENCOSUD\Warehouse_Capacity' }

function Log($t) { [Console]::WriteLine("$(Get-Date -Format 'HH:mm:ss') $t") }   # directo a la consola: no se mezcla con lo que devuelven las funciones
function Cond($p, $v) { New-Object System.Windows.Automation.PropertyCondition($p, $v) }
function Y($a, $b) { New-Object System.Windows.Automation.AndCondition($a, $b) }
function Falla($t) { throw $t }   # dentro de un reporte lo captura Paso; fuera (inicio de sesión, etc.) lo captura el trap
trap { Log "⚠ $($_.Exception.Message)"; exit 1 }
function Esperar($bloque, $seg = 30) { for ($i = 0; $i -lt $seg * 2; $i++) { $r = & $bloque; if ($r) { return $r }; Start-Sleep -Milliseconds 500 }; return $null }

# ---------- sesión ----------
function VentanaPrincipal { $p = Get-Process -Name KiNavigator5 -ErrorAction SilentlyContinue | Select-Object -First 1; if (-not $p) { return $null }
  $A::RootElement.FindFirst($TS::Children, (Y (Cond $A::ProcessIdProperty $p.Id) (Cond $A::AutomationIdProperty 'KiMainWindowView'))) }

function Entrar {
  if (-not $env:KISOFT_USUARIO -or -not $env:KISOFT_CLAVE) { Falla 'KiSoft no está abierto y faltan KISOFT_USUARIO / KISOFT_CLAVE en backend/.env.' }
  if (-not (Test-Path $EXE)) { Falla "No encuentro KiSoft en $EXE." }
  # ventana «KiSoft NAVIGATOR Login» (WinForms): si ya está abierta se usa esa; si no, se abre KiSoft
  $buscarLogin = { $A::RootElement.FindFirst($TS::Children, (Cond $A::NameProperty 'KiSoft NAVIGATOR Login')) }
  $login = & $buscarLogin
  if (-not $login) {
    Log "KiSoft no está abierto: lo abro e inicio sesión como «$($env:KISOFT_USUARIO)»…"
    Start-Process -FilePath $EXE -WorkingDirectory (Split-Path $EXE) | Out-Null
    $login = Esperar $buscarLogin 90
    if (-not $login) { Falla 'No apareció la ventana de inicio de sesión de KiSoft.' }
    Start-Sleep -Seconds 2
  } else { Log "La ventana de inicio de sesión de KiSoft ya está abierta: entro como «$($env:KISOFT_USUARIO)»…" }
  # campos de texto de arriba hacia abajo: User, Password, Provider (Server es una lista y ya trae el servidor)
  # controles de la ventana (WinForms): nombre y clase desde la automatización de Windows; se manejan por su handle
  $raw = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $hijos = @(); $e = $raw.GetFirstChild($login)
  if ($e -and $e.Current.ClassName -eq $login.Current.ClassName -and $e.Current.Name -eq $login.Current.Name) { $e = $raw.GetFirstChild($e) }   # ventana interna con el mismo nombre
  while ($e) { $c = $e.Current; $hijos += ,@([IntPtr]$c.NativeWindowHandle, $c.ClassName, $c.Name, $c.BoundingRectangle.Y, $c.BoundingRectangle.X); $e = $raw.GetNextSibling($e) }
  $eds = @($hijos | Where-Object { $_[1] -match '\.EDIT\.' } | Sort-Object { $_[3] })
  if ($eds.Count -lt 2) { Falla "La ventana de inicio de sesión no tiene los campos esperados ($($eds.Count) campos)." }
  $valores = @($env:KISOFT_USUARIO, $env:KISOFT_CLAVE, $env:KISOFT_PROVIDER)
  for ($i = 0; $i -lt [Math]::Min(3, $eds.Count); $i++) { if ($i -eq 2 -and -not $valores[2]) { continue }; [KW]::SendMessage([IntPtr]$eds[$i][0], 0x000C, [IntPtr]::Zero, [string]$valores[$i]) | Out-Null }
  $srv = $hijos | Where-Object { $_[1] -match '\.COMBOBOX\.' } | Select-Object -First 1
  if ($env:KISOFT_SERVER -and $srv -and $srv[2] -ne $env:KISOFT_SERVER) { Log "  (el servidor de la ventana es «$($srv[2])»; se esperaba «$($env:KISOFT_SERVER)»)" }
  $ok = $hijos | Where-Object { $_[1] -match '\.BUTTON\.' -and $_[2] -eq 'Ok' } | Select-Object -First 1
  if (-not $ok) { Falla 'No encontré el botón «Ok» del inicio de sesión.' }
  [KW]::PostMessage([IntPtr]$ok[0], 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null   # BM_CLICK
  $w = Esperar { VentanaPrincipal } 120
  if (-not $w) { Falla 'KiSoft no abrió su ventana principal después del inicio de sesión (¿usuario o clave?).' }
  Log '✔ Sesión iniciada en KiSoft'
  Start-Sleep -Seconds 5
  return $w
}

# ---------- pasos permitidos ----------
function Modal($w) { $w.FindFirst($TS::Children, (Cond $A::ControlTypeProperty $CT::Window)) }
function SinVentanas($w, $donde) { $m = Modal $w; if ($m) { Falla "Apareció la ventana «$($m.Current.Name)» $donde. Me detengo sin presionar nada; revísala en KiSoft." } }

function Pestana($w, $nombre) {
  $t = $w.FindAll($TS::Descendants, (Cond $A::AutomationIdProperty 'TitleTextBlock')) | Where-Object { $_.Current.Name.Trim() -eq $nombre } | Select-Object -First 1
  if (-not $t) { Falla "No está abierta la pestaña «$nombre» en KiSoft. Ábrela una vez (queda guardada) y vuelve a ejecutar." }
  [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($t).GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
  $d = Esperar { $w.FindAll($TS::Descendants, (Cond $A::AutomationIdProperty 'KiDialogView')) | Where-Object { $_.Current.BoundingRectangle.Width -gt 0 } | Select-Object -First 1 } 20
  if (-not $d) { Falla "No se mostró la pantalla «$nombre»." }
  Start-Sleep -Seconds 1
  return $d
}

function Reload($w, $d, $nombre, [switch]$Abajo) {
  $b = $d.FindAll($TS::Descendants, (Cond $A::HelpTextProperty 'Reload')) | Where-Object { $_.Current.ControlType -eq $CT::Button -and $_.Current.BoundingRectangle.Width -gt 0 } | Sort-Object { $_.Current.BoundingRectangle.Y } | Select-Object -First 1
  if ($Abajo) { $b = $d.FindAll($TS::Descendants, (Cond $A::HelpTextProperty 'Reload')) | Where-Object { $_.Current.ControlType -eq $CT::Button -and $_.Current.BoundingRectangle.Width -gt 0 } | Sort-Object { $_.Current.BoundingRectangle.Y } | Select-Object -Last 1 }
  if (-not $b) { Falla "No encontré «Reload» en «$nombre»." }
  if (-not $b.Current.IsEnabled) { Falla "«Reload» está desactivado en «$nombre» (¿hay filtros cambiados sin aplicar?)." }
  $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  Log "  Reload"
  Start-Sleep -Seconds 4
  SinVentanas $w "después de Reload en «$nombre»"
}

function Exportar($w, $d, $nombre, $carpeta, $prefijo, [switch]$Abajo) {
  # solo los «…» visibles: KiSoft deja otros ocultos que conservan su posición (en Load units hay 9 y solo 2 se ven)
  $tres = @($d.FindAll($TS::Descendants, (Cond $A::AutomationIdProperty 'PART_ToggleButton')) | Where-Object { -not $_.Current.IsOffscreen -and $_.Current.BoundingRectangle.Height -gt 0 -and $_.Current.BoundingRectangle.Width -lt 100000 } | Sort-Object { $_.Current.BoundingRectangle.Y }, { $_.Current.BoundingRectangle.X })
  if (-not $tres.Count) { Falla "No encontré el botón «…» en «$nombre»." }
  $b = if ($Abajo) { $tres[-1] } else { $tres[0] }
  $tp = $b.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
  if ($tp.Current.ToggleState -eq 'On') { $tp.Toggle(); Start-Sleep -Milliseconds 600 }
  $tp.Toggle()
  $proc = (Get-Process -Name KiNavigator5 | Select-Object -First 1).Id
  $t = Esperar { $A::RootElement.FindFirst($TS::Descendants, (Y (Cond $A::ProcessIdProperty $proc) (Cond $A::NameProperty 'Export to CSV'))) } 6
  if (-not $t) { Falla "El menú «…» de «$nombre» no muestra «Export to CSV»." }
  $item = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($t)
  # se presiona en otro hilo: la ventana de guardado es modal y el llamado puede quedar esperando
  $ps = [PowerShell]::Create(); [void]$ps.AddScript({ param($o) $o.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }).AddArgument($item); $null = $ps.BeginInvoke()
  $sv = $null; $otra = $null
  for ($i = 0; $i -lt 240 -and -not $sv -and -not $otra; $i++) { Start-Sleep -Milliseconds 500; $m = Modal $w; if ($m) { if ($m.Current.Name -eq 'Save file as') { $sv = $m } else { $otra = $m } } }
  if ($otra) { Falla "Al exportar «$nombre» apareció «$($otra.Current.Name)». Me detengo sin presionar nada." }
  if (-not $sv) { Falla "No apareció la ventana para guardar «$nombre»." }
  if (-not (Test-Path -LiteralPath $carpeta)) { New-Item -ItemType Directory -Force -Path $carpeta | Out-Null }
  $destino = Join-Path $carpeta "$($prefijo)_$(Get-Date -Format 'yyyy-MM-dd_HHmm').csv"
  $h = [IntPtr]$sv.Current.NativeWindowHandle
  $ed = [KW]::FindWindowEx([KW]::FindWindowEx([KW]::GetDlgItem($h, 1148), [IntPtr]::Zero, 'ComboBox', $null), [IntPtr]::Zero, 'Edit', $null)
  if ($ed -eq [IntPtr]::Zero) { Falla 'No encontré el campo del nombre en la ventana de guardado.' }
  if (Test-Path -LiteralPath $destino) { Remove-Item -LiteralPath $destino -Force }
  [KW]::SendMessage($ed, 0x000C, [IntPtr]::Zero, $destino) | Out-Null
  [KW]::PostMessage($h, 0x0111, [IntPtr]1, [IntPtr]::Zero) | Out-Null       # IDOK = Guardar
  $ok = Esperar { Test-Path -LiteralPath $destino } 180
  if (-not $ok) { Falla "KiSoft no guardó «$destino»." }
  # espera a que el tamaño deje de cambiar (KiSoft deja el archivo abierto, pero termina de escribir en segundos)
  $prev = -1; for ($i = 0; $i -lt 60; $i++) { $len = (Get-Item -LiteralPath $destino).Length; if ($len -gt 0 -and $len -eq $prev) { break }; $prev = $len; Start-Sleep -Seconds 1 }
  Log "  ✔ $nombre → $destino ($([math]::Max(1, [math]::Round((Get-Item -LiteralPath $destino).Length / 1KB))) KB)"
  SinVentanas $w "después de guardar «$nombre»"
}

function ValorDe($e) { try { $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value } catch { '' } }
function Poner($e, $v) { $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue([string]$v) }

# Top articles: «Top» vacío y sin marcar (si no, exporta solo los primeros N) y from = hoy 0:00, to = hoy 23:59
function PrepararTopArticles($d) {
  $cas = @($d.FindAll($TS::Descendants, (Cond $A::ControlTypeProperty $CT::CheckBox)) | Where-Object { $_.Current.BoundingRectangle.Width -gt 0 } | Sort-Object { $_.Current.BoundingRectangle.Y }, { $_.Current.BoundingRectangle.X })
  $pk = @($d.FindAll($TS::Descendants, (Cond $A::ClassNameProperty 'KiDatePicker')) | Where-Object { $_.Current.BoundingRectangle.Width -gt 0 } | Sort-Object { $_.Current.BoundingRectangle.Y })
  if ($pk.Count -lt 2 -or -not $cas.Count) { Falla 'No encontré los filtros Top / from / to de Top articles (¿el panel de filtros está cerrado?).' }
  # la fila «Top» es la que está sobre el selector de fecha «from»: su casilla y su campo de valor
  $yTop = ($cas | Where-Object { $_.Current.BoundingRectangle.Y -lt $pk[0].Current.BoundingRectangle.Y - 10 } | Select-Object -Last 1)
  if ($yTop) {
    $y = $yTop.Current.BoundingRectangle.Y
    $ed = $d.FindAll($TS::Descendants, (Cond $A::AutomationIdProperty 'PART_Editor')) | Where-Object { [math]::Abs($_.Current.BoundingRectangle.Y - $y) -lt 15 -and $_.Current.BoundingRectangle.Width -gt 0 } | Select-Object -First 1
    if ($ed -and (ValorDe $ed) -ne '') { Poner $ed '' }
    $tp = $yTop.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern); if ($tp.Current.ToggleState -ne 'Off') { $tp.Toggle() }
    Log "  Top: vacío y sin marcar"
  }
  $hoy = Get-Date -Format 'dd-MM-yyyy'
  Poner $pk[0] "$hoy 0:00:00"; Start-Sleep -Milliseconds 400
  Poner $pk[1] "$hoy 23:59:00"; Start-Sleep -Milliseconds 600
  # el campo de hora de cada fila no siempre toma la hora del selector: se pone directo
  foreach ($par in @(@($pk[0], '0:00'), @($pk[1], '23:59'))) {
    $y = $par[0].Current.BoundingRectangle.Y
    $h = $d.FindAll($TS::Descendants, (Cond $A::AutomationIdProperty 'PART_Editor')) | Where-Object { [math]::Abs($_.Current.BoundingRectangle.Y - $y) -lt 12 -and $_.Current.BoundingRectangle.Width -gt 0 -and $_.Current.BoundingRectangle.Width -lt 60 } | Select-Object -First 1
    if ($h -and (ValorDe $h) -ne $par[1]) { Poner $h $par[1]; Start-Sleep -Milliseconds 400 }
  }
  $f0 = ValorDe $pk[0]; $f1 = ValorDe $pk[1]
  if ($f0 -notlike "$hoy 0:00*" -or $f1 -notlike "$hoy 23:59*") { Falla "Las fechas de Top articles no quedaron en hoy (from '$f0', to '$f1')." }
  Log "  Fechas: $f0 → $f1"
}

# filtro que KiSoft tiene aplicado de verdad: lo muestra la descripción de la pestaña («Top articles (from equal to …) and …»)
function FiltroAplicado($w, $nombre) {
  $t = $w.FindAll($TS::Descendants, (Cond $A::AutomationIdProperty 'TitleTextBlock')) | Where-Object { $_.Current.Name.Trim() -eq $nombre } | Select-Object -First 1
  if ($t) { [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($t).Current.HelpText } else { '' }
}

# abre una pantalla desde la página «Open dialog» (la que KiSoft muestra al iniciar sesión): botón interno de la entrada, sin mouse
$RUTAS = @{ 'Load units' = 'KiSoft SRC > OSR1 > Master data*'; 'Top articles' = 'KiSoft SRC > OSR1 > Operational information system*'; 'OSR Capacity' = 'KiSoft SRC > OSR1 > Operational information system*' }
function AbrirDesdeOpenDialog($w, $nombre) {
  $raw = [System.Windows.Automation.TreeWalker]::RawViewWalker
  foreach ($it in $w.FindAll($TS::Descendants, (Cond $A::ClassNameProperty 'ListBoxItem'))) {
    $nom = ''; $ruta = ''; $boton = $null; $pila = New-Object System.Collections.Stack; $pila.Push($it)
    while ($pila.Count) { $x = $pila.Pop(); $c = $raw.GetFirstChild($x); while ($c) { $cc = $c.Current
        if ($cc.ControlType -eq $CT::Text) { if ($cc.AutomationId -eq 'DialogPath') { $ruta = $cc.Name } elseif (-not $nom) { $nom = $cc.Name; $boton = $raw.GetParent($c) } }
        $pila.Push($c); $c = $raw.GetNextSibling($c) } }
    if ($nom -eq $nombre -and $ruta -like $RUTAS[$nombre] -and $boton) {
      $boton.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
      $ok = Esperar { $w.FindAll($TS::Descendants, (Cond $A::AutomationIdProperty 'TitleTextBlock')) | Where-Object { $_.Current.Name.Trim() -eq $nombre } } 30
      if ($ok) { Log "  ✔ Abrí «$nombre» desde «Open dialog»"; Start-Sleep -Seconds 3; return $true }
    }
  }
  return $false
}

function Pestanas($w) { @($w.FindAll($TS::Descendants, (Cond $A::AutomationIdProperty 'TitleTextBlock')) | ForEach-Object { $_.Current.Name.Trim() }) }

# ---------- programa ----------
$w = VentanaPrincipal
if ($w) { Log 'KiSoft ya está abierto: uso esa sesión.' } else { $w = Entrar }
SinVentanas $w 'al empezar'
$REPORTES = @('Load units', 'Top articles', 'OSR Capacity')
$faltan = @($REPORTES | Where-Object { (Pestanas $w) -notcontains $_ })
if ($faltan.Count -and (Pestanas $w) -contains 'Open dialog') {
  # «Open dialog» se reemplaza al abrir una pantalla: se abre una sola (Top articles primero)
  $una = if ($faltan -contains 'Top articles') { 'Top articles' } else { $faltan[0] }
  try { if (AbrirDesdeOpenDialog $w $una) { $faltan = @($REPORTES | Where-Object { (Pestanas $w) -notcontains $_ }) } } catch { Log "⚠ No pude abrir «$una»: $($_.Exception.Message)" }
}
if ($faltan.Count) { Log "⚠ Faltan pestañas abiertas en KiSoft: $($faltan -join ', '). Ábrelas una vez (quedan abiertas mientras KiSoft siga abierto)." }
if ($Modo -eq 'probar') {
  if ($faltan.Count -eq $REPORTES.Count) { exit 1 }
  Log "✔ KiSoft listo: sesión iniciada; pestañas encontradas: $(($REPORTES | Where-Object { $faltan -notcontains $_ }) -join ', ') (no se descargó nada)."
  exit $(if ($faltan.Count) { 2 } else { 0 })
}

$t0 = Get-Date; $hechos = @(); $errores = @()
function Paso($nombre, $bloque) {
  if ($faltan -contains $nombre) { $script:errores += $nombre; return }
  Log "— $nombre —"
  try { & $bloque; $script:hechos += $nombre }
  catch { Log "⚠ ${nombre}: $($_.Exception.Message)"; $script:errores += $nombre
    # si quedó una ventana abierta (por ejemplo la de guardar) no se sigue: podría tapar lo demás
    $m = Modal $w; if ($m) { Log "⚠ Quedó abierta la ventana «$($m.Current.Name)» en KiSoft: me detengo."; exit 1 } }
}
Paso 'Load units' { $d = Pestana $w 'Load units'; Reload $w $d 'Load units'; Exportar $w $d 'Load units' (Join-Path $BASE 'Load units') 'Load_units' }
Paso 'Top articles' {
  $d = Pestana $w 'Top articles'; PrepararTopArticles $d
  # con filtros cambiados KiSoft desactiva Reload y activa el embudo «Filtering», que aplica los filtros y trae los datos
  $fb = $d.FindAll($TS::Descendants, (Cond $A::HelpTextProperty 'Filtering')) | Where-Object { $_.Current.ControlType -eq $CT::Button -and $_.Current.BoundingRectangle.Width -gt 0 } | Select-Object -First 1
  if ($fb -and $fb.Current.IsEnabled) {
    $fb.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); Log '  Filtering (aplica Top vacío y las fechas de hoy)'
    Start-Sleep -Seconds 6; SinVentanas $w 'después de Filtering en «Top articles»'
  } else { Reload $w $d 'Top articles' }
  $f = FiltroAplicado $w 'Top articles'; $hoy = Get-Date -Format 'dd-MM-yyyy'
  if ($f -and $f -notmatch "from equal to $hoy") { Falla "KiSoft no aplicó las fechas de hoy después de Reload (filtro: $f)." }
  Exportar $w $d 'Top articles' (Join-Path $BASE 'Top_Articles') 'Top_Articles' }
Paso 'OSR Capacity' { $d = Pestana $w 'OSR Capacity'; Reload $w $d 'OSR Capacity' -Abajo; Exportar $w $d 'OSR Capacity' (Join-Path $BASE 'OSR_Capacity') 'OSR_Capacity' -Abajo }
$seg = [int]((Get-Date) - $t0).TotalSeconds
if (-not $errores.Count) { Log "Pasada lista: 3 reportes en $seg s."; exit 0 }
Log "Pasada con faltas: listos $($hechos.Count) ($($hechos -join ', ')), sin descargar: $($errores -join ', ') · $seg s."
exit $(if ($hechos.Count) { 2 } else { 1 })
