import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { PendientesService } from '../core/sin-conexion/pendientes.service';
import { IconoComponent } from './icono.component';

/**
 * En la pestaña de una actividad: cuántos registros de esa persona se
 * capturaron sin conexión y esperan subirse (P17).
 */
@Component({
  selector: 'rw-pendientes-aviso',
  standalone: true,
  imports: [IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (enEspera() > 0) {
      <div class="alerta-info mb-4 flex items-center gap-3" role="status">
        <rw-icono nombre="pendientes_envio" [tamano]="16" class="text-neon" />
        <span>
          @if (enEspera() === 1) {
            1 {{ singular() }} capturado sin conexión, pendiente de enviar. Se enviará
            automáticamente cuando vuelva el internet.
          } @else {
            {{ enEspera() }} {{ plural() }} capturados sin conexión, pendientes de enviar. Se
            enviarán automáticamente cuando vuelva el internet.
          }
        </span>
      </div>
    }
    @if (porCorregir() > 0) {
      <div class="alerta-error mb-4" role="alert">
        @if (porCorregir() === 1) {
          1 {{ singular() }} capturado sin conexión fue rechazado por el servidor. Ábrelo desde
          «Pendientes» en la barra superior para corregirlo.
        } @else {
          {{ porCorregir() }} {{ plural() }} capturados sin conexión fueron rechazados por el
          servidor. Ábrelos desde «Pendientes» en la barra superior para corregirlos.
        }
      </div>
    }
  `,
})
export class PendientesAvisoComponent {
  private readonly pendientes = inject(PendientesService);

  readonly formulario = input.required<string>();
  readonly contexto = input.required<string>();
  /** «registro de audiencia» / «registros de audiencia». */
  readonly singular = input('registro');
  readonly plural = input('registros');

  private readonly envios = computed(() =>
    this.pendientes
      .lista()
      .filter((e) => e.formulario === this.formulario() && e.contexto === this.contexto()),
  );
  readonly enEspera = computed(() => this.envios().filter((e) => e.estado === 'pendiente').length);
  readonly porCorregir = computed(
    () => this.envios().filter((e) => e.estado === 'corregir').length,
  );
}
