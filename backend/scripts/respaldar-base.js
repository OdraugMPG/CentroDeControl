// Respaldo completo de la base PostgreSQL de la aplicación (formato custom de pg_dump, comprimido).
//   npm run db:respaldar                      → backend/respaldos/centro_control_AAAAMMDD_HHMM.dump
//   npm run db:respaldar -- D:\Respaldos      → en esa carpeta
// Usa DATABASE_URL de backend/.env. Requiere pg_dump (cliente de PostgreSQL) en el PATH o en PG_BIN.
// Conserva los últimos RESPALDOS_MANTENER archivos de la carpeta (por defecto 14).
import '../src/env.js';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const u = new URL(process.env.DATABASE_URL || '');
const base = decodeURIComponent(u.pathname.replace(/^\//, ''));
const carpeta = path.resolve(process.argv[2] || path.join(aqui, '..', 'respaldos'));
fs.mkdirSync(carpeta, { recursive: true });

const d = new Date(), p = (n) => String(n).padStart(2, '0');
const archivo = path.join(carpeta, `${base}_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.dump`);
const exe = process.env.PG_BIN ? path.join(process.env.PG_BIN, 'pg_dump') : 'pg_dump';

console.log(`Respaldando la base «${base}» de ${u.hostname}:${u.port || 5432} en ${archivo} …`);
const r = spawnSync(exe, ['-h', u.hostname, '-p', u.port || '5432', '-U', decodeURIComponent(u.username), '-d', base,
  '-Fc', '--no-owner', '--no-privileges', '-f', archivo], { stdio: 'inherit', env: { ...process.env, PGPASSWORD: decodeURIComponent(u.password) } });
if (r.error) { console.error(`No pude ejecutar pg_dump (${r.error.message}). Instala el cliente de PostgreSQL o define PG_BIN.`); process.exit(1); }
if (r.status !== 0) { console.error('pg_dump terminó con error.'); process.exit(r.status || 1); }
console.log(`Listo: ${(fs.statSync(archivo).size / 1048576).toFixed(1)} MB.`);

const mantener = Math.max(1, Number(process.env.RESPALDOS_MANTENER) || 14);
const viejos = fs.readdirSync(carpeta).filter((n) => n.startsWith(`${base}_`) && n.endsWith('.dump')).sort().slice(0, -mantener);
for (const n of viejos) { fs.unlinkSync(path.join(carpeta, n)); console.log(`Borrado respaldo antiguo: ${n}`); }
