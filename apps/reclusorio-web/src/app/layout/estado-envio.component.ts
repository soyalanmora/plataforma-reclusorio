import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  HostListener,
  inject,
  signal,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { Router } from '@angular/router';
import { Borrador, BorradoresService } from '../core/sin-conexion/borradores.service';
import { ConexionService } from '../core/sin-conexion/conexion.service';
import { EnvioPendiente, PendientesService } from '../core/sin-conexion/pendientes.service';
import { IconoComponent } from '../shared/icono.component';

/**
 * Barra superior (P17): «Sin conexión», registros pendientes de enviar y
 * borradores sin terminar. El panel permite enviar ya, corregir lo que el
 * servidor rechazó, continuar un borrador o descartarlo.
 */
@Component({
  selector: 'rw-estado-envio',
  standalone: true,
  imports: [DatePipe, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visible()) {
      <div class="relative">
        <button
          type="button"
          [class]="conexion.enLinea() ? 'chip' : 'chip-alerta'"
          [title]="titulo()"
          [attr.aria-expanded]="abierto()"
          (click)="abierto.set(!abierto())"
        >
          @if (!conexion.enLinea()) {
            <rw-icono nombre="sin_conexion" [tamano]="14" />
            Sin conexión
          } @else if (pendientes.enviando()) {
            <rw-icono nombre="cargando" [tamano]="14" />
            Enviando…
          } @else if (porEnviar() > 0) {
            <rw-icono nombre="pendientes_envio" [tamano]="14" />
            {{ porEnviar() }} por enviar
          } @else {
            <rw-icono nombre="borrador" [tamano]="14" />
            {{ borradores.lista().length }}
            {{ borradores.lista().length === 1 ? 'borrador' : 'borradores' }}
          }
          @if (!conexion.enLinea() && porEnviar() > 0) {
            <span class="font-bold">· {{ porEnviar() }}</span>
          }
        </button>

        @if (abierto()) {
          <div
            class="glass-popover absolute right-0 top-9 z-40 w-[26rem] overflow-hidden rounded-2xl"
          >
            @if (!conexion.enLinea()) {
              <p class="border-b border-borde bg-alerta/10 px-4 py-2.5 text-xs text-alerta">
                Sin conexión con SICOP. Lo que guardes queda en este equipo y se enviará solo cuando
                vuelva el internet.
              </p>
            }

            <div class="max-h-[28rem] overflow-y-auto">
              <div class="flex items-center justify-between border-b border-borde px-4 py-2.5">
                <p class="etiqueta">Pendientes de enviar</p>
                <button
                  type="button"
                  class="btn btn-secundario btn-mini"
                  [disabled]="!conexion.enLinea() || pendientes.enviando() || porEnviar() === 0"
                  (click)="enviarAhora()"
                >
                  Enviar ahora
                </button>
              </div>
              @if (pendientes.lista().length === 0) {
                <p class="px-4 py-4 text-center text-sm text-slate-600">Nada pendiente.</p>
              }
              @for (e of pendientes.lista(); track e.id) {
                <div class="border-b border-borde/50 px-4 py-3">
                  <p class="truncate text-sm font-medium text-slate-100">{{ e.descripcion }}</p>
                  <p class="mt-0.5 font-mono text-[10px] uppercase tracking-widest text-slate-500">
                    Capturado {{ e.creado | date: 'dd/MM HH:mm' }} ·
                    {{ e.estado === 'corregir' ? 'requiere corrección' : 'en espera' }}
                  </p>
                  @if (e.estado === 'corregir') {
                    <p class="mt-1 text-xs text-peligro">{{ e.error }}</p>
                  }
                  <div class="mt-2 flex gap-2">
                    @if (e.estado === 'corregir') {
                      <button type="button" class="btn btn-primario btn-mini" (click)="corregir(e)">
                        Corregir
                      </button>
                    }
                    <button
                      type="button"
                      class="btn btn-peligro btn-mini"
                      (click)="descartarEnvio(e)"
                    >
                      {{ confirmando() === e.id ? '¿Seguro? Descartar' : 'Descartar' }}
                    </button>
                  </div>
                </div>
              }

              <p class="etiqueta border-b border-borde px-4 py-2.5">Borradores sin terminar</p>
              @if (borradores.lista().length === 0) {
                <p class="px-4 py-4 text-center text-sm text-slate-600">Sin borradores.</p>
              }
              @for (b of borradores.lista(); track b.id) {
                <div class="flex items-center gap-3 border-b border-borde/50 px-4 py-3">
                  <div class="min-w-0 grow">
                    <p class="truncate text-sm font-medium text-slate-100">{{ b.descripcion }}</p>
                    <p
                      class="mt-0.5 font-mono text-[10px] uppercase tracking-widest text-slate-500"
                    >
                      Guardado {{ b.actualizado | date: 'dd/MM HH:mm' }}
                    </p>
                  </div>
                  <button type="button" class="btn btn-primario btn-mini" (click)="continuar(b)">
                    Continuar
                  </button>
                  <button
                    type="button"
                    class="btn btn-secundario btn-mini"
                    (click)="descartarBorrador(b)"
                  >
                    {{ confirmando() === b.id ? '¿Seguro?' : 'Descartar' }}
                  </button>
                </div>
              }
            </div>
          </div>
        }
      </div>
    }
  `,
})
export class EstadoEnvioComponent {
  readonly conexion = inject(ConexionService);
  readonly pendientes = inject(PendientesService);
  readonly borradores = inject(BorradoresService);
  private readonly router = inject(Router);
  private readonly host = inject(ElementRef<HTMLElement>);

  readonly abierto = signal(false);
  /** Descartar pide un segundo clic (id del elemento en confirmación). */
  readonly confirmando = signal<string | null>(null);

  readonly porEnviar = computed(() => this.pendientes.lista().length);
  readonly visible = computed(
    () => !this.conexion.enLinea() || this.porEnviar() > 0 || this.borradores.lista().length > 0,
  );
  readonly titulo = computed(() =>
    this.conexion.enLinea()
      ? 'Registros pendientes de enviar y borradores'
      : 'Sin conexión: lo capturado se guarda en este equipo',
  );

  @HostListener('document:click', ['$event'])
  cerrarAlClicFuera(evento: MouseEvent): void {
    if (this.abierto() && !this.host.nativeElement.contains(evento.target as Node)) {
      this.abierto.set(false);
    }
  }

  @HostListener('document:keydown.escape')
  cerrarConEscape(): void {
    if (this.abierto()) this.abierto.set(false);
  }

  enviarAhora(): void {
    void this.pendientes.procesar();
  }

  corregir(envio: EnvioPendiente): void {
    this.abierto.set(false);
    void this.pendientes.corregir(envio);
  }

  continuar(borrador: Borrador): void {
    this.abierto.set(false);
    this.borradores.continuar(borrador);
    void this.router.navigateByUrl(borrador.ruta);
  }

  descartarEnvio(envio: EnvioPendiente): void {
    if (!this.confirmar(envio.id)) return;
    void this.pendientes.descartar(envio);
  }

  descartarBorrador(borrador: Borrador): void {
    if (!this.confirmar(borrador.id)) return;
    void this.borradores.borrar(borrador.formulario, borrador.contexto);
  }

  /** Primer clic arma la confirmación por 4 s; el segundo confirma. */
  private confirmar(id: string): boolean {
    if (this.confirmando() === id) {
      this.confirmando.set(null);
      return true;
    }
    this.confirmando.set(id);
    setTimeout(() => {
      if (this.confirmando() === id) this.confirmando.set(null);
    }, 4000);
    return false;
  }
}
