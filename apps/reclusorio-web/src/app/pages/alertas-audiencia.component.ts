import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../core/api.service';
import { ToastService } from '../core/toast.service';
import { mensajeDe } from '../core/problem';
import { IconoComponent } from '../shared/icono.component';

interface ConfigAlertaAudiencia {
  activa: boolean;
  anticipacionesMinutos: number[];
}

type Unidad = 'minutos' | 'horas' | 'dias';

interface Anticipacion {
  cantidad: number | null;
  unidad: Unidad;
}

const MINUTOS_POR: Record<Unidad, number> = { minutos: 1, horas: 60, dias: 1440 };
const MAXIMO_AVISOS = 3;
/** Límites del backend: de 5 minutos a 30 días. */
const MINIMO_MINUTOS = 5;
const MAXIMO_MINUTOS = 43200;

/** La unidad más grande que la representa exacta: 1440 → 1 día, 90 → 90 minutos. */
function aAnticipacion(minutos: number): Anticipacion {
  if (minutos % MINUTOS_POR.dias === 0) return { cantidad: minutos / MINUTOS_POR.dias, unidad: 'dias' };
  if (minutos % MINUTOS_POR.horas === 0) return { cantidad: minutos / MINUTOS_POR.horas, unidad: 'horas' };
  return { cantidad: minutos, unidad: 'minutos' };
}

export function describirAnticipacion(minutos: number): string {
  const { cantidad, unidad } = aAnticipacion(minutos);
  const n = cantidad ?? 0;
  if (unidad === 'dias') return `${n} ${n === 1 ? 'día' : 'días'}`;
  if (unidad === 'horas') return `${n} ${n === 1 ? 'hora' : 'horas'}`;
  return `${n} min`;
}

/**
 * P16 — Ajuste del recordatorio de audiencias (administrador, para todo el
 * sistema): activarlo y elegir con cuánta anticipación (1 a 3 avisos) llega
 * "Audiencia próxima" a la campana de todos los usuarios.
 */
@Component({
  selector: 'rw-alertas-audiencia',
  standalone: true,
  imports: [FormsModule, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './alertas-audiencia.component.html',
})
export class AlertasAudienciaComponent implements OnInit {
  private readonly api = inject(ApiService);
  private readonly toast = inject(ToastService);

  readonly maximoAvisos = MAXIMO_AVISOS;
  readonly cargando = signal(true);
  readonly guardando = signal(false);
  readonly activa = signal(true);
  readonly anticipaciones = signal<Anticipacion[]>([]);
  /** Lo guardado en el servidor, para el resumen de arriba. */
  readonly vigente = signal<ConfigAlertaAudiencia | null>(null);

  async ngOnInit(): Promise<void> {
    try {
      this.aplicar(await this.api.get<ConfigAlertaAudiencia>('/api/v1/audiencias/alertas/configuracion'));
    } catch (err) {
      this.toast.error(mensajeDe(err));
    } finally {
      this.cargando.set(false);
    }
  }

  describir(minutos: number): string {
    return describirAnticipacion(minutos);
  }

  agregar(): void {
    if (this.anticipaciones().length >= MAXIMO_AVISOS) return;
    this.anticipaciones.update((lista) => [...lista, { cantidad: 2, unidad: 'horas' }]);
  }

  quitar(indice: number): void {
    this.anticipaciones.update((lista) => lista.filter((_, i) => i !== indice));
  }

  cambiar(indice: number, cambio: Partial<Anticipacion>): void {
    this.anticipaciones.update((lista) => lista.map((a, i) => (i === indice ? { ...a, ...cambio } : a)));
  }

  async guardar(): Promise<void> {
    const minutos = this.anticipaciones().map((a) => Math.round((a.cantidad ?? 0) * MINUTOS_POR[a.unidad]));
    if (minutos.length === 0) {
      this.toast.error('Agrega al menos un aviso.');
      return;
    }
    if (minutos.some((m) => !Number.isFinite(m) || m < MINIMO_MINUTOS || m > MAXIMO_MINUTOS)) {
      this.toast.error('Cada aviso debe ser de 5 minutos a 30 días antes de la audiencia.');
      return;
    }
    if (new Set(minutos).size !== minutos.length) {
      this.toast.error('Hay dos avisos con la misma anticipación.');
      return;
    }
    this.guardando.set(true);
    try {
      this.aplicar(
        await this.api.put<ConfigAlertaAudiencia>('/api/v1/audiencias/alertas/configuracion', {
          activa: this.activa(),
          anticipacionesMinutos: minutos,
        }),
      );
      this.toast.ok('Recordatorio de audiencias actualizado.');
    } catch (err) {
      this.toast.error(mensajeDe(err));
    } finally {
      this.guardando.set(false);
    }
  }

  private aplicar(config: ConfigAlertaAudiencia): void {
    this.vigente.set(config);
    this.activa.set(config.activa);
    this.anticipaciones.set(config.anticipacionesMinutos.map(aAnticipacion));
  }
}
