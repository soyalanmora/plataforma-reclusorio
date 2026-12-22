import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule, NgForm } from '@angular/forms';
import { ApiService } from '../../core/api.service';
import { mensajeDe } from '../../core/problem';
import { ToastService } from '../../core/toast.service';
import {
  fechaParaApi,
  presentarErrorFormulario,
  validarFormulario,
} from '../../core/validacion-formulario';
import { SelectorFechaComponent } from '../../shared/selector-fecha.component';
import { OpcionSelect, SelectBuscableComponent } from '../../shared/select-buscable.component';
import { IconoComponent } from '../../shared/icono.component';

/** Fila del reporte consolidado (contrato de GET /reportes/actividades). */
interface FilaReporte {
  modulo: string;
  id: string;
  fecha: string;
  estadoRevision: string;
  persona: string | null;
  idPersona: string | null;
  detalle: Record<string, string | null>;
}

const ETIQUETAS_MODULO: Record<string, string> = {
  'ingresos-egresos': 'Ingresos / Libertades',
  movimientos: 'Movimientos',
  audiencias: 'Audiencias',
  traslados: 'Traslados',
  incidencias: 'Incidencias',
};

const MODULOS: OpcionSelect[] = Object.entries(ETIQUETAS_MODULO).map(([valor, etiqueta]) => ({
  valor,
  etiqueta,
}));

function dosDigitos(n: number): string {
  return String(n).padStart(2, '0');
}

function fechaLocal(fecha: Date): string {
  return (
    `${fecha.getFullYear()}-${dosDigitos(fecha.getMonth() + 1)}-${dosDigitos(fecha.getDate())}` +
    `T${dosDigitos(fecha.getHours())}:${dosDigitos(fecha.getMinutes())}`
  );
}

/**
 * Reporte de actividades: periodo [desde, hasta) con atajo "Hoy" (00:00 del
 * día en curso a 00:00 del siguiente), listado consolidado o segmentado por
 * módulo con el estado de validación (P10) y exportación a Excel (resumen y
 * una hoja por módulo, en lenguaje de usuario y sin identificadores).
 */
@Component({
  selector: 'rw-reportes',
  standalone: true,
  imports: [
    DatePipe,
    FormsModule,
    SelectorFechaComponent,
    SelectBuscableComponent,
    IconoComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reportes.component.html',
})
export class ReportesComponent {
  private readonly api = inject(ApiService);
  private readonly toast = inject(ToastService);

  readonly modulos = MODULOS;

  desde = '';
  hasta = '';
  modulo = '';

  readonly filas = signal<FilaReporte[]>([]);
  readonly consultado = signal(false);
  readonly cargando = signal(false);
  readonly exportando = signal(false);
  readonly error = signal<string | null>(null);

  /** Parámetros del último reporte generado: el Excel exporta ESO, no el formulario. */
  private ultimaConsulta: Record<string, string | undefined> | null = null;
  private nombreExcel = 'reporte-actividades.xlsx';

  readonly resumen = computed(() => {
    const conteo = { total: this.filas().length, PENDIENTE: 0, CONFIRMADO: 0, DESCARTADO: 0 };
    for (const f of this.filas()) {
      conteo[f.estadoRevision as 'PENDIENTE' | 'CONFIRMADO' | 'DESCARTADO'] =
        (conteo[f.estadoRevision as 'PENDIENTE'] ?? 0) + 1;
    }
    return conteo;
  });

  etiquetaModulo(modulo: string): string {
    return ETIQUETAS_MODULO[modulo] ?? modulo;
  }

  claseEstado(estado: string): string {
    if (estado === 'CONFIRMADO') return 'chip-ok';
    if (estado === 'DESCARTADO') return 'chip-peligro';
    return 'chip-alerta';
  }

  /** Pares clave→valor no vacíos del detalle, para pintarlos compactos. */
  detalleDe(fila: FilaReporte): Array<{ clave: string; valor: string }> {
    return Object.entries(fila.detalle)
      .filter(([, v]) => v !== null && v !== '')
      .map(([clave, valor]) => ({ clave, valor: String(valor) }));
  }

  /** Acceso rápido "Hoy": 00:00 del día en curso → 00:00 del día siguiente. */
  hoy(): void {
    const inicio = new Date();
    inicio.setHours(0, 0, 0, 0);
    const fin = new Date(inicio);
    fin.setDate(fin.getDate() + 1);
    this.desde = fechaLocal(inicio);
    this.hasta = fechaLocal(fin);
    void this.generar();
  }

  async generar(formulario?: NgForm, evento?: SubmitEvent): Promise<void> {
    if (formulario && evento) {
      const errorValidacion = validarFormulario(formulario, evento);
      if (errorValidacion) {
        this.error.set(null);
        this.toast.error(errorValidacion);
        return;
      }
    }
    if (!this.desde || !this.hasta) {
      this.error.set(null);
      this.toast.error('Seleccione el inicio y el fin del periodo (o use "Hoy").');
      return;
    }
    this.cargando.set(true);
    this.error.set(null);
    try {
      const consulta = {
        desde: fechaParaApi(this.desde),
        hasta: fechaParaApi(this.hasta),
        modulo: this.modulo || undefined,
      };
      this.filas.set(await this.api.get<FilaReporte[]>('/api/v1/reportes/actividades', consulta));
      this.ultimaConsulta = consulta;
      this.nombreExcel = `reporte-actividades_${this.desde.slice(0, 10)}_${this.hasta.slice(0, 10)}.xlsx`;
      this.consultado.set(true);
    } catch (err) {
      this.toast.error(
        formulario && evento ? presentarErrorFormulario(formulario, evento, err) : mensajeDe(err),
      );
    } finally {
      this.cargando.set(false);
    }
  }

  /**
   * Excel generado en el backend: hoja "Resumen" (periodo, conteos por módulo
   * y estado) y una hoja por módulo con sus columnas, sin IDs, fechas en la
   * zona horaria del navegador.
   */
  async exportarExcel(): Promise<void> {
    if (!this.ultimaConsulta || this.exportando()) return;
    this.exportando.set(true);
    try {
      const archivo = await this.api.descargar('/api/v1/reportes/actividades/excel', {
        ...this.ultimaConsulta,
        zona: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      const enlace = document.createElement('a');
      enlace.href = URL.createObjectURL(archivo);
      enlace.download = this.nombreExcel;
      enlace.click();
      setTimeout(() => URL.revokeObjectURL(enlace.href), 1000);
    } catch (err) {
      this.toast.error(mensajeDe(err));
    } finally {
      this.exportando.set(false);
    }
  }
}
