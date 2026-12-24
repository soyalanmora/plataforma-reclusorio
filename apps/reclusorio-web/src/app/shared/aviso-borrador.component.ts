import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { DatePipe } from '@angular/common';
import { IconoComponent } from './icono.component';

/** Aviso dentro de un formulario cuando se recuperó un borrador (P17). */
@Component({
  selector: 'rw-aviso-borrador',
  standalone: true,
  imports: [DatePipe, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (fecha(); as f) {
      <div class="alerta-info mb-4 flex flex-wrap items-center gap-3" role="status">
        <rw-icono nombre="borrador" [tamano]="16" class="text-neon" />
        <span class="min-w-0 grow">
          Recuperamos lo que llevabas capturado el {{ f | date: 'dd/MM/yyyy HH:mm' }}. Revísalo y
          guarda cuando estés listo.
        </span>
        <button type="button" class="btn btn-secundario btn-mini" (click)="empezarDeCero.emit()">
          Empezar de cero
        </button>
      </div>
    }
  `,
})
export class AvisoBorradorComponent {
  readonly fecha = input<number | null>(null);
  readonly empezarDeCero = output<void>();
}
