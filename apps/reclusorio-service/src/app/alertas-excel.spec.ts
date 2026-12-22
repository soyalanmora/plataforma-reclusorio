import * as ExcelJS from 'exceljs';
import { cuantoFalta } from './alertas/alertas-audiencia.module';
import { fechaLegible, horaDePared } from './comun/zona-horaria';
import { generarExcelActividades } from './reportes/reporte-excel';
import type { FilaReporte } from './reportes/reportes.module';

describe('Recordatorio de audiencias (P16)', () => {
  it('dice cuánto falta en lenguaje natural', () => {
    expect(cuantoFalta(45)).toBe('en 45 min');
    expect(cuantoFalta(90)).toBe('en 1 h 30 min');
    expect(cuantoFalta(119.6)).toBe('en 2 horas');
    expect(cuantoFalta(60)).toBe('en 1 hora');
    expect(cuantoFalta(1439.4)).toBe('en 1 día');
    expect(cuantoFalta(2 * 1440)).toBe('en 2 días');
  });

  it('muestra la fecha en la zona horaria del sistema, no en UTC', () => {
    const fecha = new Date('2026-12-23T16:30:00Z'); // 10:30 en Ciudad de México
    expect(fechaLegible(fecha, 'America/Mexico_City')).toBe('miércoles 23/12/2026 10:30');
    expect(horaDePared(fecha, 'America/Mexico_City').toISOString()).toBe('2026-12-23T10:30:00.000Z');
  });
});

describe('Excel del reporte de actividades', () => {
  const filas: FilaReporte[] = [
    {
      modulo: 'audiencias',
      id: '01900000-0000-7000-8000-000000000001',
      idPersona: '01900000-0000-7000-8000-000000000002',
      fecha: new Date('2026-12-22T17:00:00Z'),
      estadoRevision: 'CONFIRMADO',
      persona: 'JUAN PÉREZ',
      detalle: {
        tipo: 'INICIAL',
        juzgado: 'JUZGADO 1',
        juez: 'LIC. GÓMEZ',
        modalidad: 'PRESENCIAL',
        resolucion: null,
        proximaAudiencia: 'SI',
        fechaSiguienteAudiencia: '2027-01-10T16:00:00.000Z',
        ca: 'CA-1',
        ci: 'CI-1',
        observaciones: 'Sin novedad',
      },
    },
    {
      modulo: 'incidencias',
      id: '01900000-0000-7000-8000-000000000003',
      idPersona: null,
      fecha: new Date('2026-12-22T18:00:00Z'),
      estadoRevision: 'PENDIENTE',
      persona: null,
      detalle: { tipo: 'RIÑA', centro: 'CERESO', descripcion: 'x', iph: 'IPH-9', primerRespondiente: null, narrativa: null },
    },
  ];

  it('arma resumen + una hoja por módulo con datos, sin ningún identificador', async () => {
    const buffer = await generarExcelActividades({
      filas,
      desde: new Date('2026-12-22T06:00:00Z'),
      hasta: new Date('2026-12-23T06:00:00Z'),
      zona: 'America/Mexico_City',
      generadoPor: 'admin',
    });
    const libro = new ExcelJS.Workbook();
    await libro.xlsx.load(buffer as unknown as ArrayBuffer);

    expect(libro.worksheets.map((h) => h.name)).toEqual(['Resumen', 'Audiencias', 'Incidencias']);

    const audiencias = libro.getWorksheet('Audiencias') as ExcelJS.Worksheet;
    const encabezados = (audiencias.getRow(4).values as unknown[]).filter(Boolean);
    expect(encabezados).toContain('Persona');
    expect(encabezados).toContain('Fecha de la siguiente audiencia');
    expect(encabezados.some((e) => /^id/i.test(String(e)))).toBe(false);
    // Fecha real de Excel con la hora local (11:00 en CDMX), estado legible.
    const fecha = audiencias.getRow(5).getCell(1);
    expect(fecha.numFmt).toBe('dd/mm/yyyy hh:mm');
    expect((fecha.value as Date).toISOString()).toBe('2026-12-22T11:00:00.000Z');
    expect(audiencias.getRow(5).getCell(encabezados.length).value).toBe('Confirmado');

    // Ningún UUID en todo el libro.
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
    libro.eachSheet((hoja) =>
      hoja.eachRow((fila) =>
        fila.eachCell((celda) => expect(uuid.test(String(celda.value))).toBe(false)),
      ),
    );

    const resumen = libro.getWorksheet('Resumen') as ExcelJS.Worksheet;
    const textos: string[] = [];
    resumen.eachRow((fila) => fila.eachCell((c) => textos.push(String(c.value))));
    let totales: unknown[] = [];
    resumen.eachRow((fila) => {
      if (fila.getCell(1).value === 'Total') totales = (fila.values as unknown[]).slice(2);
    });
    expect(totales).toEqual([2, 1, 1, 0]); // registros, pendientes, confirmados, descartados
    expect(textos.some((t) => t.includes('del martes 22/12/2026 00:00 al miércoles 23/12/2026 00:00'))).toBe(true);
  });

  it('con un módulo filtrado incluye su hoja aunque no tenga registros', async () => {
    const buffer = await generarExcelActividades({
      filas: [],
      desde: new Date('2026-12-22T06:00:00Z'),
      hasta: new Date('2026-12-23T06:00:00Z'),
      modulo: 'traslados',
      zona: 'America/Mexico_City',
    });
    const libro = new ExcelJS.Workbook();
    await libro.xlsx.load(buffer as unknown as ArrayBuffer);
    expect(libro.worksheets.map((h) => h.name)).toEqual(['Resumen', 'Traslados']);
  });
});
