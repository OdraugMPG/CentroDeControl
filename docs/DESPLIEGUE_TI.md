# Centro de Control CD: guía de instalación en servidor (TI)

Aplicación web interna del CD: **Node.js (Express) + PostgreSQL**, con frontend React compilado que el mismo proceso Node sirve. Un solo puerto (por defecto **8080**). Lee en solo lectura varias vistas de SQL Server y archivos de carpetas, y tiene dos robots opcionales (Active y KiSoft).

---

## 1. Requisitos del servidor

| Componente | Versión / detalle |
|---|---|
| Sistema operativo | Windows Server 2019+ o Windows 10/11 (los robots y rutas están hechos para Windows) |
| Node.js | **22 LTS** (mínimo 20). Probado con 22.23 |
| PostgreSQL | **16** (mínimo 14). Puede estar en el mismo servidor o en otro |
| Cliente PostgreSQL | `pg_dump` / `pg_restore` en el PATH (respaldos) |
| Git | Para instalar y actualizar desde el repositorio |
| NSSM | Para correr la aplicación como servicio de Windows (https://nssm.cc) |
| Microsoft Edge | Solo si se usa el robot de Active |
| KiSoft NAVIGATOR | Solo si se usa el robot de KiSoft (ver sección 7) |
| Memoria | 8 GB mínimo (la Base de stock se procesa en memoria) |
| Disco | ~10 GB para la base y respaldos (la base actual ocupa ~1.4 GB respaldada) |

## 2. Accesos de red

| Desde el servidor hacia | Puerto | Para qué |
|---|---|---|
| SQL Server de reportes (`CCT_SQL_SERVER`) | 1433 o el de la instancia (UDP 1434 si es instancia con nombre) | Pedidos, por almacenar, almacenado, picking, traspasos, inventario, olas |
| SQL Server de stock (`STOCK_SQL_SERVER`) | ídem | Base de stock cada 30 min y cierre de turno |
| PostgreSQL | 5432 | Base de la aplicación |
| registry.npmjs.org y cdn.sheetjs.com | 443 | Solo al instalar/actualizar dependencias (`npm ci`) |
| Active (Manhattan, web) | 443 | Robot de Active |

| Hacia el servidor desde | Puerto | Para qué |
|---|---|---|
| Red de usuarios del CD | **8080/TCP** | Uso de la web |

El servidor también debe poder leer las carpetas de archivos que hoy están en `C:\CENCOSUD\...` (ver sección 6).

## 3. Instalación (primera vez)

```bat
:: 1. Código
git clone <url del repositorio> C:\Apps\centro-control-cd
cd C:\Apps\centro-control-cd

:: 2. Configuración
copy backend\.env.example backend\.env
::    editar backend\.env (sección 4)

:: 3. Base de datos vacía (o restaurar respaldo: sección 5)
createdb -U <usuario> centro_control

:: 4. Dependencias y compilación de la web
npm ci --prefix backend
npm ci --prefix frontend
npm ci --prefix tools\robot-active
npm run build --prefix frontend

:: 5. Prueba a mano (Ctrl+C para detener)
despliegue\iniciar-produccion.bat
::    abrir http://localhost:8080

:: 6. Servicio de Windows + firewall (como administrador)
despliegue\instalar-servicio.bat
```

Al arrancar, el servidor **aplica solo las migraciones pendientes** (`backend/migrations`, hoy 001 a 090) y los catálogos base, sin pisar datos existentes.

Primer administrador, o recuperar el acceso de una cuenta:

```bat
npm run usuarios:clave --prefix backend -- <usuario> <contraseña temporal>
```

## 4. Configuración: `backend/.env`

Plantilla completa en `backend/.env.example`. **El `.env` no se versiona** y solo debe poder leerlo la cuenta del servicio.

| Variable | Obligatoria | Detalle |
|---|---|---|
| `DATABASE_URL` | Sí | `postgres://usuario:clave@host:5432/centro_control` |
| `TZ` | Sí | `America/Santiago` (turnos y días operativos dependen de esto) |
| `PUERTO_WEB` | No | Puerto de la web (por defecto 8080 desde `iniciar-produccion.bat`) |
| `COOKIE_SECURE` | No | `true` solo si se publica con https (proxy IIS/Nginx delante) |
| `CCT_SQL_SERVER`, `CCT_SQL_DB`, `CCT_SQL_VISTA`, `CCT_SQL_USER`, `CCT_SQL_PASSWORD` | Sí | SQL Server de reportes. **Cuenta de servicio de solo lectura** |
| `STOCK_SQL_SERVER`, `STOCK_SQL_DATABASE`, `STOCK_SQL_USER`, `STOCK_SQL_PASSWORD` | Sí | SQL Server de stock (`LOGISTICA_V2.mart.vw_StockActual`). Solo lectura |
| `ROBOT_LLAVE` | Sí, si hay robots | 64 caracteres hex. Cifra (AES-256-GCM) las credenciales que cada trabajador registra para los robots. Generar: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` y **custodiarla**: si se pierde, cada trabajador debe registrar de nuevo su credencial |
| `SEG_ALM_DESTINO` | No | Carpeta del robot de Active (defecto `C:\CENCOSUD\SEG_ALM_ACTIVE`) |
| `KISOFT_CARPETA` | No | Carpeta de los reportes de KiSoft (defecto `C:\CENCOSUD\Warehouse_Capacity`) |
| `KISOFT_PROVIDER`, `KISOFT_SERVER` | No | Datos de la ventana de login de KiSoft (no son secretos) |
| `ALM_SQL_*`, `PEND_SQL_*`, `PICK_SQL_*`, `TRASP_*`, `INV_SQL_*`, `CTL_SQL_*`, `OLAS_SQL_*` | No | Cambian base o vista de cada fuente; vacías usan el valor por defecto |
| `CD_OSR` | No | Nombre del CD automatizado en la Base de stock (defecto `OSR`) |
| `PG_BIN` | No | Carpeta `bin` del cliente de PostgreSQL si `pg_dump` / `pg_restore` no están en el PATH (p. ej. `C:\Program Files\PostgreSQL\16\bin`) |
| `RESPALDOS_MANTENER` | No | Cuántos respaldos conserva `db:respaldar` (defecto 14) |

Los valores de servidores, bases y vistas que funcionan hoy los entrega el dueño funcional de la aplicación (sin claves). Las claves las define TI con sus propias cuentas de servicio.

## 5. Base de datos: respaldo y migración de los datos actuales

Scripts incluidos (usan `DATABASE_URL` del `.env` del equipo donde se ejecutan):

| Comando | Qué hace |
|---|---|
| `npm run db:respaldar --prefix backend` | Respaldo completo (`pg_dump -Fc`) en `backend\respaldos\`. Conserva los últimos 14 (`RESPALDOS_MANTENER`) |
| `npm run db:respaldar --prefix backend -- D:\Respaldos` | Ídem, en otra carpeta |
| `npm run db:restaurar --prefix backend -- <archivo.dump> --si` | Restaura un respaldo en la base del `.env` (reemplaza sus tablas) |

**Paso de los datos actuales al servidor** (conserva históricos, usuarios, permisos y configuración):

1. En el equipo actual: `npm run db:respaldar --prefix backend` y copiar el `.dump` al servidor.
2. En el servidor: crear la base vacía (`createdb`), detener el servicio y ejecutar `npm run db:restaurar --prefix backend -- <archivo.dump> --si`.
3. Iniciar el servicio. Desde ese momento, **la base oficial es la del servidor**.

Probado con el respaldo real (1.4 GB): la restauración en una base vacía terminó sin errores en ~19 minutos, con las mismas 105 tablas, 90 migraciones y usuarios que la base original. Las migraciones posteriores (a la fecha, hasta la `097`) se aplican solas al arrancar el servicio, tanto en una base restaurada como en una nueva.

**Respaldo diario recomendado** (tarea programada, 02:00):

```bat
schtasks /Create /TN "Centro de Control - respaldo" /SC DAILY /ST 02:00 /RU SYSTEM ^
  /TR "cmd /c cd /d C:\Apps\centro-control-cd && npm run db:respaldar --prefix backend -- D:\Respaldos\centro-control"
```

## 6. Carpetas de archivos

La aplicación lee automáticamente archivos que hoy están en el PC del usuario. En el servidor deben existir en la misma ruta, o en una carpeta compartida, y configurarse:

| Uso | Ruta actual | Cómo se cambia |
|---|---|---|
| CSV del robot de Active | `C:\CENCOSUD\SEG_ALM_ACTIVE` | `SEG_ALM_DESTINO` en `.env` |
| Reportes KiSoft (Top_Articles, OSR_Capacity, Load units) | `C:\CENCOSUD\Warehouse_Capacity` | `KISOFT_CARPETA` en `.env` |
| Base de merma, traspasos y otras bases Excel | `C:\CENCOSUD\...` | En la web: Administración → Actualizaciones automáticas (ruta de cada fuente) |

La cuenta del servicio necesita permiso de lectura (y de escritura en las carpetas de los robots).

## 7. Robots (Active y KiSoft): decisión de TI

Los robots los lanza la propia aplicación (una pasada por hora, 7 a 16, lunes a viernes, desde Administración → Robots), con la credencial cifrada del trabajador responsable.

- **Robot de Active:** abre Microsoft Edge (Playwright) y descarga los CSV.
- **Robot de KiSoft:** maneja la **aplicación de escritorio** KiSoft NAVIGATOR por UI Automation. Necesita KiSoft instalado y **abierto con sus 3 pestañas**.

Ambos necesitan un **escritorio de Windows con sesión iniciada**. Un servicio de Windows corre sin escritorio, así que **con la instalación como servicio los robots no funcionan**. Opciones:

| Opción | Cómo | Cuándo |
|---|---|---|
| **A. Servidor o VM con sesión abierta** | En vez del servicio NSSM, ejecutar `despliegue\iniciar-produccion.bat` con una tarea programada «Al iniciar sesión» de una cuenta de servicio con inicio de sesión automático. Pantalla sin bloqueo; KiSoft abierto | Si se quieren los robots automáticos en producción |
| **B. Servicio + robots en otro PC** | El servidor corre como servicio (robots apagados). Los robots corren en un PC de operación con sesión abierta y dejan sus archivos en una **carpeta compartida** que el servidor lee (`SEG_ALM_DESTINO` y `KISOFT_CARPETA` apuntando a la ruta UNC) | Si la política no permite sesiones abiertas en servidores |
| **C. Sin robots** | Servicio; los archivos se cargan desde la web o las carpetas | Mínimo |

La aplicación funciona completa sin robots: todo lo que viene de SQL Server es independiente de ellos.

## 8. Actualizaciones

El desarrollo se entrega en la rama `main` del repositorio. Para actualizar producción (como administrador):

```bat
cd C:\Apps\centro-control-cd
despliegue\actualizar.bat
```

El script respalda la base, hace `git pull`, instala dependencias, compila la web y reinicia el servicio. Las migraciones nuevas se aplican solas al arrancar. Si algo falla: restaurar el respaldo recién creado y volver al commit anterior (`git checkout <commit>`).

## 9. Operación

| Tema | Detalle |
|---|---|
| Salud | `GET http://<servidor>:8080/api/salud` responde `{ ok: true }` si la API y la base están arriba |
| Registro | `logs\servicio.log` (rota a los 10 MB) |
| Reinicio | `net stop CentroControlCD` / `net start CentroControlCD` |
| Una sola instancia de tareas | Si dos instancias apuntan a la misma base, solo una ejecuta las tareas automáticas (candado en PostgreSQL) |
| Seguridad | Toda la API exige sesión; usuarios y permisos por vista se administran en la web (Administración). Contraseñas con hash; credenciales de robots cifradas |
| https (opcional) | Poner IIS (ARR) o Nginx delante con certificado interno, reenviando a `localhost:8080`, y fijar `COOKIE_SECURE=true` |

## 10. Lista de entrega

- [ ] Acceso al repositorio (rama `main`)
- [ ] Servidor con Node 22, PostgreSQL 16, Git y NSSM
- [ ] Cuentas de servicio de solo lectura en los SQL Server de reportes y de stock
- [ ] Firewall: salida a SQL Server y entrada 8080 desde la red del CD
- [ ] `backend\.env` completo, con `ROBOT_LLAVE` nueva y custodiada
- [ ] Respaldo de la base actual restaurado en el servidor
- [ ] Carpetas de archivos accesibles (sección 6)
- [ ] Decisión sobre los robots (sección 7)
- [ ] Respaldo diario programado
- [ ] Responsable de TI del servicio

## 11. Puesta en marcha funcional (dueño funcional, después de instalar)

No requiere a TI; se hace en la web con un usuario administrador. Se deja aquí para que la entrega quede completa.

| Paso | Dónde | Detalle |
|---|---|---|
| Personas externas | Administración → Configuración | Registrar a cada Jefe de Operaciones, Jefe de Turno y Supervisor de empresa externa con su empresa, turno y CD, y los turnos que opera cada empresa |
| Usuarios externos | Administración → Usuarios | Crear el usuario con el rol **Jefe de Operaciones Externo**, **Jefe de Turno Externo** o **Supervisor Externo** y **vincularlo a su persona**: sin el vínculo no se aplica el alcance por empresa, turno y CD |
| Supervisores Paris | Administración → Usuarios | Rol con el permiso «Monitorear» (Supervisor o Supervisor Paris), vinculado a su persona |
| Reporte por cortes | Continuidad → Reporte del turno / Monitoreo | Cortes cada 2 h (parámetro `horasCorte`). Los indicadores por empresa se miden desde el primer corte reportado (o desde el parámetro `reporteDesde`) |
| Plan de trabajo | Continuidad → Plan de trabajo | Viene cargado el plan «Operación unificada» en borrador: validarlo, asignar responsables del Equipo a cada actividad y pasarlo a «Vigente» |
| Contingencia | Continuidad → Contingencia | Definir los roles críticos con titulares y respaldos, completar los pasos y el responsable de las seis fichas de escenario y registrar los simulacros |

Guía funcional del módulo: [`docs/continuidad.md`](continuidad.md).
