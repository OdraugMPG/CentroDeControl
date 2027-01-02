# Centro de control del CD + Continuidad Operacional

Dos proyectos independientes:

```
centro-control-cd/
  backend/    API Node + Express + PostgreSQL (puerto 3000)
  frontend/   Aplicación React + Vite (puerto 5173 en desarrollo)
```

Cada carpeta tiene su propio `package.json`, `.env` y README. Se instalan, ejecutan y despliegan por separado.

## Arranque rápido (dos terminales)

```bash
# Terminal 1: backend
cd backend
npm install
cp .env.example .env        # completa DATABASE_URL
npm run db:demo             # opcional: tablas + datos de demostración
npm run dev                 # http://localhost:3000/api

# Terminal 2: frontend
cd frontend
npm install
cp .env.example .env
npm run dev                 # http://localhost:5173
```

## Cómo se comunican

- En desarrollo, Vite reenvía `/api` al backend (`BACKEND_URL` en `frontend/.env`).
- En producción hay dos opciones:
  1. **Mismo dominio**: publica `frontend/dist` y haz que tu servidor web (Nginx, IIS) envíe `/api` al backend. `VITE_API_URL` queda vacío.
  2. **Dominios distintos**: define `VITE_API_URL=https://api.tu-dominio.cl/api` antes de `npm run build`, y en el backend `CORS_ORIGIN=https://tu-dominio.cl`.

Gestión diaria (plan diario, asignación, conciliación con stock, slow moving y ABC/XYZ) es un módulo más: ver `docs/gestion-diaria.md`.

Continuidad incluye el reporte de turnos por empresas externas con monitoreo de los supervisores Paris, el Plan de trabajo (carta Gantt, seguimiento semanal e indicadores por eje) y Contingencia (matriz de polivalencia, fichas por escenario y simulacros): ver [`docs/continuidad.md`](docs/continuidad.md).

**Acceso.** La primera vez que se abre la aplicación pide crear la cuenta del administrador. Después, en **Administración** se crean los usuarios (con una contraseña temporal) y se define en una matriz qué vistas ve cada rol: Admin, Jefe de Operaciones, Supervisor, Gerente, los roles de empresas externas (Jefe de Operaciones, Jefe de Turno y Supervisor Externo) o los que se agreguen. Los usuarios externos deben vincularse a su persona del Equipo: de ahí sale a qué empresa, turno y CD quedan limitados. Si el administrador pierde el acceso: `cd backend && npm run usuarios:clave -- <usuario> <contraseña temporal>`.

## Paso a producción (TI)

- **Guía para TI:** [`docs/DESPLIEGUE_TI.md`](docs/DESPLIEGUE_TI.md). Es el documento que se entrega a TI. Explica:
  - qué necesita el servidor (requisitos y red);
  - cómo instalar;
  - qué datos van en el `.env`;
  - cómo respaldar y restaurar la base;
  - qué carpetas usa;
  - cómo correr los robots;
  - cómo actualizar y operar;
  - una lista de verificación final.
- **Plantilla de configuración:** [`backend/.env.example`](backend/.env.example). Lista todos los datos que TI debe completar en el `.env`, sin contraseñas.
- **Respaldo y restauración de la base:**
  - [`backend/scripts/respaldar-base.js`](backend/scripts/respaldar-base.js), que se ejecuta con `npm run db:respaldar`;
  - [`backend/scripts/restaurar-base.js`](backend/scripts/restaurar-base.js), que se ejecuta con `npm run db:restaurar`.

  Los respaldos se guardan en `backend/respaldos/`, que no se sube a git.
- **Scripts del servidor:** carpeta [`despliegue/`](despliegue/):
  - [`instalar-servicio.bat`](despliegue/instalar-servicio.bat) instala la aplicación como servicio de Windows `CentroControlCD` y abre el puerto 8080;
  - [`iniciar-produccion.bat`](despliegue/iniciar-produccion.bat) la arranca;
  - [`actualizar.bat`](despliegue/actualizar.bat) respalda la base, baja la versión de `main`, instala, compila y reinicia el servicio.

Ver `backend/README.md` para la API, la base de datos y las reglas de negocio, y `frontend/README.md` para las vistas.
