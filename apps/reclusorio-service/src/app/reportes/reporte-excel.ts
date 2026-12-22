import * as ExcelJS from 'exceljs';
import type { FilaReporte, ModuloReporte } from './reportes.module';
import { fechaLegible, horaDePared } from '../comun/zona-horaria';

/**
 * Excel del reporte de actividades: hoja "Resumen" (periodo, quién lo generó
 * y conteo por módulo y estado de validación) y una hoja por módulo con SUS
 * columnas, en lenguaje de usuario y sin identificadores internos (UUID).
 * Fechas como fecha real de Excel (filtrables/ordenables) en hora local.
 */

type Valor = string | Date | null | undefined;

interface Columna {
  titulo: string;
  valor: (f: FilaReporte) => Valor;
  /** Texto largo: ancho fijo y ajuste de línea. */
  largo?: boolean;
}

const COLOR_MARCA = 'FF1F3A5F';
const COLOR_BORDE = 'FFD0D7E2';
const COLOR_CEBRA = 'FFF5F7FB';
const COLOR_TENUE = 'FF5B6B82';
const FORMATO_FECHA = 'dd/mm/yyyy hh:mm';

const ESTADOS: Record<string, { etiqueta: string; fondo: string; letra: string }> = {
  PENDIENTE: { etiqueta: 'Pendiente', fondo: 'FFFFF4D6', letra: 'FF8A5A00' },
  CONFIRMADO: { etiqueta: 'Confirmado', fondo: 'FFE3F4E8', letra: 'FF1E6B3A' },
  DESCARTADO: { etiqueta: 'Descartado', fondo: 'FFEFEFEF', letra: 'FF6B6B6B' },
};

const d = (clave: string) => (f: FilaReporte) => f.detalle[clave];
const fechaDetalle = (clave: string) => (f: FilaReporte) =>
  f.detalle[clave] ? new Date(f.detalle[clave] as string) : null;

const FECHA: Columna = { titulo: 'Fecha y hora', valor: (f) => new Date(f.fecha) };
const PERSONA: Columna = { titulo: 'Persona', valor: (f) => f.persona };
const ESTADO: Columna = { titulo: 'Estado de validación', valor: (f) => f.estadoRevision };

/** Hojas en el orden del sistema. Nombre de hoja sin "/" (Excel no lo admite). */
const HOJAS: Record<ModuloReporte, { titulo: string; hoja: string; columnas: Columna[] }> = {
  'ingresos-egresos': {
    titulo: 'Ingresos / Libertades',
    hoja: 'Ingresos y libertades',
    columnas: [
      FECHA,
      PERSONA,
      { titulo: 'Tipo', valor: d('tipo') },
      { titulo: 'Centro penitenciario', valor: d('centro') },
      { titulo: 'Delito', valor: d('delito') },
      { titulo: 'Ubicación', valor: d('ubicacion') },
      { titulo: 'Autoridad', valor: d('autoridad') },
      ESTADO,
    ],
  },
  movimientos: {
    titulo: 'Movimientos',
    hoja: 'Movimientos',
    columnas: [
      FECHA,
      PERSONA,
      { titulo: 'Tipo de movimiento', valor: d('tipo') },
      { titulo: 'Motivo', valor: d('motivo') },
      { titulo: 'Centro de origen', valor: d('centroOrigen') },
      { titulo: 'Centro de destino', valor: d('centroDestino') },
      { titulo: 'Ubicación', valor: d('ubicacion') },
      ESTADO,
    ],
  },
  audiencias: {
    titulo: 'Audiencias',
    hoja: 'Audiencias',
    columnas: [
      FECHA,
      PERSONA,
      { titulo: 'Tipo de audiencia', valor: d('tipo') },
      { titulo: 'Juzgado', valor: d('juzgado') },
      { titulo: 'Juez', valor: d('juez') },
      { titulo: 'Modalidad', valor: d('modalidad') },
      { titulo: 'Resolución', valor: d('resolucion') },
      { titulo: 'Próxima audiencia', valor: d('proximaAudiencia') },
      { titulo: 'Fecha de la siguiente audiencia', valor: fechaDetalle('fechaSiguienteAudiencia') },
      { titulo: 'Carpeta administrativa (CA)', valor: d('ca') },
      { titulo: 'Carpeta de investigación (CI)', valor: d('ci') },
      { titulo: 'Observaciones', valor: d('observaciones'), largo: true },
      ESTADO,
    ],
  },
  traslados: {
    titulo: 'Traslados',
    hoja: 'Traslados',
    columnas: [
      FECHA,
      PERSONA,
      { titulo: 'Tipo de traslado', valor: d('tipo') },
      { titulo: 'Destino', valor: d('destino') },
      { titulo: 'Estatus', valor: d('estatus') },
      { titulo: 'Unidades', valor: d('unidades') },
      { titulo: 'Descripción', valor: d('descripcion'), largo: true },
      { titulo: 'Observaciones', valor: d('observaciones'), largo: true },
      ESTADO,
    ],
  },
  incidencias: {
    titulo: 'Incidencias',
    hoja: 'Incidencias',
    columnas: [
      FECHA,
      { titulo: 'Tipo de incidencia', valor: d('tipo') },
      { titulo: 'Centro penitenciario', valor: d('centro') },
      { titulo: 'IPH', valor: d('iph') },
      { titulo: 'Primer respondiente', valor: d('primerRespondiente') },
      { titulo: 'Descripción', valor: d('descripcion'), largo: true },
      { titulo: 'Narrativa', valor: d('narrativa'), largo: true },
      ESTADO,
    ],
  },
};

export interface DatosExcel {
  filas: FilaReporte[];
  desde: Date;
  hasta: Date;
  /** Módulo filtrado; sin él, todos. */
  modulo?: ModuloReporte;
  zona: string;
  generadoPor?: string;
}

const borde: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: COLOR_BORDE } },
  left: { style: 'thin', color: { argb: COLOR_BORDE } },
  bottom: { style: 'thin', color: { argb: COLOR_BORDE } },
  right: { style: 'thin', color: { argb: COLOR_BORDE } },
};

function relleno(argb: string): ExcelJS.Fill {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb } };
}

function estiloEncabezado(fila: ExcelJS.Row): void {
  fila.height = 30;
  fila.eachCell((celda) => {
    celda.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    celda.fill = relleno(COLOR_MARCA);
    celda.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    celda.border = borde;
  });
}

function configurarImpresion(hoja: ExcelJS.Worksheet, filaTitulos?: number): void {
  hoja.pageSetup = {
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.4, right: 0.4, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 },
    ...(filaTitulos ? { printTitlesRow: `${filaTitulos}:${filaTitulos}` } : {}),
  };
  hoja.headerFooter = {
    oddFooter: '&L&8SICOP · Reporte de actividades&R&8Página &P de &N',
  };
}

/** Largo visible aproximado de un valor, para el ancho de la columna. */
function largoDe(valor: unknown): number {
  if (valor instanceof Date) return 16;
  if (valor === null || valor === undefined) return 0;
  return Math.max(...String(valor).split('\n').map((l) => l.length));
}

function periodo(datos: DatosExcel): string {
  return `del ${fechaLegible(datos.desde, datos.zona)} al ${fechaLegible(datos.hasta, datos.zona)}`;
}

function contar(filas: FilaReporte[]) {
  const conteo = { total: filas.length, PENDIENTE: 0, CONFIRMADO: 0, DESCARTADO: 0 };
  for (const f of filas) {
    if (f.estadoRevision in conteo) conteo[f.estadoRevision as 'PENDIENTE']++;
  }
  return conteo;
}

function hojaResumen(libro: ExcelJS.Workbook, datos: DatosExcel, modulos: ModuloReporte[]): void {
  const hoja = libro.addWorksheet('Resumen', {
    views: [{ showGridLines: false }],
    properties: { tabColor: { argb: COLOR_MARCA } },
  });
  hoja.columns = [{ width: 26 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }];

  hoja.mergeCells('A1:E1');
  hoja.getCell('A1').value = 'SICOP — Sistema de Control Penitenciario';
  hoja.getCell('A1').font = { bold: true, size: 16, color: { argb: COLOR_MARCA } };
  hoja.mergeCells('A2:E2');
  hoja.getCell('A2').value = 'Reporte de actividades';
  hoja.getCell('A2').font = { bold: true, size: 13 };
  hoja.getRow(1).height = 24;

  const datosGenerales: [string, string][] = [
    ['Periodo', periodo(datos)],
    ['Módulo', datos.modulo ? HOJAS[datos.modulo].titulo : 'Todos'],
    ['Generado', fechaLegible(new Date(), datos.zona)],
    ['Generado por', datos.generadoPor || '—'],
  ];
  datosGenerales.forEach(([etiqueta, valor], i) => {
    const fila = hoja.getRow(4 + i);
    fila.getCell(1).value = etiqueta;
    fila.getCell(1).font = { bold: true, color: { argb: COLOR_TENUE } };
    hoja.mergeCells(4 + i, 2, 4 + i, 5);
    fila.getCell(2).value = valor;
  });

  const inicioTabla = 4 + datosGenerales.length + 1;
  const encabezado = hoja.getRow(inicioTabla);
  encabezado.values = ['Módulo', 'Registros', 'Pendientes', 'Confirmados', 'Descartados'];
  estiloEncabezado(encabezado);

  modulos.forEach((modulo, i) => {
    const conteo = contar(datos.filas.filter((f) => f.modulo === modulo));
    const fila = hoja.getRow(inicioTabla + 1 + i);
    fila.values = [HOJAS[modulo].titulo, conteo.total, conteo.PENDIENTE, conteo.CONFIRMADO, conteo.DESCARTADO];
    fila.eachCell({ includeEmpty: true }, (celda, col) => {
      celda.border = borde;
      if (i % 2 === 1) celda.fill = relleno(COLOR_CEBRA);
      if (col > 1) celda.alignment = { horizontal: 'center' };
    });
  });

  // Totales como valor fijo: exceljs no guarda el resultado 0 de una fórmula.
  const ultima = inicioTabla + modulos.length;
  const total = hoja.getRow(ultima + 1);
  const conteoTotal = contar(datos.filas);
  total.values = ['Total', conteoTotal.total, conteoTotal.PENDIENTE, conteoTotal.CONFIRMADO, conteoTotal.DESCARTADO];
  total.eachCell({ includeEmpty: true }, (celda, col) => {
    celda.font = { bold: true };
    celda.border = { ...borde, top: { style: 'medium', color: { argb: COLOR_MARCA } } };
    if (col > 1) celda.alignment = { horizontal: 'center' };
  });

  const nota = hoja.getRow(ultima + 3);
  hoja.mergeCells(ultima + 3, 1, ultima + 3, 5);
  nota.getCell(1).value =
    datos.filas.length === 0
      ? 'Sin actividades registradas en el periodo seleccionado.'
      : `Fechas en hora local (${datos.zona}). El detalle de cada módulo está en su propia hoja.`;
  nota.getCell(1).font = { italic: true, size: 9, color: { argb: COLOR_TENUE } };

  configurarImpresion(hoja);
}

function hojaModulo(libro: ExcelJS.Workbook, datos: DatosExcel, modulo: ModuloReporte, filas: FilaReporte[]): void {
  const { titulo, hoja: nombreHoja, columnas } = HOJAS[modulo];
  const FILA_ENCABEZADO = 4;
  const hoja = libro.addWorksheet(nombreHoja, {
    views: [{ state: 'frozen', ySplit: FILA_ENCABEZADO, showGridLines: false }],
  });

  hoja.getCell('A1').value = titulo;
  hoja.getCell('A1').font = { bold: true, size: 14, color: { argb: COLOR_MARCA } };
  hoja.getCell('A2').value = `Periodo ${periodo(datos)} · ${filas.length} registro(s)`;
  hoja.getCell('A2').font = { italic: true, size: 10, color: { argb: COLOR_TENUE } };

  const encabezado = hoja.getRow(FILA_ENCABEZADO);
  encabezado.values = columnas.map((c) => c.titulo);
  estiloEncabezado(encabezado);

  filas.forEach((f, i) => {
    const fila = hoja.getRow(FILA_ENCABEZADO + 1 + i);
    columnas.forEach((col, j) => {
      const celda = fila.getCell(j + 1);
      const valor = col.valor(f);
      celda.border = borde;
      celda.alignment = { vertical: 'top', wrapText: true };
      if (i % 2 === 1) celda.fill = relleno(COLOR_CEBRA);
      if (valor instanceof Date) {
        celda.value = horaDePared(valor, datos.zona);
        celda.numFmt = FORMATO_FECHA;
        celda.alignment = { vertical: 'top', horizontal: 'center' };
      } else if (col === ESTADO) {
        const estado = ESTADOS[valor ?? ''];
        celda.value = estado?.etiqueta ?? valor ?? '';
        if (estado) {
          celda.fill = relleno(estado.fondo);
          celda.font = { bold: true, color: { argb: estado.letra } };
          celda.alignment = { vertical: 'top', horizontal: 'center' };
        }
      } else {
        celda.value = valor ?? '';
      }
    });
  });

  hoja.columns.forEach((columna, j) => {
    const col = columnas[j];
    if (col.largo) {
      columna.width = 50;
      return;
    }
    const contenido = filas.map((f) => largoDe(col.valor(f)));
    const largo = Math.max(largoDe(col.titulo) * 0.9, ...contenido);
    columna.width = Math.min(Math.max(largo + 3, 12), 40);
  });

  hoja.autoFilter = {
    from: { row: FILA_ENCABEZADO, column: 1 },
    to: { row: FILA_ENCABEZADO, column: columnas.length },
  };
  configurarImpresion(hoja, FILA_ENCABEZADO);
}

export async function generarExcelActividades(datos: DatosExcel): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  libro.creator = 'SICOP';
  libro.title = 'Reporte de actividades';
  libro.created = new Date();

  const modulos = (Object.keys(HOJAS) as ModuloReporte[]).filter((m) => !datos.modulo || datos.modulo === m);
  hojaResumen(libro, datos, modulos);
  for (const modulo of modulos) {
    const filas = datos.filas.filter((f) => f.modulo === modulo);
    // Con todos los módulos, solo hojas con datos; con uno, su hoja aunque esté vacía.
    if (filas.length > 0 || datos.modulo) hojaModulo(libro, datos, modulo, filas);
  }

  return Buffer.from(await libro.xlsx.writeBuffer());
}
