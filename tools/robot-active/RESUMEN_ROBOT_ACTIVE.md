# Robot Active: descarga del «Seguimiento de la actividad del almacén»

Resumen del trabajo hecho el 28-11-2026, para retomarlo en otra conversación.

## Para qué sirve

En Auditoría (módulo **Reclamos de clientes**) se quiere saber, por cada cartón reclamado:

- si **fue cancelado**;
- si se **activó el mismo día y en el mismo turno** (del Pick al LOAD);
- **cuántos usuarios intervinieron entre el PACK y el LOAD**;
- si el **SKU reclamado realmente se empacó** en ese cartón.

Active (Manhattan) no permite exportar un día completo, porque responde `HttpStatus.BAD_REQUEST` cuando pasa de ~10.000 registros. Por eso el robot descarga por tramos de hora.

## Archivos

| Qué | Dónde |
|---|---|
| Lanzador (doble clic, o Windows + R) | `C:\1OdraugSmartLogistics\centro-control-cd\tools\robot-active\robot-active.bat` |
| Programa del robot (Node + Playwright, usa Microsoft Edge instalado) | `tools\robot-active\descargar.mjs` |
| Carpeta de descargas | `C:\CENCOSUD\SEG_ALM_ACTIVE` |
| Registro de cada tramo | `C:\CENCOSUD\SEG_ALM_ACTIVE\log_descargas.csv` |
| Capturas y diagnósticos de errores | `C:\CENCOSUD\SEG_ALM_ACTIVE\_errores` |
| Perfil de Edge del robot (guarda la sesión de Active) | `%LOCALAPPDATA%\robot-active-perfil` |

El Escritorio de Windows del PC apunta a una carpeta de OneDrive que no existe, así que no se pudo crear un acceso directo ahí.

## Cómo se usa

1. Abrir `robot-active.bat`.
2. Escribir la fecha **DESDE** y presionar Enter. Escribir la fecha **HASTA** y presionar Enter. Formato `2026-10-01`; para un solo día, la misma fecha en las dos.
3. Se abre Edge en `https://parip.sce.manh.com/udc/dm/screen/dmui-search/dmui_activitytracking`. Iniciar sesión si Active lo pide.
4. Volver a la ventana negra y presionar Enter. Desde ahí el robot trabaja solo.

## Qué hace en cada tramo

1. En el filtro **«Actividad Fecha y hora» → Avanzado**, pone De/A (dd/mm/aaaa) y la hora de inicio y de fin. En esta pantalla la hora va sin segundos (`HH:MM`): los tramos se tocan (00:00–01:00, 01:00–02:00…) y la app descarta el duplicado del borde.
2. Pulsa **Aplicar** y lee «Mostrando 1 - 25 de **N** Registros».
3. Pulsa **Exportar**. En la ventana EXPORTAR, revisa que **«ID de la órden»** esté en «Seleccionado»; si no, la mueve (clic, doble clic o arrastre) y pulsa **Guardar diseño**. Después pulsa **Exportar trabajo**.
4. Guarda el CSV como `SEG_ALM_AAAA-MM-DD_HHMM-HHMM.csv` y confirma que trae «ID de la órden» (✔ / ⚠).
5. Cierra la ventana EXPORTAR con la **X**, porque su «CANCELAR» está desactivado.

## Reglas del robot

- **Tramos de 1 hora.** Si Active responde BAD_REQUEST, parte el tramo en dos, hasta un mínimo de 15 minutos.
- **Un tramo que falla se reintenta una vez.** Al final del rango hace un **repaso** de los tramos que faltan.
- **Se salta lo ya descargado:** el archivo exacto, o un archivo más largo que cubre el tramo (por ejemplo uno de 2 horas bajado antes). Si un tramo ya se había partido, va directo a sus mitades.
- **Se detiene** tras 3 tramos seguidos con error, o si Active no entrega el archivo.
- **Solo lee y exporta:** no modifica nada en Active.

## Estado al 28-11-2026

- **Funciona de punta a punta:** fecha y hora, aplicar, conteo, «ID de la órden», exportar, guardar y cerrar la X.
- **Confirmado que Active respeta la hora:** 00:00–02:00 = 7.807, 02:00–04:00 = 4.744, 08:00–09:00 = 4.571 registros.
- **Se cambió a tramos de 1 hora** porque los de 2 horas superaban el límite (10.846, 14.559, 24.633 registros).
- **El diseño de exportación con «ID de la órden» quedó guardado en Active:** el robot ya lo encuentra en «Seleccionado».
- **Archivos del 01-10-2026 bajados con orden:** `0000-0159` (2 horas), `0400-0459`, `0800-0859` y `0900-0959`.
- **Pendiente:** correr el día 01-10 completo con tramos de 1 hora y revisar que no queden huecos; después, rangos más largos.

## En la app (Auditoría → Reclamos de clientes → pestaña «Trazabilidad Active»)

- **Carga del CSV tal como lo baja Active**, sin abrirlo en Excel. Se pueden subir varios a la vez, o usar **«Cargar desde la carpeta del robot»**, que lee `C:\CENCOSUD\SEG_ALM_ACTIVE` en el servidor.
- **Controles:**
  - solo `.csv` con los encabezados de Active;
  - huella SHA-256 por archivo, así el mismo archivo no se carga dos veces;
  - cada movimiento se identifica por sus datos sin la orden, así el mismo tramo cargado con y sin «ID de la órden» no se duplica, y la orden se completa.
- **Tablas:** `actividad_archivo` y `actividad_alm` (migración `backend/migrations/039_actividad_active.sql`).
- **Código:** `backend/src/services/actividadActive.js`, `backend/src/routes/auditoria.js`, `frontend/src/pages/auditoria/TrazabilidadActive.jsx`.
- **Trazabilidad por SKU reclamado y su cartón:**
  - si el SKU se empacó en ese cartón;
  - Pick, Pack y LOAD, con hora y usuario;
  - si el Pick y el LOAD fueron el mismo día y turno (con los turnos de la app; la madrugada cuenta como el turno Noche del día anterior);
  - las personas entre Pack y LOAD, sin contar usuarios de sistema como `parimheuser` o `system…`;
  - si hubo cancelación;
  - alertas: Pick con cantidad 0, o SKU pickeado distinto del empacado.
- **El Excel de Reclamos** suma una hoja «Trazabilidad Active».

## Cambios del 29-11-2026 (sin probar todavía contra Active)

- **Segundo plano:** headless no sirve (Active no conserva la sesión al cerrar Edge). Ahora la misma ventana se mueve fuera de la pantalla después del inicio de sesión. `SEG_ALM_VISIBLE=1` la deja a la vista.
- **Horas sin movimientos:** si no hay pie «Mostrando…» ni resultados, se registran como `sin registros`. Antes fallaban con `locator.click: Timeout`, porque «Exportar trabajo» queda desactivado (01-10 06:00, 03-10 20:00 y 21:00).
- **Inicio de sesión:** manual. El usuario descartó guardar la clave (el intento automático falló con «no aceptó el usuario o la contraseña» y prefiere escribirla).
- **Fin de semana:** del sábado 23:00 al domingo 21:00 por lo regular no hay operación (dato del usuario). El robot igual consulta cada hora, y el repaso no repite las que salieron vacías en la misma ejecución.
- **Revisión de la carpeta:** las filas de cada CSV con total en el registro coinciden con el de Active, y todos traen «ID de la órden». 02-10 completo; en 01-10 solo falta 06:00–07:00 (parece vacía). El 03-10 estaba en descarga.
- **Sin confirmar:** si el último tramo (hasta las 23:59) incluye los segundos de 23:59.

- **Reposo (29-11, 9:36–10:51):** el PC usa Modern Standby (S0) y se suspende a los 5 min sin uso; al volver, Active había cerrado la sesión. El robot ahora pide a Windows no suspender ni apagar la pantalla mientras trabaja (no cubre bloqueo, tapa ni botón de encendido) y se detiene con aviso si Active cierra la sesión. La línea `sin registros` del 04-10 03:00 (10:51) no es confiable; se vuelve a consultar al relanzar.

- **11:09 del 29-11, sin reposo de Windows:** tras exportar el 04-10 08:00, tres tramos fallaron con `locator.click: Timeout` y no se pudo tomar captura (posible pestaña trabada; causa sin confirmar). Se agregó recuperación (recargar o abrir pestaña nueva) y `robot.log` con el detalle completo de los errores. Meta del usuario: bajar al menos una semana sin detenciones. Si sigue fallando, evaluar repetir la petición de exportación de Active sin hacer clics en la pantalla.

## Pendientes / por confirmar con el usuario

- **Cómo aparece una cancelación en Active.** Hoy se marca si el movimiento trae «cancel», «short», «desasign», «unalloc» o «deallocat».
- **La lista completa de usuarios de sistema** que no cuentan como personas.
- **Nada de esto está en git todavía.** Esperar «hagamos git» del usuario.

## Actualización 30-11-2026 (desde la conversación de Auditoría)

- **Columnas de la exportación:** el robot ahora deja en «Seleccionado» tres columnas: **ID de la órden**, **ID de contenedor nuevo** (para ver si un cartón se dividió) y **Tipo de transacción de excepción** (para detectar movimientos manuales). Si mueve alguna, pulsa «Guardar diseño» una vez.
- **Archivos bajados antes sin las tres columnas:** no cuentan como descargados. El robot los vuelve a bajar con el mismo nombre (los reemplaza) al pasar por esas fechas.
- **Carga automática en la app:** Auditoría → Reclamos de clientes → Trazabilidad Active → «Carga automática: encendida». El servidor revisa `C:\CENCOSUD\SEG_ALM_ACTIVE` cada 2 minutos y carga los CSV nuevos que llevan más de 1 minuto sin cambiar. Salta los ya cargados (mismo nombre y tamaño). Si hay dos servidores encendidos, solo uno revisa a la vez.
- **En la base:** un movimiento ya cargado que vuelve a llegar con orden, contenedor nuevo o excepción se completa; no se duplica.

## Acceso guardado y modo jornada (23-12-2026, sin probar contra Active)

- **Acceso guardado:** `robot-clave.bat` pide usuario y clave y los guarda en `%LOCALAPPDATA%\robot-active-credenciales.json` (fuera del proyecto). La clave va cifrada con Windows (DPAPI): solo la lee el mismo usuario de Windows en el mismo equipo. Cuando cambie la clave de Active, se ejecuta `robot-clave.bat` otra vez y reemplaza la anterior.
- **Inicio de sesión automático:** el robot llena usuario y clave en el formulario de Active (en uno o dos pasos). Si falla una vez, **no reintenta** en esa ejecución (evita bloquear la cuenta) y deja una captura en `_errores\inicio_de_sesion.png`. Si Active cierra la sesión a mitad del trabajo, vuelve a entrar con el mismo acceso.
- **Modo jornada:** `robot-jornada.bat` (o `node descargar.mjs jornada`) deja Edge abierto y hace una pasada a las 7:05, 8:05 … 16:05, de lunes a viernes; cada una baja hasta la hora en punto. La primera pasada completa también el día laboral anterior. Se cierra sola a las 16:30. Con el argumento `auto` (para el Programador de tareas) no pregunta nada: si no puede iniciar sesión, se detiene.
- **Por confirmar:** la pantalla de inicio de sesión de Active (campos y botones); el intento automático anterior falló con «no aceptó el usuario o la contraseña».
