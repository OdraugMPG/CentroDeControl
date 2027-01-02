# Continuidad: reporte de turnos, monitoreo, plan de trabajo y contingencia

Módulo **Continuidad** del Centro de Control. Además de lo original (Panel, Mi turno, Calendario, Asignar, Equipo, Dotación e Indicadores), incluye:

- el modelo de **reporte de turnos**: las empresas externas informan su turno y los supervisores Paris lo monitorean y validan;
- el **Plan de trabajo**: mejoras por ejes con carta Gantt, seguimiento semanal e indicadores;
- **Contingencia**: matriz de polivalencia, fichas por escenario y simulacros.

## Roles y alcance

| Rol (Administración → Roles) | Qué hace | Qué ve y registra |
|---|---|---|
| Jefe de Operaciones | Configura, asigna, edita el plan de trabajo y la contingencia | Todo |
| Supervisor (Paris) | **Monitorea y valida** lo reportado (permiso «Monitorear») | Todo |
| Jefe de Operaciones Externo | Reporta y sigue a su empresa | Todos los turnos que opera su empresa |
| Jefe de Turno Externo | Reporta su turno y lo entrega | Su turno de la semana |
| Supervisor Externo | Reporta las actividades de su CD y turno | Su turno y su CD |

El alcance sale de la **persona del Equipo vinculada al usuario** (Administración → Usuarios). La empresa, el turno y el CD de esa persona se configuran en Administración → Configuración, y el turno avanza solo con la rotación semanal de la empresa. **Sin persona vinculada no se aplica el alcance.** El servidor lo hace cumplir: un externo que intenta registrar en otro turno recibe un error. En pantalla ve los demás turnos sin poder modificarlos.

Todo lo que se registra (asistencia, entregas, recepciones, cortes, cierre de actividades, avances, revisiones) queda **a nombre del usuario de la sesión**. No hay campos de nombre escritos a mano.

Permisos del módulo: `co.reportar` (externos), `co.monitorear` (Paris), `co.plan` (ver el plan y actualizar el avance propio) y `co.plan.editar` (crear y editar el plan y la contingencia).

## Reporte del turno (empresas externas)

Continuidad → **Reporte del turno**. Cuatro pasos:

1. **Asistencia de la empresa:** personas comprometidas, presentes y un comentario.
2. **Avance por corte:**
   - El turno se divide en cortes de `horasCorte` horas (parámetro, 2 por defecto). Por ejemplo, el AM tiene los cortes 06–08, 08–10, 10–12 y 12–14.
   - En cada corte se reporta, por proceso, las unidades, la dotación, el bloqueo (de la lista de causas) y un comentario. Los procesos son Picking, Consolidación, Empaque, Despacho, Almacenamiento, Inventario y Otro.
   - Al lado se muestra lo que registró **Active** en la misma ventana: los movimientos de las etapas de despacho agrupados por fase, y lo almacenado. **Es del CD completo, no de la empresa.**
   - Un corte sin reporte 20 minutos después de su cierre queda **atrasado**.
3. **Actividades del turno:** se marca cada una como *Hecha*, o *No se pudo* con su motivo. Lo que no se pudo sigue abierto y pasa al turno siguiente con la entrega.
4. **Entrega de turno:** se hace en Mi turno. El botón «Prellenar con las cifras del turno» escribe la situación con la asistencia por empresa, lo reportado contra Active, los cortes y las actividades. Al entregar, esas cifras quedan guardadas con la entrega (`handovers.cifras`).

## Monitoreo (supervisores Paris)

Continuidad → **Monitoreo**. Por turno y empresa muestra:

- la asistencia;
- el estado de cada corte: atrasado, por reportar, reportado, observado o validado;
- las actividades y la entrega del turno.

Al abrir un corte se ve lo reportado contra Active y las unidades por persona. El supervisor puede:

- **Validar:** queda cerrado y la empresa ya no lo puede modificar.
- **Observar:** escribe qué corregir, y el corte vuelve a la empresa para que lo reporte de nuevo.

Lo mismo para las **actividades**: observar una actividad la reabre. La página se actualiza sola cada 2 minutos.

**Indicadores por empresa externa** (en Monitoreo y en Continuidad → Indicadores, con Excel):

- % de cortes a tiempo y cortes sin reporte;
- cortes validados y observados;
- % de asistencia contra lo comprometido;
- actividades hechas y no hechas, con motivos y bloqueos frecuentes.

Se miden desde el primer corte reportado, o desde el parámetro `reporteDesde`. El Excel trae el detalle por día, turno y empresa, como base para revisar cumplimiento y cobros.

## Plan de trabajo

Continuidad → **Plan de trabajo**. Planes de mejora (por ejemplo, «Operación unificada: criterio, cierre de turno y continuidad», 12 semanas) con:

- **Ejes:** cada uno con problema, entregable, indicador, meta y responsable.
- **Actividades:** inicio, fin, responsable (persona del Equipo o texto), entregable, hito y una dependencia opcional («empieza cuando termina»).
- **Carta Gantt:** semanas, barras con el avance, rombos para los hitos y la línea de hoy.
- **Estado de cada actividad:**
  - completa;
  - atrasada (pasó su fin sin completarse);
  - por iniciar;
  - en riesgo (más de 25 puntos bajo el avance esperado, que crece parejo entre inicio y fin);
  - en curso.

  El avance del plan y de cada eje se pondera por la duración de las actividades.
- **Avance:** lo actualiza **el responsable** de la actividad (su persona del Equipo) o quien edita el plan. Queda en el historial.
- **Seguimiento semanal:** reuniones con asistentes, acuerdos y compromisos con responsable y plazo.
- **Indicadores por eje:** con meta, valor acumulado desde el inicio del plan, semáforo (cumple, a menos del 10%, lejos) y barras por semana. Fuentes automáticas:
  - entregas de turno a tiempo (hasta 60 min después del cierre del turno);
  - entregas confirmadas;
  - cortes a tiempo y validados;
  - asistencia de las empresas;
  - actividades del turno cerradas;
  - roles críticos con respaldo;
  - tiempo de recuperación en simulacros.

  El resto se carga a mano con fecha.

## Contingencia

Continuidad → **Contingencia**.

- **Matriz de polivalencia:** roles críticos (proceso, CD, turno, criticidad, mínimo de respaldos) con su titular y sus respaldos, capacitados o en formación.
  - Cobertura del rol: **cubierto** (tiene su mínimo de respaldos capacitados), **parcial** o **sin respaldo**.
  - **Puntos únicos de falla:** personas que son el único titular o el único respaldo de dos o más roles.
- **Fichas de contingencia por escenario:** cómo se detecta, impacto, pasos en orden, responsable, contactos y tiempo objetivo de recuperación. Se entregan seis escenarios en borrador (caída de Active, KiSoft/OSR, reportes SQL, ausentismo, peak y falla de equipo). **Los pasos los define el equipo**, y una ficha sin pasos o sin responsable queda como «Borrador».
- **Simulacros:** la ficha probada, la fecha, el turno, los participantes, los minutos de recuperación contra el objetivo, el resultado, los hallazgos y las acciones.

## Pendiente

- **Metas por proceso:** para medir la productividad de cada empresa contra su meta y exigir la causa de los desvíos. Está como hito del plan de trabajo.
- **Active por empresa:** separar la cifra de Active de cada empresa con la carga «usuarios por empresa» de Auditoría.
- **Cobros:** ligar los incumplimientos con las actas de Cobros de Auditoría.
