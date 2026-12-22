/**
 * Zona horaria en la que se muestran las fechas que arma el servidor
 * (recordatorios y Excel). Los contenedores corren en UTC, así que no se
 * puede usar la hora local del proceso. `ZONA_HORARIA` la cambia por despliegue.
 */
export function zonaHoraria(): string {
  return process.env['ZONA_HORARIA'] || 'America/Mexico_City';
}

/** Partes de la fecha tal como se ven en la zona horaria indicada. */
function partes(fecha: Date, zona: string): Record<string, number> {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: zona,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const p: Record<string, number> = {};
  for (const { type, value } of fmt.formatToParts(fecha)) {
    if (type !== 'literal') p[type] = Number(value);
  }
  return p;
}

/**
 * Misma hora "de pared" que `fecha` en la zona indicada, pero expresada como
 * UTC: Excel no maneja zonas horarias y muestra la celda tal cual, así que
 * así se ve la hora local correcta sin importar la zona del servidor.
 */
export function horaDePared(fecha: Date, zona = zonaHoraria()): Date {
  const p = partes(fecha, zona);
  return new Date(Date.UTC(p['year'], p['month'] - 1, p['day'], p['hour'], p['minute'], p['second']));
}

/** "lunes 23/12/2026 10:30" en la zona horaria del sistema. */
export function fechaLegible(fecha: Date, zona = zonaHoraria()): string {
  const dia = new Intl.DateTimeFormat('es-MX', { timeZone: zona, weekday: 'long' }).format(fecha);
  const p = partes(fecha, zona);
  const dd = (n: number) => String(n).padStart(2, '0');
  return `${dia} ${dd(p['day'])}/${dd(p['month'])}/${p['year']} ${dd(p['hour'])}:${dd(p['minute'])}`;
}
