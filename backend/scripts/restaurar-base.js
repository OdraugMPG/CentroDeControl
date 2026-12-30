// Restaura un respaldo de respaldar-base.js en la base de DATABASE_URL (backend/.env) del equipo donde se ejecuta.
//   npm run db:restaurar -- <archivo.dump> --si
// ATENCIÓN: reemplaza las tablas existentes de esa base. Detén antes el servicio del Centro de Control.
// La base de destino debe existir (vacía o no):  createdb -U <usuario> centro_control
// Requiere pg_restore (cliente de PostgreSQL) en el PATH o en PG_BIN.
import '../src/env.js';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const archivo = args.find((a) => !a.startsWith('--'));
if (!archivo || !fs.existsSync(archivo)) { console.error('Uso: npm run db:restaurar -- <archivo.dump> --si'); process.exit(1); }
const u = new URL(process.env.DATABASE_URL || '');
const base = decodeURIComponent(u.pathname.replace(/^\//, ''));
if (!args.includes('--si')) {
  console.error(`Esto REEMPLAZA los datos de la base «${base}» en ${u.hostname}:${u.port || 5432} con ${path.basename(archivo)}.`);
  console.error('Si estás seguro, repite el comando agregando --si al final.');
  process.exit(1);
}
const exe = process.env.PG_BIN ? path.join(process.env.PG_BIN, 'pg_restore') : 'pg_restore';
console.log(`Restaurando ${archivo} en «${base}» …`);
const r = spawnSync(exe, ['-h', u.hostname, '-p', u.port || '5432', '-U', decodeURIComponent(u.username), '-d', base,
  '--clean', '--if-exists', '--no-owner', '--no-privileges', archivo],
{ stdio: 'inherit', env: { ...process.env, PGPASSWORD: decodeURIComponent(u.password) } });
if (r.error) { console.error(`No pude ejecutar pg_restore (${r.error.message}). Instala el cliente de PostgreSQL o define PG_BIN.`); process.exit(1); }
if (r.status !== 0) console.warn('pg_restore informó avisos (arriba). Si son solo «does not exist» o «already exists», la restauración quedó bien.');
console.log('Listo. Al iniciar el servicio se aplicarán solas las migraciones que falten.');
